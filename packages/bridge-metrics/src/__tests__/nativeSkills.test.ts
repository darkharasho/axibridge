/**
 * Oracle + sentinels for nativeSkills. Four load-bearing rules:
 * negative ids are u32 in native (convert to signed, look up unsigned);
 * proc flags are omitted-when-false (materialize false); auto_attack absent
 * is unknown (leave undefined); canonicalize over LABELLED names.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { parseFile, parseFileEi } from '@axiapps/axilog';
import { withVariantLabel } from '../skillCanonicalId';
import { canonicalSkillId } from '../../../../src/test/legacy/skillCanonicalIdEi';
import { squadEntities } from '../nativeRoster';
import {
    GENERIC_SKILL_ICON, toSignedSkillId, getSkillInfo, canonicalNativeSkillId,
    getEntityCasts, getEntityCastCounts, hasRotationCasts,
} from '../nativeSkills';

const FIXTURE = path.resolve(__dirname, '../../../../test-fixtures/axilog/wvw-small.anon.zevtc');
const native: any = parseFile(FIXTURE, { everything: true } as any);
const ei: any = parseFileEi(FIXTURE, { everything: true } as any);
const details = { native };
// What applyEiCompatShims does to EI names (the shim itself lives in src/main).
const labelledEi = {
    skillMap: Object.fromEntries(Object.entries<any>(ei.skillMap).map(([k, v]) => {
        const key = String(Number(k.slice(1)) < 0 ? Number(k.slice(1)) + 2 ** 32 : Number(k.slice(1)));
        return [k, { ...v, name: withVariantLabel(v.name, native.catalogs.skills[key]?.variant_label) }];
    })),
};
const eiIds = Object.keys(ei.skillMap).map((k) => Number(k.slice(1)));
const pairs = ei.players
    .filter((p: any) => !p.notInSquad)
    .map((p: any) => [p, native.entities.find((e: any) => e.instid === p.instanceID)] as const);

describe('nativeSkills oracle', () => {
    it('converts u32 skill ids to the signed spelling EI and the app use', () => {
        expect(toSignedSkillId(4294967294)).toBe(-2);
        expect(toSignedSkillId(4294967264)).toBe(-32);
        expect(toSignedSkillId(5928)).toBe(5928);
    });

    it('matches EI cast counts per (player, skill) — 849/849 squad rows', () => {
        let rows = 0;
        for (const [p, e] of pairs as any) {
            const raw = new Map<number, number>();
            for (const c of getEntityCasts(details, e.id)!) raw.set(c.skillId, (raw.get(c.skillId) ?? 0) + 1);
            for (const r of p.rotation ?? []) {
                rows += 1;
                expect(raw.get(r.id)).toBe(r.skills.length);
            }
            expect([...raw.values()].reduce((a, b) => a + b, 0))
                .toBe((p.rotation ?? []).reduce((s: number, r: any) => s + r.skills.length, 0));
        }
        expect(rows).toBe(849);
    });

    it('matches EI per-cast fields', () => {
        for (const [p, e] of pairs as any) {
            const byId = new Map<number, any[]>();
            for (const c of getEntityCasts(details, e.id)!) (byId.get(c.skillId) ?? byId.set(c.skillId, []).get(c.skillId)!).push(c);
            for (const r of p.rotation ?? []) {
                const n = byId.get(r.id)!.map((c) => [c.castTimeMs, c.durationMs, c.timeGainedMs, c.quickness]);
                const x = r.skills.map((s: any) => [s.castTime, s.duration, s.timeGained, s.quickness]);
                const byTime = (a: any[], b: any[]) => a[0] - b[0] || a[1] - b[1];
                expect(n.sort(byTime)).toEqual(x.sort(byTime));
            }
        }
    });

    it('matches labelled EI names and proc flags on all 515 ids, materializing false', () => {
        for (const id of eiIds) {
            const info = getSkillInfo(details, id);
            const e = labelledEi.skillMap[`s${id}`];
            expect(info.name).toBe(e.name);
            expect([info.isTraitProc, info.isGearProc, info.isUnconditionalProc])
                .toEqual([e.isTraitProc, e.isGearProc, e.isUnconditionalProc]);
        }
        expect(getSkillInfo(details, -32)).toMatchObject({ name: 'Relic of Fireworks (Buff Loss)', isGearProc: true, icon: GENERIC_SKILL_ICON });
    });

    it('canonicalizes exactly like the shimmed EI skillMap (515/515)', () => {
        for (const id of eiIds) expect(canonicalNativeSkillId(details, id)).toBe(canonicalSkillId(labelledEi, id));
        expect(canonicalNativeSkillId(details, 62813)).toBe(62813);
    });

    it('keeps a sigil proc apart from the skill it is named after (axilog 1.29.0)', () => {
        // Sigil of Fire hits are logged as "Flame Blast", also the engineer's flamethrower skill.
        expect(native.catalogs.skills['5931'].name).toBe('Flame Blast');
        expect(native.catalogs.skills['9284'].name).toBe('Flame Blast');
        expect(canonicalNativeSkillId(details, 9284)).toBe(9284);
        expect(canonicalNativeSkillId(details, 5931)).toBe(5931);
        expect(getSkillInfo(details, 9284).name).toBe('Flame Blast (Sigil of Fire)');
        expect(getSkillInfo(details, 9284).icon).toBe(native.catalogs.skills['9284'].icon);
    });

    it('reports auto_attack where EI never did (absent -> present)', () => {
        expect(eiIds.filter((id) => typeof ei.skillMap[`s${id}`].autoAttack === 'boolean')).toHaveLength(0);
        expect(eiIds.filter((id) => getSkillInfo(details, id).autoAttack === true)).toHaveLength(69);
        // 303 since axilog 1.27.0: EI's skillMap also names skills enemy players cast
        // (targets[].rotation), 9 more on this fixture, none of them auto attacks.
        expect(eiIds.filter((id) => getSkillInfo(details, id).autoAttack === false)).toHaveLength(303);
        expect(getSkillInfo(details, 71892).autoAttack).toBe(true);
    });

    it('counts squad casts by canonical signed id', () => {
        const total = new Map<number, number>();
        for (const e of squadEntities(native)) for (const [id, n] of getEntityCastCounts(details, e.id)!) total.set(id, (total.get(id) ?? 0) + n);
        // 313 since axilog 1.29.0: the Sigil of Fire no longer merges into the engineer's Flame Blast.
        expect(total.size).toBe(313);
        expect([...total.values()].reduce((a, b) => a + b, 0)).toBe(1715);
        expect(total.get(-2)).toBe(134);
        expect(total.has(4294967294)).toBe(false);
    });

    it('icons: catalog art, else the lowest same-name member, else generic', () => {
        expect(getSkillInfo(details, 78312).icon).toBe(native.catalogs.skills['78514'].icon);
        expect(getSkillInfo(details, -2).icon).toBe(GENERIC_SKILL_ICON);
        expect(getSkillInfo(details, 5928).icon).toBe(native.catalogs.skills['5928'].icon);
    });
});

describe('nativeSkills sentinels', () => {
    it('returns null — not [] — when the cast gate never ran (casts absent, aftercast present)', () => {
        const row = { aftercast: native.blocks.rotation.by_entity['0'].aftercast };
        const gateOff = { native: { ...native, blocks: { ...native.blocks, rotation: { by_entity: { 0: row } } } } };
        expect(getEntityCasts(gateOff, 0)).toBeNull();
        expect(getEntityCastCounts(gateOff, 0)).toBeNull();
        expect(hasRotationCasts(gateOff)).toBe(false);
    });

    it('returns [] when the pass ran and the entity cast nothing', () => {
        const ran = { native: { blocks: { rotation: { by_entity: { 0: { casts: [], aftercast: {} } } } } } };
        expect(getEntityCasts(ran, 0)).toEqual([]);
        expect(getEntityCastCounts(ran, 0)!.size).toBe(0);
    });

    it('returns null with no rotation block or no native container', () => {
        const { rotation: _omitted, ...blocks } = native.blocks;
        expect(getEntityCasts({ native: { ...native, blocks } }, 0)).toBeNull();
        expect(getEntityCasts({}, 0)).toBeNull();
    });

    it('leaves auto_attack undefined (unknown) when the catalog omits it', () => {
        const id = eiIds.find((x) => native.catalogs.skills[String(x < 0 ? x + 2 ** 32 : x)]?.auto_attack === undefined)!;
        expect(getSkillInfo(details, id).autoAttack).toBeUndefined();
    });

    it('falls back to the placeholder name and generic icon for an id the catalog lacks', () => {
        expect(getSkillInfo(details, 999_999)).toMatchObject({
            name: 'Skill 999999', icon: GENERIC_SKILL_ICON, known: false,
            isTraitProc: false, isGearProc: false, isUnconditionalProc: false,
        });
        expect(canonicalNativeSkillId({}, 9284)).toBe(9284);
    });
});
