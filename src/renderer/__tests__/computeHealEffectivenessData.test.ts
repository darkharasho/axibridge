import { describe, expect, it } from 'vitest';
import { computeHealEffectivenessData } from '../stats/computeHealEffectivenessData';

describe('computeHealEffectivenessData', () => {
    it('builds per-fight totals and selected fight skill tables', () => {
        const fights = computeHealEffectivenessData([
            {
                filePath: 'fight-1',
                uploadTime: '2026-02-01T10:00:00Z',
                details: {
                    fightName: 'Detailed WvW - Eternal Battlegrounds',
                    native: {
                        entities: [
                            { id: 1, role: 'squad', account: 'alpha.1234' },
                            { id: 2, role: 'squad', account: 'beta.1234' },
                            { id: 3, role: 'friendly_player', account: 'offsquad.1234' },
                        ],
                        catalogs: {
                            skills: {
                                1001: { name: 'Big Heal', icon: 'heal.png' },
                                2001: { name: 'Enemy Spike', icon: 'spike.png' },
                            },
                        },
                        blocks: {
                            damage: {
                                by_entity: {
                                    1: { taken: 300, by_skill_taken: { 2001: { total: 300, hits: 3, outcomes: { attempt_hits: 3 } } } },
                                    2: { taken: 100, by_skill_taken: { 2001: { total: 100, hits: 1, outcomes: { attempt_hits: 1 } } } },
                                    3: { taken: 9999, by_skill_taken: { 2001: { total: 9999, hits: 99, outcomes: { attempt_hits: 99 } } } },
                                },
                            },
                            healing: {
                                by_entity: {
                                    1: {
                                        detail: {
                                            by_ally: { 1: { healing: 200, barrier: 50, downed_healing: 0 } },
                                            by_skill: { 1001: { total: 200, hits: 2 } },
                                            barrier_by_skill: {},
                                        },
                                    },
                                    2: {
                                        detail: {
                                            by_ally: { 1: { healing: 100, barrier: 25, downed_healing: 0 } },
                                            by_skill: { 1001: { total: 100, hits: 1 } },
                                            barrier_by_skill: {},
                                        },
                                    },
                                    3: {
                                        detail: {
                                            by_ally: { 1: { healing: 9999, barrier: 0, downed_healing: 0 } },
                                            by_skill: { 1001: { total: 9999, hits: 99 } },
                                            barrier_by_skill: {},
                                        },
                                    },
                                },
                            },
                        },
                    },
                }
            }
        ]);

        expect(fights).toHaveLength(1);
        expect(fights[0]?.incomingDamage).toBe(400);
        expect(fights[0]?.healing).toBe(300);
        expect(fights[0]?.barrier).toBe(75);
        expect(fights[0]?.healingSkills).toHaveLength(1);
        expect(fights[0]?.healingSkills[0]).toMatchObject({
            skillName: 'Big Heal',
            amount: 300,
            hits: 3
        });
        expect(fights[0]?.incomingDamageSkills).toHaveLength(1);
        expect(fights[0]?.incomingDamageSkills[0]).toMatchObject({
            skillName: 'Enemy Spike',
            amount: 400,
            hits: 4
        });
    });
});
