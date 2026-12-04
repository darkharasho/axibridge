import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useStatsUploads } from '../useStatsUploads';
import { useStatsStore } from '../../statsStore';

const setup = (onWebUpload: any) => renderHook(() => useStatsUploads({
    logs: [],
    stats: { replayFightsLazy: true, total: 1 },
    skillUsageData: {},
    activeStatsViewSettings: {},
    embedded: false,
    onWebUpload,
}));

describe('useStatsUploads lazy replay', () => {
    beforeEach(() => {
        useStatsStore.setState(useStatsStore.getInitialState());
    });
    const originalApi = (window as any).electronAPI;
    afterEach(() => { vi.restoreAllMocks(); (window as any).electronAPI = originalApi; });

    it('web upload awaits lazy replay and publishes it', async () => {
        const requester = vi.fn().mockResolvedValue([{ fightId: 'a' }]);
        useStatsStore.getState().setReplayRequester(requester);
        const onWebUpload = vi.fn();
        const { result } = setup(onWebUpload);
        await act(async () => { await result.current.handleWebUpload(); });
        expect(requester).toHaveBeenCalledTimes(1);
        expect(onWebUpload.mock.calls[0][0].stats.replayFights).toEqual([{ fightId: 'a' }]);
        expect('replayFightsLazy' in onWebUpload.mock.calls[0][0].stats).toBe(false);
    });

    it('web upload is abandoned when lazy replay cannot be built', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        useStatsStore.getState().setReplayRequester(vi.fn().mockResolvedValue(null));
        const onWebUpload = vi.fn();
        const { result } = setup(onWebUpload);
        await act(async () => { await result.current.handleWebUpload(); });
        expect(onWebUpload).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalled();
    });

    it('web upload is abandoned when there is no requester', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const onWebUpload = vi.fn();
        const { result } = setup(onWebUpload);
        await act(async () => { await result.current.handleWebUpload(); });
        expect(onWebUpload).not.toHaveBeenCalled();
    });

    it('dev mock upload publishes lazy replay and never the marker', async () => {
        const mockWebReport = vi.fn().mockResolvedValue({ success: true, url: 'x' });
        (window as any).electronAPI = { mockWebReport };
        useStatsStore.getState().setReplayRequester(vi.fn().mockResolvedValue([{ fightId: 'b' }]));
        const { result } = setup(vi.fn());
        await act(async () => { await result.current.handleDevMockUpload(); });
        const sent = mockWebReport.mock.calls[0][0].stats;
        expect(sent.replayFights).toEqual([{ fightId: 'b' }]);
        expect('replayFightsLazy' in sent).toBe(false);
    });

    it('dev mock upload is abandoned when lazy replay is unavailable', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const mockWebReport = vi.fn();
        (window as any).electronAPI = { mockWebReport };
        useStatsStore.getState().setReplayRequester(vi.fn().mockResolvedValue(null));
        const { result } = setup(vi.fn());
        await act(async () => { await result.current.handleDevMockUpload(); });
        expect(mockWebReport).not.toHaveBeenCalled();
    });
});
