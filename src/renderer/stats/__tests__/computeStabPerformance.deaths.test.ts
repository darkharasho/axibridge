import { describe, expect, it } from 'vitest';
import { createStabPerformanceAccumulator, ingestLogStabPerformance } from '../computeStabPerformance';

// Skill -28 is EI's `SkillIDs.RangerPetSpawned`, a pseudo-skill, not a death.
// Deaths come from native `blocks.replay.by_entity[id].dead` (fight-relative ms).
const RANGER_PET_SPAWNED = -28;

const log = (dead: Array<[number, number]> | undefined) => ({
    filePath: '/logs/fight.zevtc',
    details: {
        durationMS: 20_000,
        players: [{
            account: 'Ranger.1234',
            group: 1,
            rotation: [{ id: RANGER_PET_SPAWNED, skills: [{ castTime: 1_000 }, { castTime: 6_000 }] }],
        }],
        native: {
            encounter: { duration_ms: 20_000 },
            entities: [{ id: 3, role: 'squad', account: 'Ranger.1234', subgroup: 1 }],
            blocks: { replay: { by_entity: dead ? { 3: { dead } } : {} } },
        },
    },
});

const deathsOf = (input: ReturnType<typeof log>) => {
    const acc = createStabPerformanceAccumulator();
    ingestLogStabPerformance(input, acc);
    return acc.fights[0].players['Ranger.1234'].deaths;
};

describe('stab performance deaths', () => {
    it('counts deaths from the native dead intervals', () => {
        expect(deathsOf(log([[12_000, 20_000]]))).toEqual([0, 0, 1, 0]);
    });

    it('does not count ranger pet spawns as deaths', () => {
        expect(deathsOf(log(undefined))).toEqual([0, 0, 0, 0]);
    });

    it('puts a death at the very end in the last bucket and ignores negative times', () => {
        expect(deathsOf(log([[20_000, 20_000], [-500, 0]]))).toEqual([0, 0, 0, 1]);
    });
});
