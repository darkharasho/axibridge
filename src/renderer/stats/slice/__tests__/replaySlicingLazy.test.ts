import { describe, it, expect } from 'vitest';
import { isReplayUnsliceable } from '../replaySlicing';

describe('isReplayUnsliceable with lazy replay', () => {
    it('a lazy desktop result is not unsliceable', () => {
        expect(isReplayUnsliceable({ replayFights: undefined, excludedFightCount: 2, replayLazy: true })).toBe(false);
    });
    it('without the lazy flag the existing rule applies', () => {
        expect(isReplayUnsliceable({ replayFights: undefined, excludedFightCount: 2 })).toBe(true);
    });
});
