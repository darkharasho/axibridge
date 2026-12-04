import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLogDetailsFromMain } from '../app/logDetailsIpc';

const originalGetLogDetails = (window as any).electronAPI?.getLogDetails;
const setReply = (reply: any) => {
    (window as any).electronAPI.getLogDetails = vi.fn().mockResolvedValue(reply);
};

describe('fetchLogDetailsFromMain', () => {
    afterEach(() => { (window as any).electronAPI.getLogDetails = originalGetLogDetails; });

    it('parses the JSON string main sends', async () => {
        const details = { players: [{ name: 'a' }], fightName: 'x' };
        setReply({ success: true, detailsJson: JSON.stringify(details) });
        expect(await fetchLogDetailsFromMain('/logs/a.zevtc')).toEqual({ success: true, details });
        expect((window as any).electronAPI.getLogDetails).toHaveBeenCalledWith({ filePath: '/logs/a.zevtc' });
    });

    it('passes an object reply through unchanged', async () => {
        setReply({ success: true, details: { fightName: 'y' } });
        expect(await fetchLogDetailsFromMain('/f')).toEqual({ success: true, details: { fightName: 'y' } });
    });

    it('passes failures through, keeping terminal', async () => {
        setReply({ success: false, error: 'gone', terminal: true });
        expect(await fetchLogDetailsFromMain('/f')).toEqual({ success: false, error: 'gone', terminal: true });
    });

    it('turns malformed JSON into a failure instead of throwing', async () => {
        setReply({ success: true, detailsJson: '{nope' });
        const result = await fetchLogDetailsFromMain('/f');
        expect(result.success).toBe(false);
    });
});
