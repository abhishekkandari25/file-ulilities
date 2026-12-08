import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import type { AggregateTask, Outcome } from '@shared/engine-protocol';
import { ImagesToPdfOptionsSchema, type ImagesToPdfOptions } from '@shared/tools/images-to-pdf';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { AbortError, throwIfAborted, toFailure } from '../../lib/errors';
import type { Size } from './geometry';
import { openImage, openSource } from './source';

/** Vector images are drawn at 3× (216 dpi) so they stay sharp on the page. */
const VECTOR_SCALE = 3;
const SVG_BASE_DENSITY = 72;
/** CSS pixels to PDF points (96 dpi → 72 dpi). */
const PX_TO_PT = 72 / 96;
const MM_TO_PT = 72 / 25.4;
const PAGE_SIZES_PT = {
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
} as const;

export interface PageLayout {
  page: Size;
  /** Image box in points, origin at the bottom-left of the page. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Places one image on its page. Pure, so the arithmetic is testable on its own. */
export function layoutPage(
  image: Size,
  options: Pick<ImagesToPdfOptions, 'pageSize' | 'orientation' | 'marginMm'>,
): PageLayout {
  const margin = options.marginMm * MM_TO_PT;

  if (options.pageSize === 'fit') {
    const width = image.width * PX_TO_PT;
    const height = image.height * PX_TO_PT;
    return {
      page: { width: width + margin * 2, height: height + margin * 2 },
      x: margin,
      y: margin,
      width,
      height,
    };
  }

  const portrait = PAGE_SIZES_PT[options.pageSize];
  const landscape =
    options.orientation === 'landscape' ||
    (options.orientation === 'auto' && image.width > image.height);
  const page = landscape ? { width: portrait.height, height: portrait.width } : portrait;
  const availableWidth = Math.max(1, page.width - margin * 2);
  const availableHeight = Math.max(1, page.height - margin * 2);
  const scale = Math.min(availableWidth / image.width, availableHeight / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  return { page, x: (page.width - width) / 2, y: (page.height - height) / 2, width, height };
}

interface Prepared {
  kind: 'jpg' | 'png';
  bytes: Uint8Array;
  size: Size;
}

async function prepare(inputPath: string, options: ImagesToPdfOptions): Promise<Prepared> {
  const opened = await openSource(inputPath);
  const source = opened.vector
    ? { ...opened, options: { ...opened.options, density: SVG_BASE_DENSITY * VECTOR_SCALE } }
    : opened;
  const meta = await openImage(source).metadata();
  // The page is laid out from the image's nominal size, not its pixel count.
  const nominal = source.vector ? VECTOR_SCALE : 1;
  const size: Size = {
    width: meta.autoOrient.width / nominal,
    height: meta.autoOrient.height / nominal,
  };
  const upright = (meta.orientation ?? 1) === 1;

  if (!options.recompress && upright && source.native) {
    // Already in a form PDF can hold: embed the original bytes untouched.
    if (meta.format === 'jpeg') return { kind: 'jpg', bytes: await readFile(inputPath), size };
    if (meta.format === 'png') return { kind: 'png', bytes: await readFile(inputPath), size };
  }

  const image = openImage(source).autoOrient();
  if (!options.recompress && meta.hasAlpha) {
    return { kind: 'png', bytes: await image.png().toBuffer(), size };
  }
  const quality = options.recompress ? options.quality : 92;
  const bytes = await image
    .flatten({ background: '#ffffff' })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
  return { kind: 'jpg', bytes, size };
}

/** Combines the inputs, in order, into one PDF with one image per page. */
export async function imagesToPdf(task: AggregateTask, ctx: JobContext): Promise<Outcome> {
  const options = ImagesToPdfOptionsSchema.parse(task.options);
  const pdf = await PDFDocument.create();
  pdf.setProducer('File Utilities');
  pdf.setCreator('File Utilities');

  for (const input of task.inputs) {
    throwIfAborted(ctx.signal);
    try {
      const prepared = await prepare(input.inputPath, options);
      const embedded =
        prepared.kind === 'jpg'
          ? await pdf.embedJpg(prepared.bytes)
          : await pdf.embedPng(prepared.bytes);
      const layout = layoutPage(prepared.size, options);
      const page = pdf.addPage([layout.page.width, layout.page.height]);
      page.drawImage(embedded, {
        x: layout.x,
        y: layout.y,
        width: layout.width,
        height: layout.height,
      });
    } catch (error) {
      if (error instanceof AbortError) throw error;
      const failure = toFailure(error);
      return {
        ...failure,
        detail: `${basename(input.inputPath)}: ${failure.detail}`,
        jobId: input.jobId,
      };
    }
    ctx.progress(input.jobId, 1);
  }

  throwIfAborted(ctx.signal);
  const bytes = await pdf.save();
  throwIfAborted(ctx.signal);
  await writeFileAtomic(task.outputPath, bytes);
  return { status: 'done', outputBytes: bytes.length };
}
