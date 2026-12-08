import { mkdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { formatBytes } from '@shared/format';
import { folderPathFor, partialPathFor } from '@shared/output-rules';
import { parsePageSelection } from '@shared/tools/pdf-pages';
import {
  imageSizeFor,
  MAX_INPUT_BYTES,
  MAX_PAGES,
  pageImageName,
  pagesToDraw,
  PdfToImagesOptionsSchema,
  type ImageSize,
  type PdfToImagesOptions,
} from '@shared/tools/pdf-to-images';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import {
  openPdf,
  pdfiumAvailable,
  PdfiumCrash,
  type PdfDocument,
  type Raster,
} from '../../lib/pdfium';
import { DAMAGED, ENGINE_MISSING } from '../pdf-pages/qpdf';

type Failure = Extract<Outcome, { status: 'failed' }>;

const count = (n: number, one: string): string =>
  `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

const CRASHED: Failure = {
  status: 'failed',
  code: 'engine-crashed',
  detail: 'The processing engine stopped unexpectedly on this file.',
};

const OUT_OF_MEMORY: Failure = {
  status: 'failed',
  code: 'too-large',
  detail: 'Too large to draw with the memory available.',
};

/**
 * What an image is expected to take on disk, as a share of its raw pixels.
 * Rendered pages are mostly flat colour and shrink far more than this; the
 * check only has to catch a disk that is clearly too small.
 */
const EXPECTED_SHARE = { png: 0.25, jpeg: 0.1 } as const;

/** Every image is written to the partial path first; nothing is half-written under the real name. */
interface Staging {
  /** Where the next page's image goes. */
  pathFor(page: number): string;
  /** The finished file or folder, where it now is. */
  finish(): Promise<string>;
}

/**
 * Turns the pages of a PDF into PNG or JPEG images: one page gives one image
 * named after the PDF, several give a folder of `page-001.png` and so on.
 * Pages are drawn by PDFium as a viewer shows them, on white.
 */
export async function pdfToImages(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = PdfToImagesOptionsSchema.parse(task.options);
  if (options.pages.trim() !== '') {
    const selection = parsePageSelection(options.pages);
    if (!selection.ok) return { status: 'failed', code: 'error', detail: selection.error };
  }
  if (!(await pdfiumAvailable())) return ENGINE_MISSING;

  try {
    const opened = await openPdf(task.inputPath, { maxBytes: MAX_INPUT_BYTES, signal: ctx.signal });
    switch (opened.kind) {
      case 'locked':
        return {
          status: 'skipped',
          code: 'password-protected',
          detail: 'Has a password. Unlock it first.',
        };
      case 'unsupported':
        return {
          status: 'failed',
          code: 'unsupported',
          detail: 'It is protected in a way this tool cannot open.',
        };
      case 'unreadable':
        return DAMAGED;
      case 'too-large':
        return {
          status: 'skipped',
          code: 'too-large',
          detail: `It is ${formatBytes(opened.bytes)}. This tool opens PDFs up to ${formatBytes(MAX_INPUT_BYTES)}.`,
        };
      case 'ok':
        try {
          return await convert(opened.doc, task, options, ctx);
        } finally {
          opened.doc.close();
        }
    }
  } catch (error) {
    if (error instanceof PdfiumCrash && !ctx.signal.aborted) {
      return error.outOfMemory ? OUT_OF_MEMORY : CRASHED;
    }
    throw error;
  }
}

async function convert(
  doc: PdfDocument,
  task: SingleTask,
  options: PdfToImagesOptions,
  ctx: JobContext,
): Promise<Outcome> {
  // An image keeps none of a PDF's limits, so a file that limits printing or
  // copying is left to Unlock, as PDF Pages does with the parts of a split.
  if (doc.encrypted && !doc.canPrintAndCopy) {
    return {
      status: 'skipped',
      code: 'restricted',
      detail: 'Printing or copying is limited, and images would not keep that. Unlock it first.',
    };
  }
  const total = doc.pageCount;
  if (total <= 0) return { status: 'failed', code: 'read-error', detail: 'It has no pages.' };

  const wanted = pagesToDraw(options.pages, total);
  if (!wanted) return { status: 'failed', code: 'error', detail: 'The page list cannot be read.' };
  const { pages, missing } = wanted;
  if (pages.length === 0) {
    return {
      status: 'skipped',
      code: 'page-selection',
      detail: `It has only ${count(total, 'page')}.`,
    };
  }
  if (pages.length > MAX_PAGES) {
    return {
      status: 'skipped',
      code: 'page-selection',
      detail: `That is ${count(pages.length, 'page')}; at most ${MAX_PAGES.toLocaleString('en-US')} are turned into images at a time. Type fewer pages above.`,
    };
  }

  // Sizes first: they are cheap, and say how much disk the images need.
  const sizes = new Map<number, ImageSize>();
  let rawBytes = 0;
  for (const page of pages) {
    const points = doc.pageSize(page - 1);
    if (!points)
      return { status: 'failed', code: 'read-error', detail: `Page ${page} is damaged.` };
    const size = imageSizeFor(points.width, points.height, options.dpi);
    sizes.set(page, size);
    rawBytes += size.width * size.height * 3;
  }
  throwIfAborted(ctx.signal);

  await mkdir(dirname(task.outputPath), { recursive: true });
  const needed = Math.ceil(rawBytes * EXPECTED_SHARE[options.format]);
  const free = await freeBytes(dirname(task.outputPath));
  if (free !== null && needed > free) {
    return {
      status: 'failed',
      code: 'write-error',
      detail: `Needs about ${formatBytes(needed)} of free space, but the disk has ${formatBytes(free)}.`,
    };
  }
  ctx.progress(task.jobId, 0.02);

  const staging = await stage(task.outputPath, pages.length === 1, total, options);
  const partial = partialPathFor(task.outputPath);
  let written: string;
  try {
    for (const [index, page] of pages.entries()) {
      throwIfAborted(ctx.signal);
      const size = sizes.get(page)!;
      const raster = doc.renderPage(page - 1, size);
      if (!raster) {
        await rm(partial, { recursive: true, force: true });
        return { status: 'failed', code: 'read-error', detail: `Page ${page} is damaged.` };
      }
      await writeFile(staging.pathFor(page), await encode(raster, size.dpi, options));
      ctx.progress(task.jobId, 0.02 + (0.98 * (index + 1)) / pages.length);
    }
    throwIfAborted(ctx.signal);
    written = await staging.finish();
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  const notes = [
    pages.length === total
      ? total === 1
        ? 'Turned the page into an image.'
        : `Turned ${count(total, 'page')} into images.`
      : `Turned ${pages.length.toLocaleString('en-US')} of ${count(total, 'page')} into ${pages.length === 1 ? 'an image' : 'images'}.`,
  ];
  if (missing !== null) notes.push(`There is no page ${missing}.`);
  const reduced = pages.filter((page) => sizes.get(page)!.reduced);
  if (reduced.length === 1) {
    const page = reduced[0]!;
    notes.push(
      `Page ${page} is too large for ${options.dpi} DPI, so it was drawn at ${sizes.get(page)!.dpi} DPI.`,
    );
  } else if (reduced.length > 1) {
    notes.push(
      `${count(reduced.length, 'page')} are too large for ${options.dpi} DPI, so they were drawn smaller.`,
    );
  }

  const folder = written !== task.outputPath;
  return {
    status: 'done',
    outputBytes: folder
      ? await folderBytes(written, pages, total, options)
      : (await stat(written)).size,
    detail: notes.join(' '),
    ...(notes.length > 1 ? { warning: true } : {}),
    ...(folder ? { outputPath: written } : {}),
  };
}

/** One page: a file at the partial path. Several: a folder there, one image per page. */
async function stage(
  outputPath: string,
  single: boolean,
  total: number,
  options: PdfToImagesOptions,
): Promise<Staging> {
  const partial = partialPathFor(outputPath);
  await rm(partial, { recursive: true, force: true });
  if (single) {
    return {
      pathFor: () => partial,
      finish: async () => {
        await rename(partial, outputPath);
        return outputPath;
      },
    };
  }
  await mkdir(partial);
  const folder = folderPathFor(outputPath);
  return {
    pathFor: (page) => join(partial, pageImageName(page, total, options.format)),
    finish: async () => {
      await rename(partial, folder);
      return folder;
    },
  };
}

function encode(raster: Raster, dpi: number, options: PdfToImagesOptions): Promise<Buffer> {
  const image = sharp(raster.data, {
    raw: { width: raster.width, height: raster.height, channels: raster.channels },
  }).withDensity(dpi);
  return options.format === 'jpeg'
    ? image.jpeg({ quality: options.quality, mozjpeg: true }).toBuffer()
    : image.png({ compressionLevel: 6 }).toBuffer();
}

async function freeBytes(dir: string): Promise<number | null> {
  try {
    const info = await statfs(dir);
    return info.bavail * info.bsize;
  } catch {
    return null;
  }
}

async function folderBytes(
  folder: string,
  pages: readonly number[],
  total: number,
  options: PdfToImagesOptions,
): Promise<number> {
  let bytes = 0;
  for (const page of pages)
    bytes += (await stat(join(folder, pageImageName(page, total, options.format)))).size;
  return bytes;
}
