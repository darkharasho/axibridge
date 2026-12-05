#!/usr/bin/env node
/**
 * Entry point for `npm run oracle:corpus`.
 *
 * Bundles scripts/corpus-oracle/main.ts with esbuild and runs it in a child
 * node with a capped heap. `@axiapps/bridge-metrics` is aliased to its
 * SOURCE (packages/bridge-metrics/src), never its built `dist/`: a stale dist
 * would make the oracle disagree with the code under test for reasons
 * nobody can see. Every other bare import stays external and loads from
 * node_modules, including the native axilog binding.
 *
 * All arguments are passed through to main.ts; see its header for them.
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const bmSrc = path.join(root, 'packages/bridge-metrics/src');
const outDir = path.join(root, 'node_modules/.cache/axibridge-corpus-oracle');
const outFile = path.join(outDir, 'main.cjs');

const resolveTs = (base) => {
    for (const c of [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) if (fs.existsSync(c)) return c;
    return null;
};

const aliasPlugin = {
    name: 'bridge-metrics-source',
    setup(b) {
        b.onResolve({ filter: /^@axiapps\/bridge-metrics(\/.*)?$/ }, (args) => {
            const sub = args.path.slice('@axiapps/bridge-metrics'.length).replace(/^\//, '') || 'index';
            const resolved = resolveTs(path.join(bmSrc, sub));
            if (!resolved) return { errors: [{ text: `no bridge-metrics source for ${args.path}` }] };
            return { path: resolved };
        });
        // Any other bare specifier: load it from node_modules at runtime.
        b.onResolve({ filter: /^[^./]/ }, (args) => (path.isAbsolute(args.path) ? undefined : { path: args.path, external: true }));
    },
};

fs.mkdirSync(outDir, { recursive: true });
await build({
    entryPoints: [path.join(here, 'main.ts')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: false,
    logLevel: 'warning',
    plugins: [aliasPlugin],
});

const heapMb = process.env.AXIBRIDGE_ORACLE_HEAP_MB || '3072';
const result = spawnSync(
    process.execPath,
    [`--max-old-space-size=${heapMb}`, '--expose-gc', outFile, ...process.argv.slice(2)],
    { stdio: 'inherit', cwd: root },
);
process.exit(result.status ?? 1);
