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
    const [replayLoading, setReplayLoading] = useState(false);
    const requestedForRef = useRef<object | null>(null);
    const lazy = !embedded && Boolean(stats?.replayFightsLazy) && activeCategory === 'replay';

    useEffect(() => {
        if (!lazy || !requester || !stats) return;
        if (requestedForRef.current === stats) return;
        requestedForRef.current = stats;
        let cancelled = false;
        setReplayLoading(true);
        const done = () => { if (!cancelled) setReplayLoading(false); };
        requester().then(done, done);
        return () => { cancelled = true; };
    }, [lazy, requester, stats]);

    return { replayLoading };
};
