// @vitest-environment node
import { describe, expect, it, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('axios', () => {
    const post = vi.fn(() => new Promise(() => undefined));
    return { default: { post, isAxiosError: () => false }, post };
});

import axios from 'axios';
import { Uploader } from '../uploader';

describe('Uploader concurrency', () => {
    let dir: string | null = null;
    afterEach(() => {
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
        dir = null;
    });

    it('never has more than 3 dps.report uploads in flight', async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploader-concurrency-'));
        const file = path.join(dir, 'log.zevtc');
        fs.writeFileSync(file, 'x');
        const uploader = new Uploader();
        for (let i = 0; i < 6; i++) void uploader.upload(file);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect((axios.post as any).mock.calls.length).toBe(3);
    });
});
