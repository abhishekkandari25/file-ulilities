import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { degrees, PDFDocument } from '@cantoo/pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import {
  fillTokens,
  formatDate,
  lastNumber,
  numberTextProblem,
  PDF_NUMBER_DEFAULTS,
  pdfNumberManifest,
  tokensOf,
  type PdfNumberOptions,
} from '@shared/tools/pdf-number';
import { openPdf } from '../src/engine/lib/pdfium';
import { layoutLine, letterOutlines } from '../src/engine/processors/pdf-number/glyphs';
import { placeLine } from '../src/engine/processors/pdf-number/stamp';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import { isEncrypted, pageCount, protectPdf, signedPdf } from './helpers/pdf';

// The real processor: qpdf lays a stamp of letter outlines over each page.
// The fixtures are blank pages, so whatever ink a drawn page shows is the
// header or footer, and where it is can be measured.

let dir: string;
let serial = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pdf-number-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const options = (patch: Partial<PdfNumberOptions> = {}): PdfNumberOptions => ({
  ...PDF_NUMBER_DEFAULTS,
  ...patch,
});

/** A PDF of blank pages, each `width` × `height` points. */
async function blankPdf(
  name: string,
  pages: number,
  size: readonly [number, number] = [400, 600],
  turn = 0,
): Promise<string> {
  const doc = await PDFDocument.create();
  for (let page = 0; page < pages; page += 1) doc.addPage([...size]).setRotation(degrees(turn));
  const path = join(dir, name);
  await writeFile(path, await doc.save());
  return path;
}

async function run(
  inputPath: string,
  patch: Partial<PdfNumberOptions> = {},
): Promise<{ outcome: Outcome; outputPath: string }> {
  serial += 1;
  const outputPath = join(dir, `out-${serial}.pdf`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${serial}`,
    toolId: 'pdf-number',
    jobId: `j${serial}`,
    inputPath,
    outputPath,
    options: options(patch),
  };
  return { outcome: await runTask(task, testContext()), outputPath };
}

interface Ink {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The box around everything drawn on each page, in points from its top left; null for a blank page. */
async function inkOf(path: string): Promise<Array<Ink | null>> {
  const opened = await openPdf(path, { maxBytes: 1e9 });
  if (opened.kind !== 'ok') throw new Error(`${path} did not open: ${opened.kind}`);
  const SCALE = 2;
  try {
    const boxes: Array<Ink | null> = [];
    for (let index = 0; index < opened.doc.pageCount; index += 1) {
      const size = opened.doc.pageSize(index)!;
      const width = Math.round(size.width * SCALE);
      const height = Math.round(size.height * SCALE);
      const raster = opened.doc.renderPage(index, { width, height })!;
      let box: Ink | null = null;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (raster.data[(y * width + x) * 3]! > 128) continue;
          box = box
            ? {
                left: Math.min(box.left, x),
                right: Math.max(box.right, x),
                top: Math.min(box.top, y),
                bottom: Math.max(box.bottom, y),
              }
            : { left: x, right: x, top: y, bottom: y };
        }
      }
      boxes.push(
        box && {
          left: box.left / SCALE,
          right: box.right / SCALE,
          top: box.top / SCALE,
          bottom: box.bottom / SCALE,
        },
      );
    }
    return boxes;
  } finally {
    opened.doc.close();
  }
}

describe('what a line says', () => {
  const values = { page: 3, total: 12, date: '14 December 2026', file: 'Report' };

  it('fills in the words in braces, whatever their case, and leaves others as typed', () => {
    expect(fillTokens('Page {page} of {total}', values)).toBe('Page 3 of 12');
    expect(fillTokens('{FILE} · {Date}', values)).toBe('Report · 14 December 2026');
    expect(fillTokens('{ page }/{total}', values)).toBe('3/12');
    expect(fillTokens('{pages} and {}', values)).toBe('{pages} and {}');
  });

  it('writes the page number with zeros in front, as Bates numbers are, and nothing else', () => {
    expect(fillTokens('ABC{page}', values, 6)).toBe('ABC000003');
    expect(fillTokens('{page} of {total}', values, 4)).toBe('0003 of 12');
    expect(fillTokens('{page}', { ...values, page: 1234567 }, 6)).toBe('1234567');
  });

  it('lists the words in braces a line uses', () => {
    expect(tokensOf('Page {page} of {TOTAL} {page} {nope}')).toEqual(['page', 'total', 'nope']);
    expect(tokensOf('plain')).toEqual([]);
  });

  it("writes a date three ways, by the computer's own calendar", () => {
    const date = new Date(2026, 11, 4);
    expect(formatDate(date, 'dmy')).toBe('4 December 2026');
    expect(formatDate(date, 'mdy')).toBe('December 4, 2026');
    expect(formatDate(date, 'iso')).toBe('2026-12-04');
  });

  it("counts the last page from the first one's number", () => {
    expect(lastNumber(1, 12)).toBe(12);
    expect(lastNumber(5, 12)).toBe(16);
    expect(lastNumber(0, 1)).toBe(0);
  });
});

describe('what cannot be drawn', () => {
  it('needs a header or a footer', () => {
    expect(numberTextProblem(options({ header: '  ', footer: '' }))).toMatch(
      /header or the footer/,
    );
    expect(numberTextProblem(options({ header: 'Draft', footer: '' }))).toBeNull();
    expect(pdfNumberManifest.validate?.(PDF_NUMBER_DEFAULTS)).toBeNull();
  });

  it('points out a word in braces it does not know, and says which it does', () => {
    const problem = numberTextProblem(options({ footer: 'Page {pages}' }));
    expect(problem).toContain('{pages}');
    expect(problem).toContain('{page}, {total}, {date} or {file}');
  });

  it('points out letters the font does not have, and a line that is too long', () => {
    expect(numberTextProblem(options({ header: '第{page}页' }))).toMatch(
      /header cannot show 第 页/,
    );
    expect(numberTextProblem(options({ footer: 'x'.repeat(101) }))).toMatch(/footer is too long/);
    expect(numberTextProblem(options({ footer: 'Страница {page} из {total}' }))).toBeNull();
  });
});

describe('where a line goes', () => {
  const page = { width: 400, height: 600 };

  it('sets a line left, in the middle or right, the same distance from either side', () => {
    const left = placeLine(page, 'Page 1', 'bottom', 'left', 'medium')!;
    const middle = placeLine(page, 'Page 1', 'bottom', 'center', 'medium')!;
    const right = placeLine(page, 'Page 1', 'bottom', 'right', 'medium')!;
    const width = left.line.width * left.em;
    expect(left.x).toBeCloseTo(24, 5);
    expect(right.x + width).toBeCloseTo(400 - 24, 5);
    expect(middle.x + width / 2).toBeCloseTo(200, 5);
  });

  it('stands a header below the top edge and a footer on a line above the bottom one', () => {
    const header = placeLine(page, 'Page 1', 'top', 'center', 'medium')!;
    const footer = placeLine(page, 'Page 1', 'bottom', 'center', 'medium')!;
    expect(header.baseline).toBeGreaterThan(16);
    expect(header.baseline).toBeLessThan(30);
    expect(footer.baseline).toBeCloseTo(600 - 16, 5);
  });

  it('grows with the size chosen and with the page', () => {
    const em = (size: 'small' | 'medium' | 'large', width = 400): number =>
      placeLine({ width, height: width * 1.5 }, '1', 'bottom', 'center', size)!.em;
    expect(em('small')).toBeLessThan(em('medium'));
    expect(em('medium')).toBeLessThan(em('large'));
    expect(em('medium', 800)).toBeCloseTo(em('medium') * 2, 5);
  });

  it('sets a line too long for the page smaller instead of cutting it', () => {
    const long = placeLine(page, 'W'.repeat(100), 'bottom', 'center', 'large')!;
    expect(long.line.width * long.em).toBeCloseTo(400 - 48, 3);
    expect(long.x).toBeCloseTo(24, 3);
  });

  it('has nothing to place for a line that draws nothing', () => {
    expect(placeLine(page, '   ', 'top', 'center', 'medium')).toBeNull();
  });

  it('keeps each different letter once', () => {
    expect(layoutLine('11 1').letters).toHaveLength(3);
    expect(letterOutlines('Page 11 of 111').size).toBe(new Set('Page1of').size);
  });
});

describe('numbering a PDF', () => {
  it('draws the footer in the middle of the bottom of every page', async () => {
    const input = await blankPdf('three.pdf', 3);
    const { outcome, outputPath } = await run(input);
    expect(outcome).toMatchObject({ status: 'done', detail: 'Numbered 3 pages, 1 to 3.' });
    expect(await pageCount(outputPath)).toBe(3);
    const ink = await inkOf(outputPath);
    expect(ink).toHaveLength(3);
    for (const box of ink) {
      expect(box).not.toBeNull();
      expect((box!.left + box!.right) / 2).toBeCloseTo(200, -1);
      expect(box!.top).toBeGreaterThan(560);
      expect(box!.bottom).toBeLessThan(596);
    }
    // The original is left as it was.
    expect((await inkOf(input)).every((box) => box === null)).toBe(true);
  });

  it('draws a header where it is asked for, and both lines at once', async () => {
    const input = await blankPdf('both.pdf', 1);
    const top = await run(input, { header: 'Draft', headerAlign: 'right', footer: '' });
    const [onlyHeader] = await inkOf(top.outputPath);
    expect(onlyHeader!.bottom).toBeLessThan(40);
    expect(onlyHeader!.right).toBeGreaterThan(360);
    expect(onlyHeader!.left).toBeGreaterThan(300);
    expect(top.outcome).toMatchObject({ status: 'done', detail: 'Added to 1 page.' });

    const both = await run(input, { header: 'Draft', footerAlign: 'left' });
    const [box] = await inkOf(both.outputPath);
    expect(box!.top).toBeLessThan(40);
    expect(box!.bottom).toBeGreaterThan(560);
    expect(box!.left).toBeLessThan(30);
  });

  it('says more on a later page than on an earlier one', async () => {
    const input = await blankPdf('twelve.pdf', 12);
    const { outcome, outputPath } = await run(input, { footer: '{page}' });
    expect(outcome).toMatchObject({ detail: 'Numbered 12 pages, 1 to 12.' });
    const ink = await inkOf(outputPath);
    const width = (index: number): number => ink[index]!.right - ink[index]!.left;
    expect(width(11)).toBeGreaterThan(width(0) * 1.5);
  });

  it('starts where it is told, with as many digits as asked', async () => {
    const input = await blankPdf('bates.pdf', 3);
    const { outcome } = await run(input, { footer: 'ABC{page}', start: 998, digits: 6 });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Numbered 3 pages, 000998 to 001000.',
    });
  });

  it('leaves the first page as it is when asked, and still counts it', async () => {
    const input = await blankPdf('cover.pdf', 3);
    const { outcome, outputPath } = await run(input, { skipFirst: true });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Numbered 2 pages, 2 to 3.' });
    const ink = await inkOf(outputPath);
    expect(ink[0]).toBeNull();
    expect(ink[1]).not.toBeNull();
    expect(ink[2]).not.toBeNull();
  });

  it('has nothing to do with a single page that is left out', async () => {
    const input = await blankPdf('only-cover.pdf', 1);
    const { outcome } = await run(input, { skipFirst: true });
    expect(outcome).toMatchObject({ status: 'skipped', code: 'page-selection' });
  });

  it('stands the line upright along the bottom of a page shown turned', async () => {
    const input = await blankPdf('turned.pdf', 1, [400, 600], 90);
    const { outputPath } = await run(input);
    // Shown, the page is 600 wide and 400 tall.
    const [box] = await inkOf(outputPath);
    expect((box!.left + box!.right) / 2).toBeCloseTo(300, -1);
    expect(box!.top).toBeGreaterThan(360);
    expect(box!.right - box!.left).toBeGreaterThan(box!.bottom - box!.top);
  });

  it('fills in the name of the file, and refuses one it cannot draw', async () => {
    const named = await blankPdf('Annual report.pdf', 1);
    const fine = await run(named, { footer: '{file}' });
    expect(fine.outcome).toMatchObject({ status: 'done', detail: 'Added to 1 page.' });

    const foreign = await blankPdf('报告.pdf', 1);
    const refused = await run(foreign, { footer: '{file} {page}' });
    expect(refused.outcome).toMatchObject({ status: 'failed', code: 'error' });
    expect((refused.outcome as { detail: string }).detail).toContain('{file}');
    // Without its name in the line, the same file is numbered.
    expect((await run(foreign)).outcome).toMatchObject({ status: 'done' });
  });

  it('adds little to the file, however many pages it numbers', async () => {
    const input = await blankPdf('many.pdf', 300);
    const { outcome, outputPath } = await run(input);
    expect(outcome).toMatchObject({ status: 'done' });
    const added = (await stat(outputPath)).size - (await stat(input)).size;
    // Each letter's outline is in the file once, so a page costs what placing
    // its letters does: well under a kilobyte, where its own outlines would
    // cost several.
    expect(added / 300).toBeLessThan(1200);
  });

  it('keeps the limits of a restricted PDF, and leaves a locked one to Unlock', async () => {
    const plain = await blankPdf('plain.pdf', 2);
    const restricted = join(dir, 'restricted.pdf');
    await protectPdf(plain, restricted, { user: '', owner: 'owner', restrict: true });
    const kept = await run(restricted);
    expect(kept.outcome).toMatchObject({ status: 'done' });
    expect(await isEncrypted(kept.outputPath)).toBe(true);

    const locked = join(dir, 'locked.pdf');
    await protectPdf(plain, locked, { user: 'open', owner: 'owner' });
    expect((await run(locked)).outcome).toMatchObject({
      status: 'skipped',
      code: 'password-protected',
    });
  });

  it('warns that a signature does not survive', async () => {
    const signed = join(dir, 'signed.pdf');
    await signedPdf(signed, true);
    const { outcome } = await run(signed);
    expect(outcome).toMatchObject({ status: 'done', warning: true });
    expect((outcome as { detail: string }).detail).toContain('signature is not valid');
  });

  it('says so when the file is not a PDF, or the line cannot be drawn', async () => {
    const fake = join(dir, 'fake.pdf');
    await writeFile(fake, 'not a pdf at all');
    expect((await run(fake)).outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    const input = await blankPdf('bad-options.pdf', 1);
    expect((await run(input, { footer: '{nope}' })).outcome).toMatchObject({
      status: 'failed',
      code: 'error',
    });
    expect(await readFile(input)).toBeTruthy();
  });
});
