/**
 * Corpus oracle: the unit oracles (src/test/__tests__/*.oracle.test.ts), run
 * over every real fight in a local folder instead of one anonymized fixture.
 *
 * For each log it parses the way the app does (AxilogManager.parseLog: axilog
 * `parse` -> the native carry set as `details.native`, then
 * applyEiCompatShims), adds axilog's EI document for the same input as the EI
 * side (the app no longer requests it; Step N), runs every check in ./checks,
 * and compares each row's
 * EI value against the native value the app now reads. Output is aggregate:
 * per check matched/total rows and fights with any mismatch, then the worst
 * mismatches. Fights are identified ONLY by corpus index (#1..#N, filename
 * order); no file names, folder path, player, account or guild names are
 * printed or written.
 *
 * Local only. The corpus is real player logs: never commit or copy them.
 *
 *   AXIBRIDGE_BULK_CORPUS=<folder> npm run oracle:corpus -- [options]
 *
 *   --limit N        only the first N fights (after --start)
 *   --start K        begin at fight #K (1-based)
 *   --fights a,b,c   only these fight indices (e.g. a size-spread sample)
 *   --only a,b       only these checks (names or name prefixes)
 *   --worst N        worst mismatches printed overall (default 25)
 *   --per-check N    worst mismatches printed per check (default 3)
 *   --out FILE       JSON report (default scratch/corpus-oracle/report.json,
 *                    gitignored)
 *   --min-mb MB      stop before a fight when MemAvailable < MB (default 2048)
 *
 * Serial, one fight in memory at a time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { AxilogManager, applyEiCompatShims, mapParserSettingsToAxilogOptions } from '../../src/main/axilogParser';
import { pairedAxlogPath } from '../../src/main/axlogPair';
import { resetSkillNameCache } from '../../src/main/skillNameCache';
import { CHECKS } from './checks';
import type { Check, FightContext, Join, Row, RowValue, Tolerance } from './types';

// ─── Args ─────────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
};
const num = (name: string, dflt: number) => (arg(name) !== undefined ? Number(arg(name)) : dflt);

const CORPUS = process.env.AXIBRIDGE_BULK_CORPUS?.trim() || '';
const START = Math.max(1, num('start', 1));
const LIMIT = num('limit', Infinity);
const WORST = num('worst', 25);
const PER_CHECK = num('per-check', 3);
const MIN_MB = num('min-mb', 2048);
const OUT = path.resolve(arg('out') ?? 'scratch/corpus-oracle/report.json');
const PICK = new Set((arg('fights') ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0));
const ONLY = (arg('only') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const KEEP_WORST = 50;

if (!CORPUS || !fs.existsSync(CORPUS)) {
    console.error('Set AXIBRIDGE_BULK_CORPUS to a folder of .zevtc/.evtc fights.');
    process.exit(2);
}

/** Never echo a path from the corpus (or anywhere) into output. */
const scrub = (s: string) => s.split(CORPUS).join('<corpus>').replace(/(?:[A-Za-z]:)?(?:[\\/][^\s\\/:'"]+){2,}/g, '<path>');

// ─── Comparison ───────────────────────────────────────────────────────────────

const isNum = (v: RowValue): v is number => typeof v === 'number' && Number.isFinite(v);
const absent = (v: RowValue) => v === null || v === undefined;

interface Verdict { ok: boolean; abs: number | null; rel: number }

const compare = (row: Row, checkTol: Tolerance | undefined): Verdict => {
    const tol = row.tol ?? checkTol ?? {};
    const { ei, native } = row;
    if (isNum(ei) && isNum(native)) {
        const abs = Math.abs(native - ei);
        const scale = Math.max(Math.abs(ei), Math.abs(native));
        const rel = scale === 0 ? 0 : abs / scale;
        const slack = Math.max(tol.abs ?? 0, (tol.rel ?? 0) * scale);
        const cmp = row.cmp ?? 'eq';
        const ok = cmp === 'gte' ? native >= ei - slack
            : cmp === 'lte' ? native <= ei + slack
                : abs <= slack;
        return { ok, abs, rel };
    }
    if (absent(ei) && absent(native)) return { ok: true, abs: 0, rel: 0 };
    const ok = !absent(ei) && !absent(native) && String(ei) === String(native);
    return { ok, abs: null, rel: ok ? 0 : 1 };
};

const show = (v: RowValue, redact?: boolean) => {
    if (redact) return '<redacted>';
    if (absent(v)) return '-';
    if (isNum(v)) return Number.isInteger(v) ? String(v) : v.toFixed(4);
    return String(v);
};

// ─── Aggregation ──────────────────────────────────────────────────────────────

interface Mismatch {
    fight: number; check: string; key: string; field: string;
    ei: string; native: string; abs: number | null; rel: number;
}

interface CheckAgg {
    name: string; unit: string; description: string; note?: string;
    matched: number; total: number;
    fightsRun: number; fightsWithMismatch: number[]; errors: Array<{ fight: number; message: string }>;
    fields: Record<string, { matched: number; total: number }>;
    worst: Mismatch[];
}

const worse = (a: Mismatch, b: Mismatch) => (b.rel - a.rel) || ((b.abs ?? Infinity) - (a.abs ?? Infinity));

const pushWorst = (list: Mismatch[], m: Mismatch, cap: number) => {
    list.push(m);
    if (list.length > cap * 2) {
        list.sort(worse);
        list.length = cap;
    }
};

const checks: Check[] = ONLY.length ? CHECKS.filter((c) => ONLY.some((o) => c.name === o || c.name.startsWith(`${o}.`) || c.name.startsWith(o))) : CHECKS;
const aggs = new Map<string, CheckAgg>(checks.map((c) => [c.name, {
    name: c.name, unit: c.unit, description: c.description, note: c.note,
    matched: 0, total: 0, fightsRun: 0, fightsWithMismatch: [], errors: [], fields: {}, worst: [],
}]));

// ─── Fights ───────────────────────────────────────────────────────────────────

const files = fs.readdirSync(CORPUS).filter((n) => /\.(zevtc|evtc)$/i.test(n)).sort();
const total = files.length;
const selected = files.map((name, i) => ({ name, index: i + 1 }))
    .filter((f) => f.index >= START && (PICK.size === 0 || PICK.has(f.index)))
    .slice(0, Number.isFinite(LIMIT) ? LIMIT : undefined);

const availableMb = (): number | null => {
    try {
        const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'));
        return m ? Math.floor(Number(m[1]) / 1024) : null;
    } catch {
        return null;
    }
};

const buildJoins = (details: any): Join[] => {
    const entities: any[] = (details.native?.entities ?? []).filter((e: any) => e?.role === 'squad');
    const byInstid = new Map<number, any[]>();
    for (const p of details.players ?? []) {
        const k = Number(p?.instanceID);
        if (!byInstid.has(k)) byInstid.set(k, []);
        byInstid.get(k)!.push(p);
    }
    return entities.map((entity) => {
        const candidates = byInstid.get(Number(entity.instid)) ?? [];
        const player = candidates.find((p) => !p.notInSquad) ?? candidates[0] ?? null;
        return { entity, player };
    });
};

const fightLog: Array<{ fight: number; parseMs: number; checkMs: number; status: string; squad?: number; parseNotes?: string[] }> = [];
const started = Date.now();
const axilogBinding = require('@axiapps/axilog');
const manager = new AxilogManager(axilogBinding);
manager.setSettings({});
let parseNotes: string[] = [];
manager.setParseProgressCallback((line) => {
    if (/failed/i.test(line)) parseNotes.push(scrub(line.trim()));
});
let stoppedForMemory: number | null = null;

const run = async () => {
    console.log(`corpus oracle: ${selected.length} of ${total} fights, ${checks.length} checks`);
    for (const { name, index } of selected) {
        const mb = availableMb();
        if (mb !== null && mb < MIN_MB) {
            console.log(`#${index}: stopping, only ${mb} MB available (< ${MIN_MB})`);
            stoppedForMemory = index;
            break;
        }
        parseNotes = [];
        // Deterministic per fight: the app's learned-name cache persists across
        // logs, which would make a fight's EI skill names depend on run order.
        resetSkillNameCache();
        const t0 = Date.now();
        let details: any;
        try {
            details = await manager.parseLog(path.join(CORPUS, name), `#${index}`);
        } catch (err) {
            fightLog.push({ fight: index, parseMs: Date.now() - t0, checkMs: 0, status: `parse failed: ${scrub(String((err as Error)?.message ?? err))}` });
            console.log(`#${index}: parse failed`);
            continue;
        }
        const parseMs = Date.now() - t0;
        if (!details?.native) {
            fightLog.push({ fight: index, parseMs, checkMs: 0, status: 'no native carry set', parseNotes });
            console.log(`#${index}: no native carry set, skipped`);
            continue;
        }
        // Step N: the app's parse returns the native report alone. The EI side
        // every check compares against is axilog's EI writer, run on the same
        // input the app parsed and shimmed as an EI-shaped parse was, then
        // joined to the app's native details so `ctx.details` keeps the
        // combined shape the checks were written against.
        try {
            const logPath = path.join(CORPUS, name);
            const eiDoc = axilogBinding.parseFileEi(pairedAxlogPath(logPath) ?? logPath, mapParserSettingsToAxilogOptions({}));
            details = applyEiCompatShims({ ...eiDoc, native: details.native }, logPath);
        } catch (err) {
            fightLog.push({ fight: index, parseMs, checkMs: 0, status: `EI parse failed: ${scrub(String((err as Error)?.message ?? err))}` });
            console.log(`#${index}: EI parse failed, skipped`);
            continue;
        }
        const { native: _n, ...eiOnly } = details;
        const ctx: FightContext = {
            index, details, eiOnly, native: details.native,
            joins: buildJoins(details),
            anon: (e: any) => `m${e?.id}`,
        };
        const t1 = Date.now();
        let fightMismatches = 0;
        for (const check of checks) {
            const agg = aggs.get(check.name)!;
            let rows: Row[];
            try {
                rows = await check.run(ctx);
            } catch (err) {
                agg.errors.push({ fight: index, message: scrub(String((err as Error)?.message ?? err)) });
                continue;
            }
            agg.fightsRun++;
            let bad = 0;
            for (const row of rows) {
                const v = compare(row, check.tol);
                const f = agg.fields[row.field] ?? (agg.fields[row.field] = { matched: 0, total: 0 });
                f.total++;
                agg.total++;
                if (v.ok) {
                    f.matched++;
                    agg.matched++;
                    continue;
                }
                bad++;
                pushWorst(agg.worst, {
                    fight: index, check: check.name, key: row.key, field: row.field,
                    ei: show(row.ei, row.redact), native: show(row.native, row.redact), abs: v.abs, rel: v.rel,
                }, KEEP_WORST);
            }
            if (bad > 0) agg.fightsWithMismatch.push(index);
            fightMismatches += bad;
        }
        const checkMs = Date.now() - t1;
        fightLog.push({ fight: index, parseMs, checkMs, status: 'ok', squad: ctx.joins.length, parseNotes: parseNotes.length ? parseNotes : undefined });
        console.log(`#${index}: squad ${ctx.joins.length}, parse ${parseMs} ms, checks ${checkMs} ms, ${fightMismatches} mismatched rows`);
        details = null;
        (globalThis as any).gc?.();
    }
};

const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
const lpad = (s: string, n: number) => (s.length >= n ? s : ' '.repeat(n - s.length) + s);

const report = () => {
    const results = [...aggs.values()].map((a) => {
        a.worst.sort(worse);
        a.worst.length = Math.min(a.worst.length, KEEP_WORST);
        return a;
    });
    const fightsOk = fightLog.filter((f) => f.status === 'ok').length;

    console.log(`\n== per-check results (${fightsOk} fights compared) ==`);
    console.log(`${pad('check', 26)} ${pad('unit', 4)} ${lpad('matched', 10)} / ${pad('total', 10)} ${lpad('match%', 7)}  fights w/ mismatch  errors`);
    for (const a of results) {
        const pct = a.total ? ((100 * a.matched) / a.total).toFixed(2) : '-';
        console.log(`${pad(a.name, 26)} ${pad(a.unit, 4)} ${lpad(String(a.matched), 10)} / ${pad(String(a.total), 10)} ${lpad(pct, 7)}  ${lpad(`${a.fightsWithMismatch.length}/${a.fightsRun}`, 18)}  ${a.errors.length}`);
    }

    const noted = results.filter((a) => a.note);
    if (noted.length) {
        console.log('');
        for (const a of noted) console.log(`note ${a.name}: ${a.note}`);
    }

    console.log('\n== mismatching fields ==');
    for (const a of results) {
        const bad = Object.entries(a.fields).filter(([, f]) => f.matched < f.total);
        if (!bad.length) continue;
        console.log(`${a.name}: ${bad.map(([k, f]) => `${k} ${f.matched}/${f.total}`).join(', ')}`);
    }

    const errored = results.filter((a) => a.errors.length);
    if (errored.length) {
        console.log('\n== check errors ==');
        for (const a of errored) console.log(`${a.name}: ${a.errors.slice(0, 3).map((e) => `#${e.fight} ${e.message}`).join(' | ')}${a.errors.length > 3 ? ` (+${a.errors.length - 3})` : ''}`);
    }

    const fmt = (m: Mismatch) => `#${m.fight}  ${pad(m.check, 24)} ${pad(m.key, 22)} ${pad(m.field, 22)} ei=${pad(m.ei, 12)} native=${pad(m.native, 12)} rel=${m.rel.toFixed(4)}`;
    if (PER_CHECK > 0) {
        console.log(`\n== worst ${PER_CHECK} per check ==`);
        for (const a of results) a.worst.slice(0, PER_CHECK).forEach((m) => console.log(fmt(m)));
    }
    const all = results.flatMap((a) => a.worst).sort(worse).slice(0, WORST);
    console.log(`\n== worst ${WORST} overall ==`);
    all.forEach((m) => console.log(fmt(m)));

    const elapsed = Date.now() - started;
    console.log(`\n${fightsOk}/${selected.length} fights compared in ${(elapsed / 1000).toFixed(1)} s`
        + (stoppedForMemory ? `; stopped at #${stoppedForMemory} for memory` : ''));

    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({
        generatedAt: new Date().toISOString(),
        axilog: manager.getStatus().version,
        corpusSize: total,
        selected: selected.map((f) => f.index),
        stoppedForMemory,
        elapsedMs: elapsed,
        fights: fightLog,
        checks: results,
    }, null, 1));
    console.log(`JSON report: ${path.relative(process.cwd(), OUT)}`);
};

run().then(report, (err) => {
    console.error(scrub(String(err?.stack ?? err)));
    report();
    process.exit(1);
});
