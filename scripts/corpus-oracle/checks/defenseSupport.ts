/**
 * Unit 6: defense, support and healing. Mirrors unit6DefenseSupport.oracle,
 * combatMetrics.native and computeFightBreakdown.native tests.
 *
 * EI-side caveat inherited from production: applyEiCompatShims fills
 * `support[0].boonStripDownContribution` FROM native, so strip down
 * contribution agreeing here proves the join, not the number.
 */
import {
    computeOutgoingCrowdControl, computeIncomingDisruptions, computeDownContribution,
    computeSquadBarrier, computeSquadHealing, applySquadStabilityGeneration,
    computeEntityOutgoingCrowdControl, computeEntityIncomingDisruptions, computeEntityDownContribution,
    computeEntitySquadBarrier, computeEntitySquadHealing, computeSquadStabilityGenerationNative,
    getEntityStrips, getEntityStripsTaken, getEntityBarrierAbsorbed, getEntityBarrierOut,
} from '@axiapps/bridge-metrics';
import { ingestLogHealEffectiveness } from '../../../src/renderer/stats/computeHealEffectivenessData';
import { ingestLogHealEffectivenessEi } from '../../../src/test/legacy/computeHealEffectivenessDataEi';
import { computeStripSpikesData } from '../../../src/renderer/stats/computeStripSpikesData';
import { computeStripSpikesDataEi } from '../../../src/test/legacy/computeStripSpikesDataEi';
import type { Check, Row } from '../types';

const sumPhases = (list: any, field: string) => (Array.isArray(list) ? list : []).reduce((s: number, ph: any) => s + (Array.isArray(ph)
    ? ph.reduce((t: number, e: any) => t + Number(e?.[field] || 0), 0)
    : Number(ph?.[field] || 0)), 0);

/** Variant labels ("(Primal Burst)") are native-only presentation; fold them for the join. */
const baseName = (name: string) => name.replace(/ \([^)]*\)$/, '');

export const defenseSupportChecks: Check[] = [
    {
        name: 'support.member',
        unit: '6',
        description: 'per member: outgoing CC (count/duration/tiered), incoming CC+strips (count), down contribution, squad healing/barrier: EI player fns vs native twins',
        run: ({ details, joins, anon }) => {
            const rows: Row[] = [];
            for (const { entity, player } of joins) {
                if (!player) continue;
                const key = anon(entity);
                for (const m of ['count', 'duration', 'tiered'] as const) {
                    rows.push({ key, field: `ccOut.${m}`, ei: computeOutgoingCrowdControl(player, m), native: computeEntityOutgoingCrowdControl(details, entity.id, m) });
                }
                const ein = computeIncomingDisruptions(player, 'count');
                const nin = computeEntityIncomingDisruptions(details, entity.id, 'count');
                rows.push({ key, field: 'ccIn.count', ei: ein.cc.total, native: nin.cc.total });
                rows.push({ key, field: 'stripsIn.count', ei: ein.strips.total, native: nin.strips.total });
                // EI boonStripsTime is seconds; native ms (allowlisted unit fix).
                rows.push({ key, field: 'stripsIn.durationMs', ei: Number(player.defenses?.[0]?.boonStripsTime ?? 0) * 1000, native: getEntityStripsTaken(details, entity.id)?.durationMs ?? 0, tol: { abs: 1 } });
                rows.push({ key, field: 'downContribution', ei: computeDownContribution(player), native: computeEntityDownContribution(details, entity.id) });
                rows.push({ key, field: 'squadHealing', ei: computeSquadHealing(player), native: computeEntitySquadHealing(details, entity.id) });
                rows.push({ key, field: 'squadBarrier', ei: computeSquadBarrier(player), native: computeEntitySquadBarrier(details, entity.id) });
            }
            return rows;
        },
    },
    {
        name: 'support.stability',
        unit: '6',
        description: 'per member: stability generation (s), EI applySquadStabilityGeneration vs native; EI rounds generation to 3dp (bound 0.0005*dur*squad/1000)',
        run: ({ details, eiOnly, joins, anon }) => {
            const squad = (eiOnly.players ?? []).filter((p: any) => !p.notInSquad).map((p: any) => ({ ...p }));
            applySquadStabilityGeneration(squad, { durationMS: eiOnly.durationMS, buffMap: eiOnly.buffMap });
            const byInstid = new Map(squad.map((p: any) => [Number(p.instanceID), p]));
            const nat = computeSquadStabilityGenerationNative(details);
            const bound = (0.0005 * Number(eiOnly.durationMS || 0) * squad.length) / 1000;
            return joins.filter((j) => j.player).map(({ entity }) => ({
                key: anon(entity), field: 'stabGeneration',
                ei: (byInstid.get(Number(entity.instid)) as any)?.stabGeneration ?? null,
                native: nat.get(entity.id) ?? 0,
                tol: { abs: bound },
            }));
        },
    },
    {
        name: 'support.breakdown',
        unit: '6',
        description: 'per member (fight breakdown inputs): strips out/in count, barrier absorbed, barrier out: EI support/defenses/extBarrierStats vs native',
        run: ({ details, joins, anon }) => {
            const rows: Row[] = [];
            for (const { entity, player } of joins) {
                if (!player) continue;
                const key = anon(entity);
                rows.push({ key, field: 'stripsOut', ei: Number(player.support?.[0]?.boonStrips || 0), native: getEntityStrips(details, entity.id)?.count ?? 0 });
                rows.push({ key, field: 'stripsIn', ei: Number(player.defenses?.[0]?.boonStrips || 0), native: getEntityStripsTaken(details, entity.id)?.count ?? 0 });
                rows.push({ key, field: 'barrierAbsorbed', ei: Number(player.defenses?.[0]?.damageBarrier || 0), native: getEntityBarrierAbsorbed(details, entity.id) });
                rows.push({ key, field: 'barrierOut', ei: sumPhases(player.extBarrierStats?.outgoingBarrier, 'barrier'), native: getEntityBarrierOut(details, entity.id) });
            }
            return rows;
        },
    },
    {
        name: 'healEffectiveness',
        unit: '6',
        description: 'fight totals (incoming damage, healing, barrier) and top-25 skill rows by name: legacy EI vs ingestLogHealEffectiveness',
        run: ({ details, eiOnly, index }) => {
            const next = ingestLogHealEffectiveness({ filePath: `f${index}`, details }, 0);
            const prev = ingestLogHealEffectivenessEi({ filePath: `f${index}`, details: eiOnly }, 0);
            if (!next || !prev) return [{ key: 'fight', field: 'present', ei: Boolean(prev), native: Boolean(next) }];
            const rows: Row[] = [
                { key: 'fight', field: 'incomingDamage', ei: prev.incomingDamage, native: next.incomingDamage },
                { key: 'fight', field: 'healing', ei: prev.healing, native: next.healing },
                { key: 'fight', field: 'barrier', ei: prev.barrier, native: next.barrier },
            ];
            for (const table of ['healingSkills', 'incomingDamageSkills'] as const) {
                const e = new Map(prev[table].map((r) => [baseName(r.skillName), r]));
                const n = new Map(next[table].map((r) => [baseName(r.skillName), r]));
                // Top-25 on each side: a row only one side ranks is a cutoff
                // artifact unless its amount differs too, so compare amounts
                // for rows on both sides and only rank membership otherwise.
                for (const name of new Set([...e.keys(), ...n.keys()])) {
                    const a = e.get(name);
                    const b = n.get(name);
                    const key = `${table}#${a ? prev[table].indexOf(a) : next[table].indexOf(b!)}`;
                    if (a && b) {
                        rows.push({ key, field: 'amount', ei: a.amount, native: b.amount });
                        rows.push({ key, field: 'hits', ei: a.hits, native: b.hits });
                    } else {
                        rows.push({ key, field: 'inTop25', ei: Boolean(a), native: Boolean(b) });
                    }
                }
            }
            return rows;
        },
    },
    {
        name: 'stripSpikes',
        unit: '6',
        description: 'per member: strips, strip time, strip down contribution: legacy EI vs computeStripSpikesData',
        run: ({ details, joins, anon, index }) => {
            const log = [{ filePath: `f${index}`, details }];
            const next = computeStripSpikesData(log).fights[0]?.values ?? {};
            const prev = computeStripSpikesDataEi(log).fights[0]?.values ?? {};
            const rows: Row[] = [];
            const keyOf = new Map(joins.map((j) => [String(j.entity.account || j.entity.character || 'Unknown'), anon(j.entity)]));
            for (const acct of new Set([...Object.keys(prev), ...Object.keys(next)])) {
                const key = keyOf.get(acct);
                if (!key) continue;
                const a: any = prev[acct] ?? {};
                const b: any = next[acct] ?? {};
                for (const f of ['strips', 'stripTime', 'stripDownContrib']) rows.push({ key, field: f, ei: a[f] ?? 0, native: b[f] ?? 0 });
            }
            return rows;
        },
    },
];
