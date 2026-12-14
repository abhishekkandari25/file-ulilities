import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { EOL, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { extractTextManifest, PAGE_BREAK, tidyPageText } from '@shared/tools/extract-text';
import { summary } from '../src/engine/processors/extract-text';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import {
  ENG_DATA,
  fixturePdf,
  multiPageTiff,
  PAGE_PT,
  scannedImage,
  scannedPixels,
  WORDS,
} from './helpers/ocr';
import { protectPdf } from './helpers/pdf';

// The real processor: text a PDF has is taken with PDFium, a page that is a
// picture is read by Tesseract with the English data that ships with the app.

const ENGLISH = { tessdata: { eng: ENG_DATA } };
const FIRST = 'The first page says this.';
const SECOND = 'And the second page says that.';

let dir: string;
let serial = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'extract-text-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(
  inputPath: string,
  {
    data = ENGLISH,
    languages = ['eng'],
  }: { data?: typeof ENGLISH | null; languages?: string[] } = {},
): Promise<{ outcome: Outcome; outputPath: string }> {
  serial += 1;
  const outputPath = join(dir, `out-${serial}.txt`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${serial}`,
    toolId: 'extract-text',
    jobId: `j${serial}`,
    inputPath,
    outputPath,
    options: { languages },
  };
  const ctx = testContext(data ? { data } : {});
  return { outcome: await runTask(task, ctx), outputPath };
}

/** The words of a text, in order, whatever the line ends and spacing. */
const wordsOf = (text: string): string[] => text.split(/\s+/u).filter(Boolean);

describe('a page of text as it is saved', () => {
  it('has one kind of line end, no spaces at the ends of lines, no empty lines around it', () => {
    expect(tidyPageText('\r\n\n  one  \r\ntwo\t\rthree\u00a0\n\n')).toBe('  one\ntwo\nthree');
    expect(tidyPageText('a\u2028b\u2029c\fd')).toBe('a\nb\nc\nd');
    expect(tidyPageText('  \n \t\n')).toBe('');
    // Empty lines inside the text are the text's own.
    expect(tidyPageText('one\n\ntwo')).toBe('one\n\ntwo');
  });
});

describe('what a row says afterwards', () => {
  it('names the pages that were read and the pages with nothing on them', () => {
    expect(summary(1, 1, 0)).toBe('Text of the page.');
    expect(summary(1, 1, 1)).toBe('Text of the page; it was a scan, read as well as it could be.');
    expect(summary(12, 12, 0)).toBe('Text of all 12 pages.');
    expect(summary(12, 12, 1)).toBe(
      'Text of all 12 pages; 1 was a scan, read as well as it could be.',
    );
    expect(summary(12, 10, 3)).toBe(
      'Text of 10 of 12 pages; 3 were scans, read as well as they could be; 2 had no text.',
    );
    expect(summary(2000, 1999, 0)).toBe('Text of 1,999 of 2,000 pages; 1 had no text.');
  });
});

describe('PDFs', () => {
  it('saves the text a PDF has, page after page, without the reader', async () => {
    const input = join(dir, 'text.pdf');
    await fixturePdf(input, [
      { kind: 'text', text: FIRST },
      { kind: 'text', text: SECOND },
    ]);
    // No language data at all: nothing here needs reading.
    const { outcome, outputPath } = await run(input, { data: null });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Text of all 2 pages.' });

    const bytes = await readFile(outputPath);
    expect(outcome).toMatchObject({ outputBytes: bytes.length });
    // UTF-8 with no byte order mark, and this computer's line ends.
    expect(bytes.subarray(0, 3)).not.toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(bytes.toString('utf8')).toBe(`${FIRST}${PAGE_BREAK}${SECOND}\n`.replace(/\n/g, EOL));
  });

  it('reads the pages that are pictures and keeps the text of the others', async () => {
    const input = join(dir, 'mixed.pdf');
    await fixturePdf(input, [
      { kind: 'text', text: FIRST },
      { kind: 'scan' },
      { kind: 'scan', placement: 'rotate-90', words: ['KEYBOARD', 'ELEPHANT'] },
    ]);
    const { outcome, outputPath } = await run(input);
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Text of all 3 pages; 2 were scans, read as well as they could be.',
    });
    const text = (await readFile(outputPath, 'utf8')).replaceAll(EOL, '\n');
    // The page of text first, as it was; then each scan's words, in page order.
    expect(text.startsWith(`${FIRST}${PAGE_BREAK}`)).toBe(true);
    expect(wordsOf(text.slice(FIRST.length))).toEqual([...WORDS, 'KEYBOARD', 'ELEPHANT']);
    expect(text).not.toMatch(/\n{3,}|[ \t]\n/);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('leaves out a page with nothing on it, and says so', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 200]);
    doc.addPage([300, 200]).drawText(SECOND, { x: 20, y: 100, size: 14 });
    const input = join(dir, 'gap.pdf');
    await writeFile(input, await doc.save());
    const { outcome, outputPath } = await run(input);
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Text of 1 of 2 pages; 1 had no text.',
    });
    expect(await readFile(outputPath, 'utf8')).toBe(`${SECOND}${EOL}`);
  });

  it('makes no file for a PDF with no text anywhere', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 200]);
    doc.addPage([300, 200]);
    const input = join(dir, 'blank.pdf');
    await writeFile(input, await doc.save());
    expect((await run(input)).outcome).toMatchObject({
      status: 'skipped',
      code: 'no-text',
      detail: 'No text was found on any page.',
    });
  });

  it('says which language is missing when a scan cannot be read', async () => {
    const input = join(dir, 'scan.pdf');
    await fixturePdf(input, [{ kind: 'scan' }]);
    const { outcome } = await run(input, { languages: ['deu'] });
    expect(outcome).toMatchObject({ status: 'failed', code: 'addon-missing' });
    expect((outcome as { detail: string }).detail).toContain('German');
  });

  it('leaves a PDF that limits copying, or has a password, to Unlock', async () => {
    const plain = join(dir, 'plain.pdf');
    await fixturePdf(plain, [{ kind: 'text', text: FIRST }]);
    const restricted = join(dir, 'restricted.pdf');
    await protectPdf(plain, restricted, { user: '', owner: 'owner', restrict: true });
    expect((await run(restricted)).outcome).toMatchObject({
      status: 'skipped',
      code: 'restricted',
    });

    const locked = join(dir, 'locked.pdf');
    await protectPdf(plain, locked, { user: 'open', owner: 'owner' });
    expect((await run(locked)).outcome).toMatchObject({
      status: 'skipped',
      code: 'password-protected',
    });
  });

  it('says so when the file is not a PDF', async () => {
    const fake = join(dir, 'fake.pdf');
    await writeFile(fake, 'not a pdf at all');
    expect((await run(fake)).outcome).toMatchObject({ status: 'failed', code: 'read-error' });
  });
});

describe('scans and photos', () => {
  it('reads the text in an image', async () => {
    const input = join(dir, 'scan.png');
    await writeFile(input, (await scannedImage(PAGE_PT.width, PAGE_PT.height)).png);
    const { outcome, outputPath } = await run(input);
    expect(outcome).toMatchObject({ status: 'done', detail: 'Read the text in the image.' });
    const text = await readFile(outputPath, 'utf8');
    expect(wordsOf(text)).toEqual([...WORDS]);
    expect(text.endsWith(EOL)).toBe(true);
  });

  it('reads every page of a scan that has several', async () => {
    const input = join(dir, 'pages.tif');
    await writeFile(
      input,
      multiPageTiff([
        await scannedPixels(PAGE_PT.width, PAGE_PT.height, ['WAREHOUSE']),
        await scannedPixels(PAGE_PT.width, PAGE_PT.height, ['TELESCOPE']),
      ]),
    );
    const { outcome, outputPath } = await run(input);
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Text of all 2 pages; 2 were scans, read as well as they could be.',
    });
    expect((await readFile(outputPath, 'utf8')).replaceAll(EOL, '\n')).toBe(
      `WAREHOUSE${PAGE_BREAK}TELESCOPE\n`,
    );
  });

  it('makes no file for a picture with no text in it', async () => {
    const input = join(dir, 'empty.png');
    await writeFile(input, (await scannedImage(PAGE_PT.width, PAGE_PT.height, [])).png);
    expect((await run(input)).outcome).toMatchObject({
      status: 'skipped',
      code: 'no-text',
      detail: 'No text was found.',
    });
  });

  it('says so when the file is not an image', async () => {
    const fake = join(dir, 'fake.png');
    await writeFile(fake, 'not an image at all');
    expect((await run(fake)).outcome).toMatchObject({ status: 'failed', code: 'unsupported' });
  });
});

describe('the tool', () => {
  it('writes a text file whatever it was given', () => {
    for (const ext of extractTextManifest.accepts) {
      expect(extractTextManifest.outputExt(ext, extractTextManifest.defaults)).toBe('.txt');
    }
    expect(extractTextManifest.accepts).toContain('.pdf');
    expect(extractTextManifest.accepts).toContain('.jpg');
  });
});
