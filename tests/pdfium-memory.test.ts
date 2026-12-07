import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  IDLE_RELEASE_MS,
  openPdf,
  type PdfDocument,
  pdfiumMemoryForTests,
  pdfiumStatus,
  RELEASE_ABOVE_BYTES,
} from '../src/engine/lib/pdfium';

// WebAssembly memory only grows, so PDFium's memory comes back only when its
// instance is let go. These check that it is, and that a file is read from
// disk rather than copied into that memory.

setFlagsFromString('--expose_gc');
const gc = runInNewContext('gc') as () => void;

const MB = 1024 * 1024;

let dir: string;
let small: string; // one 200 × 100 pt page
let padded: string; // the same page, plus 100 MB the page never refers to

/** A one-page PDF with an unreferenced stream of `padBytes`, written a piece at a time. */
async function paddedPdf(path: string, padBytes: number): Promise<void> {
  const file = await open(path, 'w');
  let position = 0;
  const offsets: number[] = [];
  const put = async (text: string | Buffer) => {
    const bytes = typeof text === 'string' ? Buffer.from(text, 'latin1') : text;
    await file.write(bytes);
    position += bytes.length;
  };
  const object = async (n: number, body: string) => {
    offsets[n] = position;
    await put(`${n} 0 obj\n${body}\nendobj\n`);
  };
  try {
    const content = '1 0 0 rg 0 0 50 50 re f';
    await put('%PDF-1.7\n');
    await object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    await object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    await object(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>');
    await object(4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    offsets[5] = position;
    await put(`5 0 obj\n<< /Length ${padBytes} >>\nstream\n`);
    const chunk = Buffer.alloc(8 * MB, 0x41);
    for (let left = padBytes; left > 0; left -= chunk.length) {
      await put(left >= chunk.length ? chunk : chunk.subarray(0, left));
    }
    await put('\nendstream\nendobj\n');
    const xref = position;
    await put('xref\n0 6\n0000000000 65535 f \n');
    for (let n = 1; n <= 5; n += 1) await put(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
    await put(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  } finally {
    await file.close();
  }
}

async function opened(path: string): Promise<PdfDocument> {
  const result = await openPdf(path, { maxBytes: 500 * MB });
  if (result.kind !== 'ok') throw new Error(`Could not open ${path}: ${result.kind}`);
  return result.doc;
}

/** Collects garbage until nothing more goes, with turns of the event loop between. */
async function collect(): Promise<void> {
  for (let n = 0; n < 6; n += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    gc();
  }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-pdfium-memory-'));
  small = join(dir, 'small.pdf');
  padded = join(dir, 'padded.pdf');
  await paddedPdf(small, 0);
  await paddedPdf(padded, 100 * MB);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PDFium memory', () => {
  it('reads a file from disk instead of copying it in', async () => {
    const doc = await opened(padded);
    try {
      expect(doc.renderPage(0, { width: 200, height: 100 })).not.toBeNull();
      // Copied in, 100 MB of file would be 100 MB more of heap.
      expect(pdfiumStatus().heapBytes).toBeLessThan(64 * MB);
    } finally {
      doc.close();
    }
  });

  it('keeps a small instance for the next file', async () => {
    const doc = await opened(small);
    expect(pdfiumStatus()).toMatchObject({ loaded: true, openDocuments: 1 });
    doc.close();
    expect(pdfiumStatus()).toMatchObject({ loaded: true, openDocuments: 0 });
    doc.close(); // a second close changes nothing
    expect(pdfiumStatus()).toMatchObject({ loaded: true, openDocuments: 0 });
  });

  it('lets go of an instance that grew large, and the memory comes back', async () => {
    const doc = await opened(small);
    // 9,600 × 9,600 RGB is a 276 MB bitmap: past the threshold.
    expect(doc.renderPage(0, { width: 9600, height: 9600 })).not.toBeNull();
    const { heapBytes } = pdfiumStatus();
    expect(heapBytes).toBeGreaterThan(RELEASE_ABOVE_BYTES);
    const memory = new WeakRef(pdfiumMemoryForTests()!);
    await collect(); // the raster copied out is garbage already; let it go first
    const before = process.memoryUsage().rss;

    doc.close();
    expect(pdfiumStatus().loaded).toBe(false);
    await collect();
    const after = process.memoryUsage().rss;

    expect(memory.deref()).toBeUndefined();
    // Most of what the heap held is given back to the system.
    expect(before - after).toBeGreaterThan(heapBytes / 2);

    // The next file gets a fresh, small instance.
    const next = await opened(small);
    try {
      expect(pdfiumStatus().heapBytes).toBeLessThan(64 * MB);
      expect(next.renderPage(0, { width: 200, height: 100 })).not.toBeNull();
    } finally {
      next.close();
    }
  });

  it('lets go of an instance with nothing to do', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const doc = await opened(small);
    vi.advanceTimersByTime(IDLE_RELEASE_MS * 2);
    expect(pdfiumStatus().loaded).toBe(true); // in use: never dropped
    doc.close();
    const memory = new WeakRef(pdfiumMemoryForTests()!);
    vi.advanceTimersByTime(IDLE_RELEASE_MS - 1);
    expect(pdfiumStatus().loaded).toBe(true);
    vi.advanceTimersByTime(1);
    expect(pdfiumStatus().loaded).toBe(false);
    vi.useRealTimers();

    await collect();
    expect(memory.deref()).toBeUndefined();
  });

  it('does not count a file that fails to open as in use', async () => {
    const notPdf = join(dir, 'not-a-pdf.pdf');
    const file = await open(notPdf, 'w');
    await file.write('this is not a PDF');
    await file.close();
    expect((await openPdf(notPdf, { maxBytes: 500 * MB })).kind).toBe('unreadable');
    expect(pdfiumStatus().openDocuments).toBe(0);
  });
});
