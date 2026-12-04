export interface ConcurrencyLimiter {
    run<T>(fn: () => Promise<T>): Promise<T>;
    active(): number;
    pending(): number;
}

/** Runs at most `limit` async tasks at once; the rest wait in FIFO order. */
export function createConcurrencyLimiter(limit: number): ConcurrencyLimiter {
    const max = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 1;
    let running = 0;
    const waiting: (() => void)[] = [];

    const next = () => {
        while (running < max && waiting.length > 0) {
            running++;
            waiting.shift()!();
        }
    };

    return {
        run<T>(fn: () => Promise<T>): Promise<T> {
            return new Promise<T>((resolve, reject) => {
                waiting.push(() => {
                    let p: Promise<T>;
                    try {
                        p = Promise.resolve(fn());
                    } catch (err) {
                        p = Promise.reject(err);
                    }
                    p.then(resolve, reject).finally(() => {
                        running--;
                        next();
                    });
                });
                next();
            });
        },
        active: () => running,
        pending: () => waiting.length,
    };
}
