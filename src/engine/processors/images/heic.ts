import { createRequire } from 'node:module';
import type { DecodedPixels } from './source';

// HEIC/HEIF photos are HEVC-coded, which sharp's bundled libvips does not
// decode. libheif (with libde265) compiled to WebAssembly does. It is loaded
// on first use only: most batches never touch a HEIC file.

interface HeifImage {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  has_alpha_channel(): boolean;
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    done: (result: { data: Uint8ClampedArray } | null) => void,
  ): void;
  free(): void;
}

interface LibHeif {
  HeifDecoder: new () => { decode(file: Uint8Array): HeifImage[] };
}

/** libvips' own default ceiling, applied here too since these pixels bypass it. */
const MAX_PIXELS = 268_402_689;

let library: LibHeif | undefined;

function load(): LibHeif {
  // A lazy require rather than import(): the worker bundle is CommonJS, and
  // require is what resolves this package path, including from a packaged app.
  library ??= createRequire(__filename)('libheif-js/wasm-bundle') as LibHeif;
  return library;
}

/**
 * Decodes the primary image of a HEIC/HEIF file to RGBA. Rotation and
 * mirroring stored in the file are already applied to the returned pixels.
 */
export async function decodeHeic(file: Buffer): Promise<DecodedPixels> {
  const { HeifDecoder } = load();
  const images = new HeifDecoder().decode(file);
  try {
    const image = images.find((candidate) => candidate.is_primary()) ?? images[0];
    if (!image) throw new Error('unsupported image format: no image found in the HEIC file');

    const width = image.get_width();
    const height = image.get_height();
    if (width * height > MAX_PIXELS) throw new Error('Input image exceeds pixel limit');

    const pixels = await new Promise<Uint8ClampedArray>((resolve, reject) => {
      image.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, (result) =>
        result
          ? resolve(result.data)
          : reject(new Error('unsupported image format: the HEIC image could not be decoded')),
      );
    });
    return {
      data: Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength),
      width,
      height,
      hasAlpha: image.has_alpha_channel(),
    };
  } finally {
    for (const image of images) image.free();
  }
}
