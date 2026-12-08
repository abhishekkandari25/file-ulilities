import type { Outcome } from '@shared/engine-protocol';
import { HIGH_QUALITY, KEEP_AS } from '@shared/tools/images';
import type { WatermarkOptions } from '@shared/tools/watermark';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { throwIfAborted } from '../../lib/errors';
import { encode, isOpaqueFormat, orientedSize } from '../images/pipeline';
import { openImage, openSource } from '../images/source';
import { watermarkSvg } from './art';
import type { TextOutline } from './outline';

const FORMAT_LABEL: Record<string, string> = { jpeg: 'JPEG', png: 'PNG', heic: 'HEIC', svg: 'SVG' };
const label = (format: string): string => FORMAT_LABEL[format] ?? format.toUpperCase();

/**
 * A copy of a picture with the watermark drawn on, in the same format and at
 * high quality. It is drawn the way the picture is shown (a photo's
 * orientation tag is applied first), and on every frame of an animation.
 * Like Images, the copy keeps no location or camera details.
 */
export async function watermarkImage(
  input: string,
  output: string,
  outline: TextOutline,
  options: WatermarkOptions,
  ctx: JobContext,
  onProgress: (fraction: number) => void,
): Promise<Outcome> {
  const source = await openSource(input);
  throwIfAborted(ctx.signal);
  const format = KEEP_AS[source.format];
  const meta = await openImage(source).metadata();
  // Only files sharp reads itself can be animated.
  const animated = source.native && (meta.pages ?? 1) > 1;
  if (animated && format !== 'gif' && format !== 'webp') {
    return {
      status: 'skipped',
      code: 'animated-unsupported',
      detail: `Has ${meta.pages} pages or frames, and a ${label(format)} copy could keep only the first.`,
    };
  }
  onProgress(0.2);

  // An animation is one tall strip of frames; the frame-sized watermark is
  // repeated down it, once per frame.
  const frame = orientedSize(meta, animated);
  const overlay = Buffer.from(watermarkSvg(frame, outline, options));
  let image = openImage(source, animated ? { animated } : {}).autoOrient();
  if (isOpaqueFormat(format) && meta.hasAlpha) image = image.flatten({ background: '#ffffff' });
  image = image.composite([
    animated
      ? { input: overlay, tile: true, gravity: 'northwest' }
      : { input: overlay, top: 0, left: 0 },
  ]);
  const buffer = await encode(image, format, {
    quality: HIGH_QUALITY[format] ?? 100,
    lossless: format === 'png',
  });
  throwIfAborted(ctx.signal);
  onProgress(0.9);

  await writeFileAtomic(output, buffer);
  onProgress(1);
  return {
    status: 'done',
    outputBytes: buffer.length,
    ...(format !== source.format
      ? { detail: `Saved as ${label(format)}: ${label(source.format)} cannot be written.` }
      : {}),
  };
}
