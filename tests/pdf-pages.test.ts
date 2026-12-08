import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { pdfPagesManifest, type PdfPagesOptions } from '@shared/tools/pdf-pages';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import {
  isEncrypted,
  numberedPdf,
  numbersOf,
  protectPdf,
  qpdf,
  signedPdf,
  turnsOf,
} from './helpers/pdf';

// The real PDF Pages processor driving the real bundled qpdf.

let dir: string;
let ten: string; // ten pages, page n being 200 + n points wide
let count = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-pdf-pages-'));
  ten = join(dir, 'ten.pdf');
  await numberedPdf(ten, 10);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(
  inputPath: string,
  changes: Partial<PdfPagesOptions>,
  signal?: AbortSignal,
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const options = { ...pdfPagesManifest.defaults, ...changes };
  const outputPath = join(dir, 'output', `${count}${pdfPagesManifest.outputExt('.pdf', options)}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'pdf-pages',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options,
  };
  return { outcome: await runTask(task, testContext({ signal })), outputPath };
}

/** The part files of a split, each with its pages. */
async function partsOf(folder: string): Promise<Record<string, number[]>> {
  const parts: Record<string, number[]> = {};
  for (const name of (await readdir(folder)).sort())
    parts[name] = await numbersOf(join(folder, name));
  return parts;
}

describe('keeping pages', () => {
  it('keeps the pages listed, in the order listed, and leaves the original alone', async () => {
    const before = await readFile(ten);
    const { outcome, outputPath } = await run(ten, { action: 'keep', pages: '3, 1-2, last' });
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: (await stat(outputPath)).size,
      detail: 'Kept 4 of 10 pages.',
    });
    expect(await numbersOf(outputPath)).toEqual([3, 1, 2, 10]);
    expect(Buffer.compare(before, await readFile(ten))).toBe(0);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it('reads odd, even and backwards ranges', async () => {
    expect(await numbersOf((await run(ten, { action: 'keep', pages: 'even' })).outputPath)).toEqual(
      [2, 4, 6, 8, 10],
    );
    expect(
      await numbersOf((await run(ten, { action: 'keep', pages: 'last-8' })).outputPath),
    ).toEqual([10, 9, 8]);
  });

  it('says so when some of the pages asked for are not in the file', async () => {
    const { outcome, outputPath } = await run(ten, { action: 'keep', pages: '9-12' });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Kept 2 of 10 pages. There is no page 11.',
      warning: true,
    });
    expect(await numbersOf(outputPath)).toEqual([9, 10]);
  });

  it('writes nothing when none of them are', async () => {
    const { outcome, outputPath } = await run(ten, { action: 'keep', pages: '11-12' });
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'page-selection',
      detail: 'It has only 10 pages.',
    });
    expect(existsSync(outputPath)).toBe(false);
  });
});

describe('removing pages', () => {
  it('keeps every other page, in order', async () => {
    const { outcome, outputPath } = await run(ten, { action: 'remove', pages: 'last, 1' });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Removed 2 of 10 pages.' });
    expect(await numbersOf(outputPath)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('refuses to remove every page', async () => {
    const { outcome, outputPath } = await run(ten, { action: 'remove', pages: 'odd, even' });
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'page-selection',
      detail: 'That would remove every page.',
    });
    expect(existsSync(outputPath)).toBe(false);
  });
});

describe('turning pages', () => {
  it('turns only the pages listed, the way chosen', async () => {
    const right = await run(ten, { action: 'rotate', pages: '4, 2', rotation: 'right' });
    expect(right.outcome).toMatchObject({
      status: 'done',
      detail: 'Turned 2 of 10 pages to the right.',
    });
    expect(await turnsOf(right.outputPath)).toEqual([0, 90, 0, 90, 0, 0, 0, 0, 0, 0]);
    expect(await numbersOf(right.outputPath)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const left = await run(ten, { action: 'rotate', pages: '1', rotation: 'left' });
    expect((await turnsOf(left.outputPath))[0]).toBe(270);
    const flipped = await run(ten, { action: 'rotate', pages: 'all', rotation: 'upside-down' });
    expect(new Set(await turnsOf(flipped.outputPath))).toEqual(new Set([180]));
  });
});

describe('splitting', () => {
  it('makes a folder with a file per page', async () => {
    const { outcome, outputPath } = await run(ten, { action: 'split', splitBy: 'every', every: 1 });
    // First, so that a failure says why rather than that the folder is missing.
    expect(outcome).toMatchObject({ status: 'done' });
    const names = (await readdir(outputPath)).sort();
    expect(names).toEqual(
      ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((n) => `ten-${n}.pdf`),
    );
    let bytes = 0;
    for (const name of names) bytes += (await stat(join(outputPath, name))).size;
    expect(outcome).toEqual({ status: 'done', outputBytes: bytes, detail: 'Split into 10 files.' });
    expect(await numbersOf(join(outputPath, 'ten-07.pdf'))).toEqual([7]);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it('every few pages, naming a last part of one page plainly', async () => {
    const { outcome, outputPath } = await run(ten, { action: 'split', splitBy: 'every', every: 3 });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Split into 4 files.' });
    expect(await partsOf(outputPath)).toEqual({
      'ten-01-03.pdf': [1, 2, 3],
      'ten-04-06.pdf': [4, 5, 6],
      'ten-07-09.pdf': [7, 8, 9],
      'ten-10.pdf': [10],
    });
  });

  it('by the ranges typed, one file each', async () => {
    const { outcome, outputPath } = await run(ten, {
      action: 'split',
      splitBy: 'ranges',
      pages: '1-3, 5, odd, 8-last',
    });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Split into 4 files.' });
    expect(await partsOf(outputPath)).toEqual({
      'ten-01-03.pdf': [1, 2, 3],
      'ten-05.pdf': [5],
      'ten-08-10.pdf': [8, 9, 10],
      'ten-odd.pdf': [1, 3, 5, 7, 9],
    });
  });

  it('leaves alone a file too short to split', async () => {
    const { outcome, outputPath } = await run(ten, {
      action: 'split',
      splitBy: 'every',
      every: 10,
    });
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'page-selection',
      detail: 'It has only 10 pages, so there is nothing to split.',
    });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('keeps file names exactly, even ones that look like qpdf’s own placeholders', async () => {
    const odd = join(dir, ' 100%d done @ #1.pdf');
    await copyFile(ten, odd);
    const { outcome, outputPath } = await run(odd, { action: 'split', splitBy: 'every', every: 5 });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Split into 2 files.' });
    expect(await partsOf(outputPath)).toEqual({
      ' 100%d done @ #1-01-05.pdf': [1, 2, 3, 4, 5],
      ' 100%d done @ #1-06-10.pdf': [6, 7, 8, 9, 10],
    });
  });
});

describe('protected, signed and damaged files', () => {
  let locked: string;
  let restricted: string;

  beforeAll(async () => {
    locked = join(dir, 'locked.pdf');
    restricted = join(dir, 'restricted.pdf');
    await protectPdf(ten, locked, { user: 'open', owner: 'own' });
    await protectPdf(ten, restricted, { user: '', owner: 'own', restrict: true });
  });

  it('leaves out a PDF that needs a password', async () => {
    expect((await run(locked, { action: 'keep', pages: '1' })).outcome).toEqual({
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    });
  });

  it('keeps a restricted PDF restricted in a copy', async () => {
    const { outcome, outputPath } = await run(restricted, { action: 'keep', pages: '1-3' });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Kept 3 of 10 pages.' });
    expect(await isEncrypted(outputPath)).toBe(true);
    expect((await qpdf('--requires-password', outputPath)).code).toBe(3); // opens, but restricted
    expect((await qpdf('--show-npages', outputPath)).stdout.trim()).toBe('3');
  });

  it('does not split a restricted PDF, whose parts would lose the restriction', async () => {
    const { outcome, outputPath } = await run(restricted, { action: 'split' });
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'restricted',
      detail: 'Printing or copying is limited, and the parts would not keep that. Unlock it first.',
    });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('says that a signature does not survive', async () => {
    const signed = join(dir, 'signed.pdf');
    await signedPdf(signed, true);
    expect((await run(signed, { action: 'rotate', pages: '1' })).outcome).toMatchObject({
      status: 'done',
      detail: 'Turned 1 of 1 page to the right. The signature is not valid in this copy.',
      warning: true,
    });
  });

  it('reports a damaged file', async () => {
    const bad = join(dir, 'bad.pdf');
    await writeFile(bad, 'not a pdf at all');
    expect((await run(bad, { action: 'keep', pages: '1' })).outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a PDF.',
    });
  });
});

it('stops when cancelled, leaving nothing behind', async () => {
  const controller = new AbortController();
  controller.abort();
  const { outcome, outputPath } = await run(
    ten,
    { action: 'split', splitBy: 'every', every: 1 },
    controller.signal,
  );
  expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
  expect(existsSync(outputPath)).toBe(false);
  expect(existsSync(`${outputPath}.partial`)).toBe(false);
});
