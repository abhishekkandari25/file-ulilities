import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AggregateTask, Outcome } from '@shared/engine-protocol';
import { pdfMergeManifest } from '@shared/tools/pdf-merge';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import { numberedPdf, numbersOf, protectPdf } from './helpers/pdf';

// The real Merge PDFs processor driving the real bundled qpdf.

let dir: string;
// Page widths tell the sources apart: a holds pages 1-3, b 11-12 and c 21.
let a: string;
let b: string;
let c: string;
let count = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-pdf-merge-'));
  a = join(dir, 'a.pdf');
  b = join(dir, 'b.pdf');
  c = join(dir, 'c.pdf');
  await numberedPdf(a, 3);
  await numberedPdf(b, 2, 210);
  await numberedPdf(c, 1, 220);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function merge(
  inputPaths: string[],
  signal?: AbortSignal,
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const outputPath = join(dir, 'output', `${count}.pdf`);
  const task: AggregateTask = {
    kind: 'aggregate',
    taskId: `t${count}`,
    toolId: 'pdf-merge',
    inputs: inputPaths.map((inputPath, i) => ({ jobId: `j${i}`, inputPath })),
    outputPath,
    options: pdfMergeManifest.defaults,
  };
  return { outcome: await runTask(task, testContext({ signal })), outputPath };
}

it('puts every page of every file together, in the order of the list', async () => {
  const { outcome, outputPath } = await merge([c, a, b]);
  expect(outcome).toEqual({ status: 'done', outputBytes: (await stat(outputPath)).size });
  expect(await numbersOf(outputPath)).toEqual([21, 1, 2, 3, 11, 12]);
  expect(existsSync(`${outputPath}.partial`)).toBe(false);
});

it('can take the same file twice', async () => {
  const { outputPath } = await merge([a, a]);
  expect(await numbersOf(outputPath)).toEqual([1, 2, 3, 1, 2, 3]);
});

it('takes file names that look like page ranges or options', async () => {
  const odd = join(dir, '1-z');
  const dashed = join(dir, '--pages.pdf');
  await copyFile(b, odd);
  await copyFile(c, dashed);
  const { outputPath } = await merge([odd, dashed, a]);
  expect(await numbersOf(outputPath)).toEqual([11, 12, 21, 1, 2, 3]);
});

it('asks for a second file', async () => {
  const { outcome, outputPath } = await merge([a]);
  expect(outcome).toEqual({
    status: 'failed',
    code: 'error',
    detail: 'Add at least two PDFs to merge.',
  });
  expect(existsSync(outputPath)).toBe(false);
});

describe('a file that cannot go in is named, and nothing is written', () => {
  it('one that needs a password', async () => {
    const locked = join(dir, 'locked.pdf');
    await protectPdf(a, locked, { user: 'open', owner: 'own' });
    const { outcome, outputPath } = await merge([b, locked, c]);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
      jobId: 'j1',
    });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('a restricted one, whose limits the merged file would not keep', async () => {
    const restricted = join(dir, 'restricted.pdf');
    await protectPdf(a, restricted, { user: '', owner: 'own', restrict: true });
    const { outcome, outputPath } = await merge([b, c, restricted]);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'restricted',
      detail:
        'Printing or copying is limited, and the merged file would not keep that. Unlock it first.',
      jobId: 'j2',
    });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('a damaged one', async () => {
    const bad = join(dir, 'bad.pdf');
    await writeFile(bad, 'not a pdf at all');
    const { outcome, outputPath } = await merge([bad, a]);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a PDF.',
      jobId: 'j0',
    });
    expect(existsSync(outputPath)).toBe(false);
  });
});

it('stops when cancelled, leaving nothing behind', async () => {
  const controller = new AbortController();
  controller.abort();
  const { outcome, outputPath } = await merge([a, b], controller.signal);
  expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
  expect(existsSync(outputPath)).toBe(false);
  expect(existsSync(`${outputPath}.partial`)).toBe(false);
});
