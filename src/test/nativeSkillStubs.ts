/**
 * Restates a hand-built, EI-shaped rotation fixture as the native container
 * unit 7's readers consume.
 *
 * Skill-usage and rotation tests were written in EI's vocabulary
 * (`players[].rotation`, `skillMap`, `activeTimes`, `durationMS`, `group`);
 * since unit 7 those computes read only `details.native`. Rather than rewrite
 * every case, the fixture is converted mechanically:
 *
 * - players -> `entities` (`squad`, or `friendly_player` for `notInSquad`),
 *   `account`, `character` (EI `name`), `elite_spec` (EI `profession`),
 *   `subgroup` (EI `group`); entity id = index.
 * - `rotation[].skills[]` -> `blocks.rotation.by_entity[id].casts`, one cast
 *   per entry. A player with NO `rotation` gets no `casts` field (the cast gate
 *   never ran), not an empty list.
 * - `activeTimes[0]` -> `blocks.replay.by_entity[id].active_ms`;
 *   `durationMS` -> `encounter.duration_ms`.
 * - `skillMap` -> `catalogs.skills`, keyed by the UNSIGNED id (native writes
 *   arcdps's negative ids as u32), with native spellings: `auto_attack` only
 *   when boolean, `is_*_proc` only when true (omitted-when-false).
 */
const U32 = 2 ** 32;
const unsigned = (id: number) => (id < 0 ? id + U32 : id);

export const eiRotationToNative = (ei: any): any => {
    const players: any[] = Array.isArray(ei?.players) ? ei.players : [];
    const skills: Record<string, any> = {};
    for (const [k, v] of Object.entries<any>(ei?.skillMap ?? {})) {
        const entry: any = { name: v?.name };
        if (v?.icon) entry.icon = v.icon;
        if (typeof v?.autoAttack === 'boolean') entry.auto_attack = v.autoAttack;
        if (v?.isTraitProc === true) entry.is_trait_proc = true;
        if (v?.isGearProc === true) entry.is_gear_proc = true;
        if (v?.isUnconditionalProc === true) entry.is_unconditional_proc = true;
        skills[String(unsigned(Number(String(k).replace(/^s/, ''))))] = entry;
    }
    const rotation: Record<string, any> = {};
    const replay: Record<string, any> = {};
    players.forEach((p, id) => {
        replay[id] = { active_ms: Array.isArray(p?.activeTimes) ? Number(p.activeTimes[0] ?? 0) : 0 };
        if (!Array.isArray(p?.rotation)) return;
        rotation[id] = {
            casts: p.rotation.flatMap((r: any) => (Array.isArray(r?.skills) ? r.skills : []).map((sk: any) => ({
                skill_id: unsigned(Number(r?.id ?? 0)),
                cast_time_ms: Number(sk?.castTime ?? sk?.time ?? 0),
                duration_ms: Number(sk?.duration ?? 0),
                time_gained_ms: Number(sk?.timeGained ?? 0),
                quickness: Number(sk?.quickness ?? 0),
                ...(sk?.interruptedBy != null ? { interrupted_by: unsigned(Number(sk.interruptedBy)) } : {}),
            }))),
        };
    });
    return {
        axilog: { schema: '1.0' },
        encounter: ei?.durationMS === undefined ? {} : { duration_ms: ei.durationMS },
        entities: players.map((p, id) => ({
            id,
            account: p?.account,
            character: p?.name,
            role: p?.notInSquad ? 'friendly_player' : 'squad',
            elite_spec: p?.profession,
            ...(p?.group === undefined ? {} : { subgroup: p.group }),
        })),
        catalogs: { skills },
        blocks: { rotation: { by_entity: rotation }, replay: { by_entity: replay } },
        coverage: {},
    };
};

/**
 * Adds what the unit-7 breakdown slices of `computePlayerAggregation` read to
 * a hand-built, EI-shaped details object, so aggregation tests written against
 * `totalDamageDist` / `targetDamageDist` / `extHealingStats` / `rotation` keep
 * their expected values:
 *
 * - every squad player gets an `instanceID` and a matching native entity
 *   (`instid`); an existing `details.native` (e.g. a unit-4 damage stub with
 *   entity ids starting at 1) is kept and joined by account;
 * - an `enemy_player` entity 900 — the target id unit-4 stubs already use in
 *   `per_target` — so enemy-target rows are recognised;
 * - `blocks.damage` (only when the stub has none): `by_skill` from
 *   `totalDamageDist` (EI `connectedHits` -> native `hits`, EI `hits` ->
 *   `outcomes.attempt_hits`) and `per_target[900]` from `targetDamageDist`;
 * - `blocks.contribution.downs_contribution_by_skill` from `totalDamageDist`;
 * - `blocks.healing` from `totalHealingDist` / `totalBarrierDist`;
 * - `blocks.rotation` casts from `rotation` (one per `skills[]` entry);
 * - `catalogs.skills` / `catalogs.buffs` from `skillMap` / `buffMap`.
 */
export const withBreakdownNative = (details: any): any => {
    const ENEMY = 900;
    const players: any[] = (Array.isArray(details?.players) ? details.players : []).filter((p: any) => !p?.notInSquad);
    const native = details.native ? { ...details.native } : { axilog: { schema: '1.0' }, entities: [], blocks: {}, catalogs: {}, coverage: {} };
    const entities: any[] = [...(native.entities ?? [])];
    const blocks: any = { ...(native.blocks ?? {}) };
    const hadDamage = Boolean(blocks.damage?.by_entity);
    const damage: Record<string, any> = { ...(blocks.damage?.by_entity ?? {}) };
    const contribution: Record<string, any> = { ...(blocks.contribution?.by_entity ?? {}) };
    const healing: Record<string, any> = {};
    const rotation: Record<string, any> = {};
    let nextId = Math.max(0, ...entities.map((e) => Number(e.id) || 0)) + 1;
    players.forEach((p, i) => {
        let entity = entities.find((e) => e.role === 'squad' && e.account === p.account);
        if (!entity) {
            entity = { id: nextId++, account: p.account, character: p.name ?? p.account, role: 'squad', elite_spec: p.profession };
            entities.push(entity);
        }
        const instid = Number(p.instanceID ?? 100 + i);
        p.instanceID = instid;
        entity.instid = instid;
        const id = String(entity.id);
        const totals: any[] = p.totalDamageDist?.[0] ?? [];
        if (!hadDamage) {
            const targetRows = (p.targetDamageDist ?? []).flatMap((g: any) => (g ?? []).flatMap((l: any) => l ?? []));
            const perTargetSkills: Record<string, any> = {};
            for (const r of targetRows) {
                const prev = perTargetSkills[unsigned(r.id)];
                perTargetSkills[unsigned(r.id)] = {
                    total: (prev?.total ?? 0) + Number(r.totalDamage ?? 0),
                    hits: (prev?.hits ?? 0) + Number(r.hits ?? 0),
                    min: Number(r.min ?? 0), max: Number(r.max ?? 0),
                };
            }
            damage[id] = {
                by_skill: Object.fromEntries(totals.map((r) => [unsigned(r.id), {
                    total: Number(r.totalDamage ?? 0), hits: Number(r.connectedHits ?? r.hits ?? 0),
                    outcomes: { attempt_hits: Number(r.hits ?? r.connectedHits ?? 0) },
                    min: Number(r.min ?? 0), max: Number(r.max ?? 0),
                }])),
                per_target: targetRows.length > 0 ? { [ENEMY]: { by_skill: perTargetSkills } } : {},
            };
        }
        const downs = Object.fromEntries(totals.filter((r) => Number(r.downContribution) > 0)
            .map((r) => [unsigned(r.id), Number(r.downContribution)]));
        contribution[id] = { ...(contribution[id] ?? {}), downs_contribution_by_skill: downs };
        const bySkill = (rows: any[] | undefined, field: string) => Object.fromEntries((rows ?? []).map((r: any) =>
            [unsigned(r.id), { total: Number(r[field] ?? 0), hits: Number(r.hits ?? 0), max: Number(r.max ?? 0), min: Number(r.min ?? 0) }]));
        healing[id] = {
            runs_extension: false,
            detail: {
                by_skill: bySkill(p.extHealingStats?.totalHealingDist?.[0], 'totalHealing'),
                barrier_by_skill: bySkill(p.extBarrierStats?.totalBarrierDist?.[0], 'totalBarrier'),
            },
        };
        if (Array.isArray(p.rotation)) {
            rotation[id] = {
                casts: p.rotation.flatMap((r: any) => (Array.isArray(r?.skills) ? r.skills : []).map((sk: any) => ({
                    skill_id: unsigned(Number(r?.id ?? 0)),
                    cast_time_ms: Number(typeof sk === 'number' ? sk : (sk?.castTime ?? 0)),
                    duration_ms: Number(sk?.duration ?? 0), time_gained_ms: Number(sk?.timeGained ?? 0), quickness: 0,
                }))),
            };
        }
    });
    if (!entities.some((e) => Number(e.id) === ENEMY)) entities.push({ id: ENEMY, instid: 9000, role: 'enemy_player' });
    const skills: Record<string, any> = { ...(native.catalogs?.skills ?? {}) };
    for (const [k, v] of Object.entries<any>(details?.skillMap ?? {})) {
        skills[String(unsigned(Number(String(k).replace(/^s/, ''))))] = { ...(v?.name ? { name: v.name } : {}), ...(v?.icon ? { icon: v.icon } : {}) };
    }
    const buffs: Record<string, any> = { ...(native.catalogs?.buffs ?? {}) };
    for (const [k, v] of Object.entries<any>(details?.buffMap ?? {})) {
        buffs[String(k).replace(/^b/, '')] = {
            name: v?.name, kind: 'effect', stacking: v?.stacking ? 'intensity' : 'duration', ...(v?.icon ? { icon: v.icon } : {}),
        };
    }
    return {
        ...details,
        native: {
            ...native,
            entities,
            catalogs: { ...(native.catalogs ?? {}), skills, buffs },
            blocks: {
                ...blocks,
                damage: { ...(blocks.damage ?? {}), by_entity: damage },
                contribution: { ...(blocks.contribution ?? {}), by_entity: contribution },
                healing: { by_entity: healing },
                rotation: { by_entity: rotation },
            },
        },
    };
};
