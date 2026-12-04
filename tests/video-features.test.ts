import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AbortError } from '../src/engine/lib/errors';
import type { ExecResult } from '../src/engine/lib/exec';
import { ffmpegFeatures } from '../src/engine/processors/video/features';

// How the engine asks a copy of ffmpeg what it can do: once per copy, and
// never remembering a question that failed. No ffmpeg needed.

const ENCODERS = ' V....D libx264   libx264 H.264\n A....D aac   AAC\n';
const FILTERS = ' .S zscale   V->V   Resize.\n';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-features-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A stand-in ffmpeg on disk (only its size and date matter) and a context that answers for it. */
async function rig(name: string, answer: (args: readonly string[]) => ExecResult | Error) {
  const ffmpeg = join(dir, name);
  await writeFile(ffmpeg, 'stand-in');
  const asked: string[][] = [];
  const controller = new AbortController();
  const ctx = {
    signal: controller.signal,
    exec: async (file: string, args: readonly string[]): Promise<ExecResult> => {
      expect(file).toBe(ffmpeg);
      asked.push([...args]);
      const result = answer(args);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { ffmpeg, ctx, asked, controller };
}

const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: '' });
const lists = (args: readonly string[]): ExecResult =>
  ok(args.includes('-encoders') ? ENCODERS : FILTERS);

describe('asking ffmpeg what it can do', () => {
  it('asks for both lists once per copy, and asks again when the copy changes', async () => {
    const r = await rig('a', lists);
    expect(await ffmpegFeatures(r.ffmpeg, r.ctx)).toEqual(['libx264', 'aac', 'zscale']);
    expect(await ffmpegFeatures(r.ffmpeg, r.ctx)).toEqual(['libx264', 'aac', 'zscale']);
    expect(r.asked).toEqual([
      ['-hide_banner', '-encoders'],
      ['-hide_banner', '-filters'],
    ]);

    // Upgraded in place: same path, another file.
    await writeFile(r.ffmpeg, 'a newer stand-in');
    await utimes(r.ffmpeg, new Date(), new Date(Date.now() + 5_000));
    await ffmpegFeatures(r.ffmpeg, r.ctx);
    expect(r.asked).toHaveLength(4);
  });

  it('does not know, and does not remember, when a question fails', async () => {
    let fail = true;
    const r = await rig('b', (args) =>
      fail ? { code: 1, stdout: '', stderr: 'Unrecognized option' } : lists(args),
    );
    expect(await ffmpegFeatures(r.ffmpeg, r.ctx)).toBeNull();
    fail = false;
    expect(await ffmpegFeatures(r.ffmpeg, r.ctx)).toEqual(['libx264', 'aac', 'zscale']);
  });

  it('does not know when it cannot be run, or is not there', async () => {
    const r = await rig('c', () => new Error('spawn EACCES'));
    expect(await ffmpegFeatures(r.ffmpeg, r.ctx)).toBeNull();
    expect(await ffmpegFeatures(join(dir, 'nowhere'), r.ctx)).toBeNull();
  });

  it('stops when the task is cancelled', async () => {
    const r = await rig('d', () => {
      r.controller.abort();
      return new AbortError();
    });
    await expect(ffmpegFeatures(r.ffmpeg, r.ctx)).rejects.toBeInstanceOf(AbortError);
  });
});
