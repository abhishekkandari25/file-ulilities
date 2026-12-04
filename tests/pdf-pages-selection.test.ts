import { describe, expect, it } from 'vitest';
import {
  parsePageSelection,
  pdfPagesManifest,
  resolvePages,
  resolveParts,
  type PageItem,
  type PdfPagesOptions,
} from '@shared/tools/pdf-pages';

function items(text: string): PageItem[] {
  const selection = parsePageSelection(text);
  if (!selection.ok) throw new Error(selection.error);
  return selection.items;
}

const pagesOf = (text: string, total: number) => resolvePages(items(text), total);

describe('reading a page list', () => {
  it('takes pages, ranges, open ranges, last, odd, even and all', () => {
    expect(items('5, 1-3, 8-, -2, last, odd, even, all')).toEqual([
      { kind: 'range', from: 5, to: 5 },
      { kind: 'range', from: 1, to: 3 },
      { kind: 'range', from: 8, to: 'last' },
      { kind: 'range', from: 1, to: 2 },
      { kind: 'range', from: 'last', to: 'last' },
      { kind: 'odd' },
      { kind: 'even' },
      { kind: 'range', from: 1, to: 'last' },
    ]);
  });

  it('is forgiving about case, spaces, empty items and pasted dashes', () => {
    expect(items(' 1 – 3 ,, LAST-2 ,')).toEqual([
      { kind: 'range', from: 1, to: 3 },
      { kind: 'range', from: 'last', to: 2 },
    ]);
  });

  it('says what to type when there is nothing', () => {
    expect(parsePageSelection(' , ')).toEqual({
      ok: false,
      error: 'Type the pages, for example 1-3, 5, 8-last.',
    });
  });

  it('names the item it cannot read', () => {
    for (const bad of ['abc', '0', '1-0', '2.5', '-', '1-3-5', '99999999999999999999']) {
      expect(parsePageSelection(`1, ${bad}`)).toEqual({
        ok: false,
        error: `“${bad}” is not a page or a range. Type pages like 1-3, 5, 8-last.`,
      });
    }
  });
});

describe('applying it to a file', () => {
  it('keeps the order typed, each page once', () => {
    expect(pagesOf('3, 1-3, 10', 10)).toEqual({ pages: [3, 1, 2, 10], missing: null });
  });

  it('reads last, odd, even and backwards ranges against the file’s own length', () => {
    expect(pagesOf('8-last', 10).pages).toEqual([8, 9, 10]);
    expect(pagesOf('last-8', 10).pages).toEqual([10, 9, 8]);
    expect(pagesOf('odd', 5).pages).toEqual([1, 3, 5]);
    expect(pagesOf('even', 5).pages).toEqual([2, 4]);
    expect(pagesOf('even', 1).pages).toEqual([]);
    expect(pagesOf('all', 3).pages).toEqual([1, 2, 3]);
  });

  it('notes the lowest page asked for that the file does not have', () => {
    expect(pagesOf('5, 12-15', 10)).toEqual({ pages: [5], missing: 12 });
    expect(pagesOf('9-12', 10)).toEqual({ pages: [9, 10], missing: 11 });
    expect(pagesOf('15-9', 10)).toEqual({ pages: [10, 9], missing: 11 });
    expect(pagesOf('20, 11', 10)).toEqual({ pages: [], missing: 11 });
  });
});

describe('parts for a split by ranges', () => {
  it('makes one part per item, labelled with zero-padded page numbers', () => {
    expect(resolveParts(items('1-3, 5, odd, 8-last'), 10)).toEqual({
      parts: [
        { label: '01-03', pages: [1, 2, 3] },
        { label: '05', pages: [5] },
        { label: 'odd', pages: [1, 3, 5, 7, 9] },
        { label: '08-10', pages: [8, 9, 10] },
      ],
      missing: null,
    });
    expect(resolveParts(items('1-3'), 9).parts[0]!.label).toBe('1-3');
    expect(resolveParts(items('1-3'), 100).parts[0]!.label).toBe('001-003');
  });

  it('drops parts the file has no pages for, and repeats', () => {
    expect(resolveParts(items('1-2, 1-2, 11-12, 9-12'), 10)).toEqual({
      parts: [
        { label: '01-02', pages: [1, 2] },
        { label: '09-10', pages: [9, 10] },
      ],
      missing: 11,
    });
  });
});

describe('the Pages manifest', () => {
  const options = (changes: Partial<PdfPagesOptions>): PdfPagesOptions => ({
    ...pdfPagesManifest.defaults,
    ...changes,
  });

  it('asks for pages only when the action reads them', () => {
    expect(pdfPagesManifest.validate!(options({ action: 'keep', pages: '' }))).toBe(
      'Type the pages, for example 1-3, 5, 8-last.',
    );
    expect(pdfPagesManifest.validate!(options({ action: 'rotate', pages: '2' }))).toBeNull();
    expect(pdfPagesManifest.validate!(options({ action: 'split', splitBy: 'every' }))).toBeNull();
    expect(pdfPagesManifest.validate!(options({ action: 'split', splitBy: 'ranges' }))).toBe(
      'Type the pages, for example 1-3, 5, 8-last.',
    );
  });

  it('writes a PDF, or a folder when splitting', () => {
    expect(pdfPagesManifest.outputExt('.pdf', options({ action: 'remove' }))).toBe('.pdf');
    expect(pdfPagesManifest.outputKind!(options({ action: 'remove' }))).toBe('file');
    expect(pdfPagesManifest.outputExt('.pdf', options({ action: 'split' }))).toBe('');
    expect(pdfPagesManifest.outputKind!(options({ action: 'split' }))).toBe('folder');
  });
});
