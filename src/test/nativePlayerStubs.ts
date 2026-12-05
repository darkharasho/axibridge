/**
 * Restates a hand-built, EI-shaped details object as the native rows unit 8a's
 * per-player totals read, so aggregation tests written in EI's vocabulary keep
 * their expected values. Test-only; deleted with the EI path at Step N.
 *
 * Mechanical rules (each block is written only when some player carries its
 * EI source, so "block absent" stays expressible):
 *
 * - every `players[]` entry gets a native entity (`squad`, or
 *   `friendly_player` for `notInSquad`) joined by `instanceID` <-> `instid`;
 *   a player with no `instanceID` gets one (`100 + index`), as
 *   `withBreakdownNative` does. Entities already in `details.native` are kept
 *   and joined by `instid`, else by account;
 * - every EI target index `t` becomes an `enemy_player` entity `900 + t` (900
 *   is the id unit-4/7 stubs already use for "the enemy"; `elite_spec` from the
 *   target's `profession`; an `isFake` target becomes an `npc`);
 * - `activeTimes[0]` -> `replay.by_entity[id].active_ms`; `durationMS` ->
 *   `encounter.duration_ms`;
 * - `defenses[0]` -> `blocks.defenses` (+ `damage.taken`);
 * - `support[0]` -> `blocks.support`; `stunBreak`/`removedStunDuration` (from
 *   `defenses[0]` when present there, else `support[0]`; seconds) ->
 *   `blocks.cc`; `boonStripDownContribution` -> `blocks.contribution`;
 * - `statsAll[0].appliedCrowdControl{,Duration}` -> `cc.applied_*`;
 * - `dpsAll[0]` -> `damage.{total,dps,breakbar_damage_dealt}`;
 *   `statsTargets[t][0]` -> `damage.per_target[900+t].detail`;
 * - the EI down-contribution chain -> `contribution.downs_contribution.damage`;
 * - `outgoingHealingAllies`/`outgoingBarrierAllies` -> `healing.detail.by_ally`;
 * - `minions[]` -> `blocks.minions` + `catalogs.minions`;
 * - `damageModifiers` / `incomingDamageModifiers` (phase 0; EI incoming ids are
 *   already negative) -> `damage_mods.by_entity[id].overall`;
 * - `rotation` -> `blocks.rotation` casts (unless a stub already has them);
 * - `totalDamageTaken` -> `damage.by_skill_taken` (attempt hits in `outcomes`,
 *   `playerTotal` -> `player_total`); `targets[].totalDamageDist` -> the enemy
 *   entity's `by_skill`; `skillMap` -> `catalogs.skills` names and icons;
 * - `combatReplayData.{down,dead}` -> `replay.by_entity[id].{down,dead}` for
 *   players and `replay.tracks.by_entity[900+t].{down,dead}_intervals` for
 *   targets;
 * - `buffUptimes` -> `blocks.boons` (`uptime_pct` = presence for intensity,
 *   uptime for duration), with `buffMap` restated as `catalogs.buffs`.
 */
const U32 = 2 ** 32;
const unsigned = (id: number) => (id < 0 ? id + U32 : id);
const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

const DEFENSES: Record<string, string> = {
    blockedCount: 'blocked_count', evadedCount: 'evaded_count', dodgeCount: 'dodge_count',
    missedCount: 'missed_count', interruptedCount: 'interrupted_count', invulnedCount: 'invulned_count',
    damageBarrier: 'barrier_damage', damageBarrierCount: 'barrier_count',
    conditionDamageTaken: 'condition_damage', conditionDamageTakenCount: 'condition_count',
    powerDamageTaken: 'power_damage', powerDamageTakenCount: 'power_count',
    strikeDamageTaken: 'strike_damage', strikeDamageTakenCount: 'strike_count',
    lifeLeechDamageTaken: 'life_leech_damage', lifeLeechDamageTakenCount: 'life_leech_count',
    breakbarDamageTaken: 'breakbar_damage', breakbarDamageTakenCount: 'breakbar_count',
    downCount: 'downs_taken', deadCount: 'deaths',
    receivedCrowdControl: 'received_cc_count', receivedCrowdControlDuration: 'received_cc_duration_ms',
    boonStrips: 'boon_strips_taken',
};
const SUPPORT: Record<string, string> = {
    condiCleanse: 'cleanses', condiCleanseSelf: 'cleanses_self', condiCleanseMinions: 'cleanses_minions',
    condiCleanseArcdps: 'cleanses_arcdps', condiCleanseArcdpsByMinion: 'cleanses_arcdps_by_minion',
    condiCleanseArcdpsOnMinion: 'cleanses_arcdps_on_minion', boonStrips: 'strips', boonStripsArcdps: 'strips_arcdps',
    boonStripsArcdpsByMinion: 'strips_arcdps_by_minion', boonStripsArcdpsOnMinion: 'strips_arcdps_on_minion',
    resurrects: 'resurrects',
};
const TARGET: Record<string, string> = {
    connectedDamageCount: 'connected_hits', connectedDmg: 'connected_damage',
    connectedDirectDamageCount: 'direct_count', directDmg: 'direct_damage', criticalRate: 'crit_count',
    criticalDmg: 'crit_damage', flankingRate: 'flank_count', glanceRate: 'glance_count',
    critableDirectDamageCount: 'critable_direct_count', againstDownedCount: 'against_downed_count',
    againstDownedDamage: 'against_downed_damage', missed: 'missed', evaded: 'evaded', blocked: 'blocked',
    invulned: 'invulned', interrupts: 'interrupts', killed: 'killed', downed: 'downed',
    downContribution: 'downs_contribution_damage', appliedCrowdControl: 'applied_total',
    appliedCrowdControlDuration: 'applied_duration_ms', appliedCrowdControlDownContribution: 'applied_downs_contribution',
    appliedCrowdControlDurationDownContribution: 'applied_duration_downs_contribution_ms',
};

/** Present on a native row only when the EI row carried it (newer axilog only). */
const OPTIONAL_SUPPORT = new Set(['cleanses_minions', 'cleanses_arcdps', 'cleanses_arcdps_by_minion',
    'cleanses_arcdps_on_minion', 'strips_arcdps', 'strips_arcdps_by_minion', 'strips_arcdps_on_minion']);

/** EI `totalDamageTaken` rows -> native `by_skill_taken` (attempt hits under `outcomes`). */
const takenRows = (list: any[]): Record<string, any> => {
    const out: Record<string, any> = {};
    for (const r of (list ?? []).flatMap((l: any) => l ?? [])) {
        out[unsigned(n(r?.id))] = {
            total: n(r?.totalDamage), hits: n(r?.connectedHits ?? r?.hits), connected_hits: n(r?.connectedHits),
            min: n(r?.min), max: n(r?.max),
            ...(typeof r?.playerTotal === 'number' ? { player_total: r.playerTotal } : {}),
            outcomes: {
                attempt_hits: n(r?.hits), blocked: n(r?.blocked), evaded: n(r?.evaded), glance: n(r?.glance ?? r?.glanced),
                missed: n(r?.missed), invulned: n(r?.invulned), interrupted: n(r?.interrupted), indirect: Boolean(r?.indirectDamage),
            },
        };
    }
    return out;
};

/** EI's `computeDownContribution` chain, restated so stubs keep its answer. */
const eiDownContribution = (p: any): number => {
    const all = p?.statsAll?.[0]?.downContribution;
    if (typeof all === 'number' && all > 0) return all;
    let total = 0;
    for (const list of p?.totalDamageDist ?? []) for (const e of list ?? []) total += n(e?.downContribution);
    if (total > 0) return total;
    for (const t of p?.statsTargets ?? []) total += n(t?.[0]?.downContribution);
    return total;
};

export const withPlayerStatsNative = <T extends Record<string, any>>(details: T): T => {
    const d: any = details;
    const players: any[] = Array.isArray(d?.players) ? d.players : [];
    const native = d.native
        ? { ...d.native }
        : { axilog: { schema: '1.0' }, entities: [], blocks: {}, catalogs: {}, coverage: {} };
    const entities: any[] = [...(native.entities ?? [])];
    const blocks: any = { ...(native.blocks ?? {}) };
    const catalogs: any = { ...(native.catalogs ?? {}) };
    const byEntity = (block: string) => {
        blocks[block] = { ...(blocks[block] ?? {}), by_entity: { ...(blocks[block]?.by_entity ?? {}) } };
        return blocks[block].by_entity as Record<string, any>;
    };
    const any = (pred: (p: any) => boolean) => players.some(pred);

    let nextId = Math.max(-1, ...entities.map((e) => n(e.id)).filter((x) => x < 900)) + 1;
    const ids: number[] = players.map((p, i) => {
        const role = p?.notInSquad ? 'friendly_player' : 'squad';
        if (p.instanceID === undefined) p.instanceID = 100 + i;
        let entity = entities.find((e) => e.instid !== undefined && e.instid === p.instanceID)
            ?? entities.find((e) => e.instid === undefined && e.role === role && e.account === p.account);
        if (!entity) {
            entity = { id: nextId++, account: p.account, character: p.name ?? p.account, role, elite_spec: p.profession };
            entities.push(entity);
        }
        entity.instid = p.instanceID;
        if (p.group !== undefined && entity.subgroup === undefined) entity.subgroup = p.group;
        if (p.hasCommanderTag && !entity.commander) entity.commander = { guid: 'stub', segments: [[0, 1]], variant: 'stub' };
        return Number(entity.id);
    });
    const maxTargets = Math.max(0, ...players.map((p) => (Array.isArray(p?.statsTargets) ? p.statsTargets.length : 0)),
        Array.isArray(d.targets) ? d.targets.length : 0);
    for (let t = 0; t < maxTargets; t++) {
        if (!entities.some((e) => e.id === 900 + t)) {
            const target = d.targets?.[t];
            // EI target `profession` is the elite spec; a fake target is an NPC, not a curated enemy.
            entities.push(target?.isFake
                ? { id: 900 + t, role: 'npc', name: target?.name, combat_participant: true }
                : { id: 900 + t, role: 'enemy_player', elite_spec: target?.profession, name: target?.name, combat_participant: true });
        }
    }

    if (d.durationMS !== undefined && native.encounter?.duration_ms === undefined) {
        native.encounter = { ...(native.encounter ?? {}), duration_ms: d.durationMS };
    }
    if (any((p) => Array.isArray(p?.activeTimes))) {
        const replay = byEntity('replay');
        players.forEach((p, i) => {
            if (!Array.isArray(p?.activeTimes)) return;
            replay[ids[i]] = { ...(replay[ids[i]] ?? {}), active_ms: n(p.activeTimes[0]) };
        });
    }
    if (any((p) => p?.defenses?.[0])) {
        const defenses = byEntity('defenses');
        players.forEach((p, i) => {
            const src = p?.defenses?.[0];
            if (!src) return;
            const row: any = {};
            for (const [ei, nat] of Object.entries(DEFENSES)) row[nat] = n(src[ei]);
            row.boon_strips_taken_duration_ms = n(src.boonStripsTime) * 1000;
            defenses[ids[i]] = row;
        });
    }
    if (any((p) => p?.support?.[0] || p?.statsAll?.[0])) {
        const support = byEntity('support');
        const cc = byEntity('cc');
        const contribution = byEntity('contribution');
        players.forEach((p, i) => {
            const sup = p?.support?.[0];
            const def = p?.defenses?.[0];
            const stats = p?.statsAll?.[0];
            if (sup) {
                const row: any = {};
                for (const [ei, nat] of Object.entries(SUPPORT)) if (ei in sup || !OPTIONAL_SUPPORT.has(nat)) row[nat] = n(sup[ei]);
                row.strips_duration_ms = n(sup.boonStripsTime) * 1000;
                support[ids[i]] = row;
            }
            const stunSrc = def && 'stunBreak' in def ? def : sup;
            cc[ids[i]] = {
                ...(cc[ids[i]] ?? {}),
                applied_total: n(stats?.appliedCrowdControl),
                applied_duration_ms: n(stats?.appliedCrowdControlDuration),
                stun_breaks: n(stunSrc?.stunBreak),
                removed_stun_duration_ms: n(stunSrc?.removedStunDuration) * 1000,
            };
            const prev = contribution[ids[i]] ?? {};
            contribution[ids[i]] = {
                ...prev,
                downs_contribution: {
                    ...(prev.downs_contribution ?? {}),
                    damage: prev.downs_contribution?.damage ?? eiDownContribution(p),
                    strips: n(sup?.boonStripDownContribution),
                    strips_duration_ms: n(sup?.boonStripDownContributionTime) * 1000,
                },
            };
        });
    }
    if (any((p) => p?.dpsAll?.[0] || p?.statsTargets || p?.defenses?.[0] || p?.totalDamageTaken || p?.totalDamageDist)) {
        const damage = byEntity('damage');
        players.forEach((p, i) => {
            const prev = damage[ids[i]] ?? {};
            const perTarget: Record<string, any> = { ...(prev.per_target ?? {}) };
            (p?.statsTargets ?? []).forEach((t: any, ti: number) => {
                const src = t?.[0];
                if (!src) return;
                const detail: any = {};
                for (const [ei, nat] of Object.entries(TARGET)) detail[nat] = n(src[ei]);
                perTarget[900 + ti] = { total: n(src.totalDmg), ...(perTarget[900 + ti] ?? {}), detail };
            });
            damage[ids[i]] = {
                ...prev,
                total: prev.total ?? n(p?.dpsAll?.[0]?.damage),
                dps: prev.dps ?? n(p?.dpsAll?.[0]?.dps),
                // Native counts breakbar in tenths of a point (EI = native / 10).
                breakbar_damage_dealt: prev.breakbar_damage_dealt ?? Math.round(n(p?.dpsAll?.[0]?.breakbarDamage) * 10),
                taken: prev.taken ?? n(p?.defenses?.[0]?.damageTaken),
                per_target: perTarget,
                ...(Array.isArray(p?.totalDamageTaken) && !prev.by_skill_taken ? { by_skill_taken: takenRows(p.totalDamageTaken) } : {}),
            };
        });
    }
    if ((d.targets ?? []).some((t: any) => t?.totalDamageDist)) {
        const damage = byEntity('damage');
        (d.targets ?? []).forEach((t: any, ti: number) => {
            if (!t?.totalDamageDist) return;
            const bySkill: Record<string, any> = {};
            for (const r of t.totalDamageDist?.[0] ?? []) {
                bySkill[unsigned(n(r?.id))] = { total: n(r?.totalDamage), connected_hits: n(r?.connectedHits), min: n(r?.min), max: n(r?.max) };
            }
            damage[900 + ti] = { ...(damage[900 + ti] ?? {}), by_skill: bySkill };
        });
    }
    if (Object.keys(d.skillMap ?? {}).length > 0) {
        const skills: Record<string, any> = { ...(catalogs.skills ?? {}) };
        for (const [k, v] of Object.entries<any>(d.skillMap)) {
            const id = String(unsigned(Number(String(k).replace(/^s/, ''))));
            if (skills[id]) continue;
            skills[id] = { name: v?.name, ...(v?.icon ? { icon: v.icon } : {}) };
        }
        catalogs.skills = skills;
    }
    if (any((p) => p?.extHealingStats?.outgoingHealingAllies || p?.extBarrierStats?.outgoingBarrierAllies)) {
        const healing = byEntity('healing');
        players.forEach((p, i) => {
            const heal: any[] = p?.extHealingStats?.outgoingHealingAllies ?? [];
            const barrier: any[] = p?.extBarrierStats?.outgoingBarrierAllies ?? [];
            const byAlly: Record<string, any> = {};
            const sum = (phases: any[] | undefined, f: string) => (phases ?? []).reduce((s, ph) => s + n(ph?.[f]), 0);
            for (let a = 0; a < Math.max(heal.length, barrier.length); a++) {
                const row = { healing: sum(heal[a], 'healing'), downed_healing: sum(heal[a], 'downedHealing'), barrier: sum(barrier[a], 'barrier') };
                if (row.healing || row.downed_healing || row.barrier) byAlly[ids[a] ?? 800 + a] = row;
            }
            const prev = healing[ids[i]] ?? { runs_extension: false };
            healing[ids[i]] = { ...prev, detail: { by_skill: {}, barrier_by_skill: {}, ...(prev.detail ?? {}), by_ally: byAlly } };
        });
    }
    if (any((p) => Array.isArray(p?.minions))) {
        const minions = byEntity('minions');
        const catalog: Record<string, any> = { ...(catalogs.minions ?? {}) };
        let mid = Object.keys(catalog).length;
        players.forEach((p, i) => {
            if (!Array.isArray(p?.minions)) return;
            minions[ids[i]] = p.minions.map((m: any) => {
                const minionId = mid++;
                catalog[minionId] = { name: m?.name };
                const taken: Record<string, any> = {};
                for (const e of m?.totalDamageTakenDist?.[0] ?? []) {
                    taken[unsigned(n(e?.id))] = {
                        total: n(e?.totalDamage ?? e?.damageTaken), hits: n(e?.hits), connected_hits: n(e?.connectedHits),
                        blocked: n(e?.blocked), evaded: n(e?.evaded), glance: n(e?.glance ?? e?.glanced), missed: n(e?.missed),
                        invulned: n(e?.invulned), interrupted: n(e?.interrupted),
                    };
                }
                return { minion_id: minionId, taken };
            });
        });
        catalogs.minions = catalog;
    }
    if (any((p) => Array.isArray(p?.damageModifiers) || Array.isArray(p?.incomingDamageModifiers))) {
        const mods = byEntity('damage_mods');
        players.forEach((p, i) => {
            const overall: Record<string, any> = { ...(mods[ids[i]]?.overall ?? {}) };
            for (const m of [...(p?.damageModifiers ?? []), ...(p?.incomingDamageModifiers ?? [])]) {
                const ph = m?.damageModifiers?.[0];
                if (!ph) continue;
                overall[String(m.id)] = {
                    damage_gain: n(ph.damageGain), hit_count: n(ph.hitCount),
                    total_hit_count: n(ph.totalHitCount), total_damage: n(ph.totalDamage),
                };
            }
            mods[ids[i]] = { ...(mods[ids[i]] ?? {}), overall };
        });
    }
    if (any((p) => p?.combatReplayData) || (d.targets ?? []).some((t: any) => t?.combatReplayData)) {
        const replay = byEntity('replay');
        const pairs = (v: any) => (Array.isArray(v) ? v.filter(Array.isArray).map((x: any) => [n(x[0]), n(x[1])]) : []);
        players.forEach((p, i) => {
            if (!p?.combatReplayData) return;
            replay[ids[i]] = { ...(replay[ids[i]] ?? {}), down: pairs(p.combatReplayData.down), dead: pairs(p.combatReplayData.dead) };
        });
        const tracks = { ...(blocks.replay.tracks ?? {}), by_entity: { ...(blocks.replay.tracks?.by_entity ?? {}) } };
        (d.targets ?? []).forEach((t: any, ti: number) => {
            if (!t?.combatReplayData) return;
            tracks.by_entity[900 + ti] = {
                samples: [], dc_intervals: [], ...(tracks.by_entity[900 + ti] ?? {}),
                down_intervals: pairs(t.combatReplayData.down), dead_intervals: pairs(t.combatReplayData.dead),
            };
        });
        blocks.replay.tracks = tracks;
    }
    if (any((p) => Array.isArray(p?.buffUptimes))) {
        const boons = byEntity('boons');
        const buffs: Record<string, any> = { ...(catalogs.buffs ?? {}) };
        for (const [k, v] of Object.entries<any>(d.buffMap ?? {})) {
            const id = String(k).replace(/^b/, '');
            if (buffs[id]) continue;
            buffs[id] = {
                name: v?.name,
                kind: v?.classification === 'Boon' ? 'boon' : v?.classification === 'Condition' ? 'condition' : 'effect',
                stacking: v?.stacking ? 'intensity' : 'duration',
                ...(v?.icon ? { icon: v.icon } : {}),
            };
        }
        catalogs.buffs = buffs;
        players.forEach((p, i) => {
            if (!Array.isArray(p?.buffUptimes)) return;
            const rows: Record<string, any> = { ...(boons[ids[i]] ?? {}) };
            for (const b of p.buffUptimes) {
                const stacking = buffs[String(b?.id)]?.stacking === 'intensity';
                const data = b?.buffData?.[0] ?? {};
                rows[String(b?.id)] = {
                    uptime_pct: n(stacking ? data.presence : data.uptime),
                    ...(stacking ? { avg_stacks: n(data.uptime) } : {}),
                    generation: {},
                };
            }
            boons[ids[i]] = rows;
        });
    }
    if (any((p) => Array.isArray(p?.rotation))) {
        const rotation = byEntity('rotation');
        players.forEach((p, i) => {
            if (!Array.isArray(p?.rotation) || rotation[ids[i]]?.casts) return;
            rotation[ids[i]] = {
                ...(rotation[ids[i]] ?? {}),
                casts: p.rotation.flatMap((r: any) => (r?.skills ?? []).map((sk: any) => ({
                    skill_id: unsigned(n(r?.id)), cast_time_ms: n(sk?.castTime), duration_ms: n(sk?.duration),
                    time_gained_ms: n(sk?.timeGained), quickness: n(sk?.quickness),
                }))),
            };
        });
    }
    d.native = { ...native, entities, blocks, catalogs };
    return details;
};
