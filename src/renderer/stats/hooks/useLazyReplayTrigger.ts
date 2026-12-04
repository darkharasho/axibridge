import { useEffect, useRef, useState } from 'react';

interface Options {
    embedded: boolean;
    stats: any;
    activeCategory: string;
    requester: (() => Promise<any[] | null>) | null;
}

/**
 * Asks for the combat replay once per lazy result, when the Replay category is
 * open. Keyed on the `stats` object identity: a null answer ("not ready /
 * failed") is not retried for the same result, but the next lazy result
 * triggers a fresh request. The hook that owns the worker re-injects the
 * fights itself, so the resolved value is not used here.
 */
export const useLazyReplayTrigger = ({ embedded, stats, activeCategory, requester }: Options): { replayLoading: boolean } => {
    // The stats object whose request is currently in flight. Loading is derived
    // from it, so it can never stick: it is only true while the request belongs
    // to the stats object on screen and that object is still lazy.
    const [inFlight, setInFlight] = useState<object | null>(null);
    const requestedForRef = useRef<object | null>(null);
    const lazy = !embedded && Boolean(stats?.replayFightsLazy) && activeCategory === 'replay';

    useEffect(() => {
        if (!lazy || !requester || !stats) return;
        if (requestedForRef.current === stats) return;
        requestedForRef.current = stats;
        setInFlight(stats);
        const done = () => setInFlight((cur) => (cur === stats ? null : cur));
        requester().then(done, done);
    }, [lazy, requester, stats]);

    return { replayLoading: lazy && inFlight !== null && inFlight === stats };
};
