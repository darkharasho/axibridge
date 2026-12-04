import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useLazyReplayTrigger } from '../useLazyReplayTrigger';

type Props = { embedded: boolean; stats: any; activeCategory: string; requester: (() => Promise<any[] | null>) | null };
const lazy = () => ({ replayFightsLazy: true });

describe('useLazyReplayTrigger', () => {
    it('requests replay when the Replay category opens on a lazy result', async () => {
        const requester = vi.fn().mockResolvedValue([{ fightId: 'a' }]);
        const stats = lazy();
        const { result, rerender } = renderHook((p: Props) => useLazyReplayTrigger(p), {
            initialProps: { embedded: false, stats, activeCategory: 'overview', requester } as Props,
        });
        expect(requester).not.toHaveBeenCalled();
        expect(result.current.replayLoading).toBe(false);
        await act(async () => { rerender({ embedded: false, stats, activeCategory: 'replay', requester }); });
        expect(requester).toHaveBeenCalledTimes(1);
        expect(result.current.replayLoading).toBe(false);
    });

    it('is loading only while the request is in flight', async () => {
        let resolve!: (v: any[] | null) => void;
        const requester = vi.fn(() => new Promise<any[] | null>((r) => { resolve = r; }));
        const stats = lazy();
        const { result } = renderHook(() => useLazyReplayTrigger({ embedded: false, stats, activeCategory: 'replay', requester }));
        expect(result.current.replayLoading).toBe(true);
        await act(async () => { resolve([]); });
        expect(result.current.replayLoading).toBe(false);
    });

    it('never requests when embedded, non-lazy, or without a requester', () => {
        const requester = vi.fn().mockResolvedValue([]);
        renderHook(() => useLazyReplayTrigger({ embedded: true, stats: lazy(), activeCategory: 'replay', requester }));
        renderHook(() => useLazyReplayTrigger({ embedded: false, stats: {}, activeCategory: 'replay', requester }));
        renderHook(() => useLazyReplayTrigger({ embedded: false, stats: lazy(), activeCategory: 'replay', requester: null }));
        expect(requester).not.toHaveBeenCalled();
    });

    it('does not retry a null for the same result, but retries on the next lazy result', async () => {
        const requester = vi.fn().mockResolvedValue(null);
        const first = lazy();
        const { result, rerender } = renderHook((p: Props) => useLazyReplayTrigger(p), {
            initialProps: { embedded: false, stats: first, activeCategory: 'replay', requester } as Props,
        });
        await act(async () => {});
        expect(requester).toHaveBeenCalledTimes(1);
        expect(result.current.replayLoading).toBe(false);
        await act(async () => { rerender({ embedded: false, stats: first, activeCategory: 'replay', requester }); });
        expect(requester).toHaveBeenCalledTimes(1);
        await act(async () => { rerender({ embedded: false, stats: lazy(), activeCategory: 'replay', requester }); });
        expect(requester).toHaveBeenCalledTimes(2);
    });

    it('is not loading once the stats are replaced by a non-lazy (re-injected) result mid-flight', async () => {
        let resolve!: (v: any[] | null) => void;
        const requester = vi.fn(() => new Promise<any[] | null>((r) => { resolve = r; }));
        const { result, rerender } = renderHook((p: Props) => useLazyReplayTrigger(p), {
            initialProps: { embedded: false, stats: lazy(), activeCategory: 'replay', requester } as Props,
        });
        expect(result.current.replayLoading).toBe(true);
        await act(async () => { rerender({ embedded: false, stats: { replayFights: [] }, activeCategory: 'replay', requester }); });
        expect(result.current.replayLoading).toBe(false);
        await act(async () => { resolve([]); });
        expect(result.current.replayLoading).toBe(false);
    });

    it('survives leaving and returning to Replay mid-flight without re-requesting or sticking', async () => {
        let resolve!: (v: any[] | null) => void;
        const requester = vi.fn(() => new Promise<any[] | null>((r) => { resolve = r; }));
        const stats = lazy();
        const { result, rerender } = renderHook((p: Props) => useLazyReplayTrigger(p), {
            initialProps: { embedded: false, stats, activeCategory: 'replay', requester } as Props,
        });
        expect(result.current.replayLoading).toBe(true);
        await act(async () => { rerender({ embedded: false, stats, activeCategory: 'overview', requester }); });
        expect(result.current.replayLoading).toBe(false);
        await act(async () => { rerender({ embedded: false, stats, activeCategory: 'replay', requester }); });
        expect(result.current.replayLoading).toBe(true);
        expect(requester).toHaveBeenCalledTimes(1);
        await act(async () => { resolve([]); });
        expect(result.current.replayLoading).toBe(false);
        expect(requester).toHaveBeenCalledTimes(1);
    });
});
