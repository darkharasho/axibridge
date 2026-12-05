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
