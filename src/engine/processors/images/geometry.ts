import type { ImageOptions } from '@shared/tools/images';

export interface Size {
  width: number;
  height: number;
}

export interface Geometry extends Size {
  /** True when the aspect ratio changes, i.e. pixels are cropped away. */
  cover: boolean;
  anchor: 'center' | 'attention';
}

const atLeastOne = (value: number): number => Math.max(1, Math.round(value));

/**
 * Works out the output dimensions for an image of `source` size (after EXIF
 * orientation has been applied): crop to the requested aspect ratio first,
 * then shrink to fit. Never enlarges. Returns null when nothing changes.
 */
export function planGeometry(
  source: Size,
  options: Pick<ImageOptions, 'resize' | 'crop'>,
): Geometry | null {
  let { width, height } = source;
  let cover = false;
  let anchor: Geometry['anchor'] = 'center';

  if (options.crop.mode === 'aspect') {
    const ratio = options.crop.ratioW / options.crop.ratioH;
    if (width / height > ratio) width = atLeastOne(height * ratio);
    else height = atLeastOne(width / ratio);
    cover = width !== source.width || height !== source.height;
    anchor = options.crop.anchor;
  }

  let factor = 1;
  if (options.resize.mode === 'fit') {
    const { maxWidth, maxHeight } = options.resize;
    if (maxWidth !== null) factor = Math.min(factor, maxWidth / width);
    if (maxHeight !== null) factor = Math.min(factor, maxHeight / height);
  } else if (options.resize.mode === 'percent') {
    factor = options.resize.percent / 100;
  }

  if (factor < 1) {
    width = atLeastOne(width * factor);
    height = atLeastOne(height * factor);
  }
  if (!cover && width === source.width && height === source.height) return null;
  return { width, height, cover, anchor };
}

/** Applies the target-size search's extra down-scaling on top of the planned geometry. */
export function scaleGeometry(
  geometry: Geometry | null,
  source: Size,
  scale: number,
): Geometry | null {
  if (scale >= 1) return geometry;
  const base = geometry ?? { ...source, cover: false, anchor: 'center' as const };
  return {
    ...base,
    width: atLeastOne(base.width * scale),
    height: atLeastOne(base.height * scale),
  };
}
