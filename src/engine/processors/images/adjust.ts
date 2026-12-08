import sharp, { type Sharp } from 'sharp';
import type { ImageAdjustments } from '@shared/tools/images';
import type { Size } from './geometry';
import { openImage, type ImageSource } from './source';

/** Clockwise degrees. */
export type Turn = 0 | 90 | 180 | 270;

export const TURN_DEGREES: Record<ImageAdjustments['rotate'], Turn> = {
  none: 0,
  right: 90,
  'upside-down': 180,
  left: 270,
};

export const isQuarterTurn = (turn: Turn): turn is 90 | 270 => turn === 90 || turn === 270;

/** The size of a picture once turned. */
export function turnedSize(size: Size, turn: Turn): Size {
  return isQuarterTurn(turn) ? { width: size.height, height: size.width } : size;
}

/**
 * Turns, then mirrors, as the picture is seen. Call it after `autoOrient()`.
 *
 * sharp mirrors before it turns, whatever order the calls are made in. For a
 * half turn the order makes no difference; for a quarter turn, mirroring left
 * and right afterwards is the same as mirroring top and bottom beforehand, so
 * the two are swapped.
 */
export function applyTurn(
  image: Sharp,
  turn: Turn,
  flipHorizontal: boolean,
  flipVertical: boolean,
): Sharp {
  let turned = turn === 0 ? image : image.rotate(turn);
  const swap = isQuarterTurn(turn);
  if (swap ? flipVertical : flipHorizontal) turned = turned.flop();
  if (swap ? flipHorizontal : flipVertical) turned = turned.flip();
  return turned;
}

/**
 * What brightness and contrast do to lightness (L, 0–100), or null when they
 * do nothing. Brightness scales it, by up to two times either way; contrast
 * then pushes it away from (or pulls it towards) the middle, by up to four
 * times. Hue and colourfulness stay as they are.
 */
export function toneCurve(
  brightness: number,
  contrast: number,
): { multiply: number; add: number } | null {
  if (brightness === 0 && contrast === 0) return null;
  const scale = 2 ** (brightness / 100);
  const slope = 2 ** (contrast / 50);
  return { multiply: slope * scale, add: 50 * (1 - slope) };
}

/**
 * Applies brightness and contrast. Both are done in one step on lightness,
 * which also leaves transparency alone; at 0 and 0 nothing is done at all.
 */
export function applyTones(image: Sharp, brightness: number, contrast: number): Sharp {
  const curve = toneCurve(brightness, contrast);
  return curve ? image.modulate({ brightness: curve.multiply, lightness: curve.add }) : image;
}

const WHITE_PIXEL = {
  create: { width: 1, height: 1, channels: 4, background: '#ffffff' },
} as const;

/**
 * Puts transparent areas on white, for formats that cannot keep transparency.
 *
 * sharp's `flatten` happens before brightness and contrast, which would make
 * the white grey; laying white underneath happens after them. Without tone
 * changes, `flatten` is kept, so that such files come out as they always have.
 */
export function onWhite(image: Sharp, toned: boolean): Sharp {
  if (!toned) return image.flatten({ background: '#ffffff' });
  return image.composite([{ input: WHITE_PIXEL, tile: true, blend: 'dest-over' }]).removeAlpha();
}

/**
 * An animation with every frame turned by a quarter, which sharp cannot do to
 * an animation in one go. The frames are turned one by one and put back
 * together as a lossless WebP, keeping each frame's timing and the loop
 * count, to be used in place of the original from there on.
 */
export async function turnFrames(source: ImageSource, turn: 90 | 270): Promise<Buffer> {
  const meta = await openImage(source, { animated: true }).metadata();
  const { data, info } = await openImage(source, { animated: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const frameHeight = meta.pageHeight ?? info.height;
  const pages = Math.max(1, Math.round(info.height / frameHeight));
  const frameBytes = info.width * frameHeight * info.channels;

  const frames: Buffer[] = [];
  for (let page = 0; page < pages; page += 1) {
    const frame = data.subarray(page * frameBytes, (page + 1) * frameBytes);
    frames.push(
      await sharp(frame, { raw: { width: info.width, height: frameHeight, channels: 4 } })
        .rotate(turn)
        .raw()
        .toBuffer(),
    );
  }

  return sharp(Buffer.concat(frames), {
    raw: { width: frameHeight, height: info.width * pages, channels: 4, pageHeight: info.width },
  })
    .webp({
      lossless: true,
      effort: 0,
      ...(meta.delay ? { delay: meta.delay } : {}),
      ...(meta.loop !== undefined ? { loop: meta.loop } : {}),
    })
    .toBuffer();
}
