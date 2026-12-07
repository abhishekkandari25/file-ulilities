import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SingleTask } from '@shared/engine-protocol';
import {
  adjustsImage,
  ImageOptionsSchema,
  imagesManifest,
  type ImageOptions,
} from '@shared/tools/images';
import { toneCurve } from '../src/engine/processors/images/adjust';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';

// Turning, mirroring, brightness and contrast, through the real engine.

let dir: string;
let quads: string; // 60×40 PNG: red, green / blue, yellow quarters
let sideways: string; // the same picture as a JPEG stored on its side, EXIF orientation 6
let greys: string; // 6×1 PNG of greys
let glass: string; // 20×20 PNG, red at half opacity with a fully transparent stripe
let gif: string; // 8×4, 3 frames: a red top-left pixel and a green dot that moves right
let webp: string; // the same animation as WebP
let vector: string; // 100×50 SVG: left half red, right half blue
let tiny: string; // a PNG that cannot be made smaller
let count = 0;

const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const YELLOW = [255, 255, 0];
const GREY_LEVELS = [0, 40, 119, 128, 200, 255];

function quadrants(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const top = y < height / 2;
      const left = x < width / 2;
      const colour = top ? (left ? RED : GREEN) : left ? BLUE : YELLOW;
      pixels.set(colour, (y * width + x) * 3);
    }
  }
  return pixels;
}

function animation(): Buffer {
  const [width, height, frames] = [8, 4, 3];
  const pixels = Buffer.alloc(width * height * frames * 4);
  for (let f = 0; f < frames; f += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const at = ((f * height + y) * width + x) * 4;
        let colour = [40, 40, 40];
        if (x === 0 && y === 0) colour = RED;
        if (x === f + 2 && y === 1) colour = GREEN;
        pixels.set([...colour, 255], at);
      }
    }
  }
  return pixels;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-image-adjust-'));
  quads = join(dir, 'quads.png');
  sideways = join(dir, 'sideways.jpg');
  greys = join(dir, 'greys.png');
  glass = join(dir, 'glass.png');
  gif = join(dir, 'moving.gif');
  webp = join(dir, 'moving.webp');
  vector = join(dir, 'halves.svg');
  tiny = join(dir, 'tiny.png');

  const raw = { raw: { width: 60, height: 40, channels: 3 as const } };
  await sharp(quadrants(60, 40), raw).png().toFile(quads);
  // Orientation 6 means "turn 90° clockwise to show": store it turned the other way.
  await sharp(await sharp(quadrants(60, 40), raw).rotate(270).png().toBuffer())
    .jpeg({ quality: 100 })
    .withMetadata({ orientation: 6 })
    .toFile(sideways);

  const grey = Buffer.from(GREY_LEVELS.flatMap((v) => [v, v, v]));
  await sharp(grey, { raw: { width: GREY_LEVELS.length, height: 1, channels: 3 } })
    .png()
    .toFile(greys);

  const see = Buffer.alloc(20 * 20 * 4);
  for (let i = 0; i < 20 * 20; i += 1) {
    const clear = i % 20 < 5;
    see.set(clear ? [0, 0, 0, 0] : [200, 30, 30, 128], i * 4);
  }
  await sharp(see, { raw: { width: 20, height: 20, channels: 4 } })
    .png()
    .toFile(glass);

  const frames = { raw: { width: 8, height: 12, channels: 4 as const, pageHeight: 4 } };
  await sharp(animation(), frames)
    .gif({ delay: [100, 200, 300], loop: 2 })
    .toFile(gif);
  await sharp(animation(), frames)
    .webp({ lossless: true, delay: [100, 200, 300], loop: 2 })
    .toFile(webp);

  await writeFile(
    vector,
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">' +
      '<rect width="50" height="50" fill="#ff0000"/><rect x="50" width="50" height="50" fill="#0000ff"/></svg>',
  );
  await sharp({ create: { width: 16, height: 16, channels: 3, background: '#336699' } })
    .png({ palette: true, colours: 2, compressionLevel: 9 })
    .toFile(tiny);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function task(inputPath: string, outputName: string, options: Partial<ImageOptions>): SingleTask {
  count += 1;
  return {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'images',
    jobId: `j${count}`,
    inputPath,
    outputPath: join(dir, 'output', outputName),
    // PNG written losslessly, so that colours can be compared exactly.
    options: { ...imagesManifest.defaults, compress: false, ...options },
  };
}

async function run(t: SingleTask): Promise<void> {
  const outcome = await runTask(t, testContext());
  expect(outcome).toMatchObject({ status: 'done' });
}

function nameOf([r, g, b]: number[]): string {
  const named: Array<[string, number[]]> = [
    ['red', RED],
    ['green', GREEN],
    ['blue', BLUE],
    ['yellow', YELLOW],
  ];
  let best = '?';
  let distance = Infinity;
  for (const [name, colour] of named) {
    const d = Math.hypot(r! - colour[0]!, g! - colour[1]!, b! - colour[2]!);
    if (d < distance) [best, distance] = [name, d];
  }
  return distance < 80 ? best : '?';
}

/** The colours near the four corners, and the size. */
async function corners(path: string): Promise<{ size: string; corners: string[] }> {
  const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => {
    const i = (y * info.width + x) * info.channels;
    return nameOf([data[i]!, data[i + 1]!, data[i + 2]!]);
  };
  const [w, h] = [info.width - 3, info.height - 3];
  return {
    size: `${info.width}x${info.height}`,
    corners: [at(2, 2), at(w, 2), at(2, h), at(w, h)],
  };
}

describe('turning and mirroring', () => {
  // Corners in reading order: top left, top right, bottom left, bottom right.
  const cases: Array<[string, Partial<ImageOptions>, string, string[]]> = [
    ['nothing', {}, '60x40', ['red', 'green', 'blue', 'yellow']],
    ['right', { rotate: 'right' }, '40x60', ['blue', 'red', 'yellow', 'green']],
    ['left', { rotate: 'left' }, '40x60', ['green', 'yellow', 'red', 'blue']],
    ['upside down', { rotate: 'upside-down' }, '60x40', ['yellow', 'blue', 'green', 'red']],
    ['mirror', { flipHorizontal: true }, '60x40', ['green', 'red', 'yellow', 'blue']],
    ['flip', { flipVertical: true }, '60x40', ['blue', 'yellow', 'red', 'green']],
    [
      'mirror and flip',
      { flipHorizontal: true, flipVertical: true },
      '60x40',
      ['yellow', 'blue', 'green', 'red'],
    ],
    // Mirrored after the turn, as the picture is then seen.
    [
      'right, then mirrored',
      { rotate: 'right', flipHorizontal: true },
      '40x60',
      ['red', 'blue', 'green', 'yellow'],
    ],
    [
      'right, then flipped',
      { rotate: 'right', flipVertical: true },
      '40x60',
      ['yellow', 'green', 'blue', 'red'],
    ],
    [
      'left, then mirrored',
      { rotate: 'left', flipHorizontal: true },
      '40x60',
      ['yellow', 'green', 'blue', 'red'],
    ],
    [
      'upside down, then mirrored',
      { rotate: 'upside-down', flipHorizontal: true },
      '60x40',
      ['blue', 'yellow', 'red', 'green'],
    ],
  ];

  it.each(cases)('%s', async (label, options, size, expected) => {
    const t = task(quads, `turn-${label.replace(/\W+/g, '-')}.png`, options);
    await run(t);
    expect(await corners(t.outputPath)).toEqual({ size, corners: expected });
  });

  it('turns a photo as it is seen, after its own orientation', async () => {
    const t = task(sideways, 'sideways-right.png', { rotate: 'right', format: 'png' });
    await run(t);
    expect(await corners(t.outputPath)).toEqual({
      size: '40x60',
      corners: ['blue', 'red', 'yellow', 'green'],
    });
  });

  it('plans crop and resize on the turned picture', async () => {
    // 60×40 turned is 40×60, which already is 2:3: nothing to crop.
    const crop = task(quads, 'turn-crop.png', {
      rotate: 'right',
      crop: { mode: 'aspect', ratioW: 2, ratioH: 3, anchor: 'center' },
    });
    await run(crop);
    expect((await corners(crop.outputPath)).size).toBe('40x60');

    const square = task(quads, 'turn-square.png', {
      rotate: 'left',
      crop: { mode: 'aspect', ratioW: 1, ratioH: 1, anchor: 'center' },
    });
    await run(square);
    expect((await corners(square.outputPath)).size).toBe('40x40');

    const fit = task(quads, 'turn-fit.png', {
      rotate: 'right',
      resize: { mode: 'fit', maxWidth: 20, maxHeight: null },
    });
    await run(fit);
    expect(await corners(fit.outputPath)).toEqual({
      size: '20x30',
      corners: ['blue', 'red', 'yellow', 'green'],
    });
  });

  it('renders a turned vector large enough for the box', async () => {
    const t = task(vector, 'halves.png', {
      rotate: 'right',
      resize: { mode: 'fit', maxWidth: 200, maxHeight: 400 },
    });
    await run(t);
    const meta = await sharp(t.outputPath).metadata();
    expect([meta.width, meta.height]).toEqual([200, 400]);
    // Red was on the left; turned right, it is on top.
    const { data } = await sharp(t.outputPath).raw().toBuffer({ resolveWithObject: true });
    expect(nameOf([data[0]!, data[1]!, data[2]!])).toBe('red');
  });
});

describe('animations', () => {
  async function frames(path: string) {
    const meta = await sharp(path, { animated: true }).metadata();
    const { data, info } = await sharp(path, { animated: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const height = meta.pageHeight ?? info.height;
    const found: Array<{ red: string[]; green: string[] }> = [];
    for (let f = 0; f < (meta.pages ?? 1); f += 1) {
      const red: string[] = [];
      const green: string[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < info.width; x += 1) {
          const i = ((f * height + y) * info.width + x) * 4;
          if (data[i]! > 200 && data[i + 1]! < 80) red.push(`${x},${y}`);
          if (data[i + 1]! > 200 && data[i]! < 80) green.push(`${x},${y}`);
        }
      }
      found.push({ red, green });
    }
    return { size: `${info.width}x${height}`, delay: meta.delay, loop: meta.loop, found };
  }

  it('turns every frame of a GIF a quarter, keeping its timing', async () => {
    const t = task(gif, 'moving-right.gif', { rotate: 'right' });
    await run(t);
    // The 8×4 frames become 4×8; the pixel at (x, y) moves to (3 − y, x).
    expect(await frames(t.outputPath)).toEqual({
      size: '4x8',
      delay: [100, 200, 300],
      loop: 2,
      found: [
        { red: ['3,0'], green: ['2,2'] },
        { red: ['3,0'], green: ['2,3'] },
        { red: ['3,0'], green: ['2,4'] },
      ],
    });
  });

  it('turns and mirrors every frame of a WebP', async () => {
    const t = task(webp, 'moving-left.webp', {
      rotate: 'left',
      flipHorizontal: true,
      compress: true,
      lossless: true,
    });
    await run(t);
    // Turned left, (x, y) moves to (y, 7 − x); mirrored, to (3 − y, 7 − x).
    expect(await frames(t.outputPath)).toEqual({
      size: '4x8',
      delay: [100, 200, 300],
      loop: 2,
      found: [
        { red: ['3,7'], green: ['2,5'] },
        { red: ['3,7'], green: ['2,4'] },
        { red: ['3,7'], green: ['2,3'] },
      ],
    });
  });

  it('turns an animation upside down and lightens every frame', async () => {
    const t = task(gif, 'moving-down.gif', { rotate: 'upside-down', brightness: 40 });
    await run(t);
    const meta = await sharp(t.outputPath, { animated: true }).metadata();
    expect([meta.width, meta.pageHeight, meta.pages]).toEqual([8, 4, 3]);
    const { data, info } = await sharp(t.outputPath, { animated: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let f = 0; f < 3; f += 1) {
      const pixel = (x: number, y: number) => ((f * 4 + y) * 8 + x) * info.channels;
      // The red corner, lighter now, is at the bottom right…
      let reddest = { at: '', by: -Infinity };
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const by = data[pixel(x, y)]! - data[pixel(x, y) + 1]!;
          if (by > reddest.by) reddest = { at: `${x},${y}`, by };
        }
      }
      expect(reddest.at).toBe('7,3');
      // …and the dark grey around it is lighter than the 40 it was.
      expect(data[pixel(2, 0)]).toBeGreaterThan(50);
    }
  });
});

/** CIE lightness (0–100) of an sRGB grey level. */
function lightness(level: number): number {
  const c = level / 255;
  const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return linear > 216 / 24389 ? 116 * Math.cbrt(linear) - 16 : (24389 / 27) * linear;
}

describe('brightness and contrast', () => {
  async function greysAfter(options: Partial<ImageOptions>): Promise<number[]> {
    const t = task(greys, `greys-${count}.png`, options);
    await run(t);
    const { data, info } = await sharp(t.outputPath).raw().toBuffer({ resolveWithObject: true });
    return GREY_LEVELS.map((_, i) => data[i * info.channels]!);
  }

  const expected = (brightness: number, contrast: number): number[] => {
    const curve = toneCurve(brightness, contrast)!;
    return GREY_LEVELS.map((level) =>
      Math.min(100, Math.max(0, lightness(level) * curve.multiply + curve.add)),
    );
  };

  it.each([
    [50, 0],
    [-50, 0],
    [100, 0],
    [-100, 0],
    [0, 50],
    [0, -50],
    [0, 100],
    [0, -100],
    [30, 40],
    [-20, -60],
  ])('brightness %i, contrast %i follow the curve on lightness', async (brightness, contrast) => {
    const out = await greysAfter({ brightness, contrast });
    const want = expected(brightness, contrast);
    out.forEach((level, i) => {
      expect(Math.abs(lightness(level) - want[i]!)).toBeLessThan(1.5);
    });
  });

  it('makes lighter and darker, flatter and punchier as named', async () => {
    const [black, , mid, , light, white] = GREY_LEVELS;
    const brighter = await greysAfter({ brightness: 40 });
    expect(brighter[2]).toBeGreaterThan(mid!);
    expect(brighter[0]).toBe(black); // black stays black
    const darker = await greysAfter({ brightness: -40 });
    expect(darker[4]).toBeLessThan(light!);
    expect(darker[5]).toBeLessThan(white!);
    const punchier = await greysAfter({ contrast: 40 });
    expect(punchier[1]).toBeLessThan(40);
    expect(punchier[4]).toBeGreaterThan(light!);
    expect(Math.abs(punchier[2]! - mid!)).toBeLessThanOrEqual(2); // the middle stays put
    const flatter = await greysAfter({ contrast: -40 });
    expect(flatter[0]).toBeGreaterThan(black!);
    expect(flatter[5]).toBeLessThan(white!);
  });

  it('pins the curve', () => {
    expect(toneCurve(0, 0)).toBeNull();
    expect(toneCurve(100, 0)).toEqual({ multiply: 2, add: 0 });
    expect(toneCurve(-100, 0)).toEqual({ multiply: 0.5, add: 0 });
    expect(toneCurve(0, 100)).toEqual({ multiply: 4, add: -150 });
    expect(toneCurve(0, -100)).toEqual({ multiply: 0.25, add: 37.5 });
  });

  it('leaves transparency alone', async () => {
    const t = task(glass, 'glass.png', { brightness: 60, contrast: 30 });
    await run(t);
    const before = await sharp(glass).raw().toBuffer();
    const { data, info } = await sharp(t.outputPath).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    for (let i = 3; i < data.length; i += 4) expect(data[i]).toBe(before[i]);
    expect(data[5 * 4]).toBeGreaterThan(200); // the red got lighter
    expect(data[5 * 4 + 1]).toBeGreaterThan(30);
  });

  it('keeps transparent areas white in a JPEG, however dark the picture is made', async () => {
    const t = task(glass, 'glass-dark.jpg', { format: 'jpeg', brightness: -80, contrast: 20 });
    await run(t);
    const { data, info } = await sharp(t.outputPath).raw().toBuffer({ resolveWithObject: true });
    // Row 10, column 1: fully transparent.
    const clear = (10 * info.width + 1) * info.channels;
    expect([data[clear], data[clear + 1], data[clear + 2]].every((v) => v! >= 250)).toBe(true);
    // Column 15: the darkened red over white is darker than without the change.
    const plain = task(glass, 'glass-plain.jpg', { format: 'jpeg' });
    await run(plain);
    const reference = await sharp(plain.outputPath).raw().toBuffer();
    const red = (10 * info.width + 15) * info.channels;
    expect(data[red]!).toBeLessThan(reference[red]! - 20);
  });
});

describe('options', () => {
  it('loads options saved before these settings existed', () => {
    const saved = {
      format: 'keep',
      compress: true,
      quality: 80,
      lossless: false,
      targetBytes: null,
      skipIfNotSmaller: true,
      resize: { mode: 'none' },
      crop: { mode: 'none' },
      keepMetadata: false,
    };
    expect(ImageOptionsSchema.parse(saved)).toEqual({
      ...saved,
      rotate: 'none',
      flipHorizontal: false,
      flipVertical: false,
      brightness: 0,
      contrast: 0,
    });
  });

  it('refuses values out of range', () => {
    const base = imagesManifest.defaults;
    expect(ImageOptionsSchema.safeParse({ ...base, brightness: 101 }).success).toBe(false);
    expect(ImageOptionsSchema.safeParse({ ...base, contrast: -101 }).success).toBe(false);
    expect(ImageOptionsSchema.safeParse({ ...base, contrast: 2.5 }).success).toBe(false);
    expect(ImageOptionsSchema.safeParse({ ...base, rotate: 'sideways' }).success).toBe(false);
  });

  it('counts a turn or an adjustment as something to do', () => {
    const idle: ImageOptions = { ...imagesManifest.defaults, compress: false, keepMetadata: true };
    expect(imagesManifest.validate!(idle)).toMatch(/^Nothing to do yet: .*turn or adjustment/);
    for (const change of [
      { rotate: 'left' as const },
      { flipHorizontal: true },
      { flipVertical: true },
      { brightness: -1 },
      { contrast: 1 },
    ]) {
      expect(adjustsImage({ ...idle, ...change })).toBe(true);
      expect(imagesManifest.validate!({ ...idle, ...change })).toBeNull();
    }
    expect(adjustsImage(imagesManifest.defaults)).toBe(false);
    // Every preset starts without any.
    for (const preset of imagesManifest.presets) expect(adjustsImage(preset.options)).toBe(false);
  });
});

describe('everything else stays as it was', () => {
  it('writes the same bytes as before when nothing is turned or adjusted', async () => {
    // What the pipeline did before these settings: orient, then encode.
    const t = task(sideways, 'same.jpg', { compress: true });
    await run(t);
    const before = await sharp(sideways, { failOn: 'error' })
      .autoOrient()
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer();
    expect(Buffer.compare(await readFile(t.outputPath), before)).toBe(0);

    const flat = task(glass, 'same-flat.jpg', { format: 'jpeg', compress: true });
    await run(flat);
    const flattened = await sharp(glass, { failOn: 'error' })
      .autoOrient()
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer();
    expect(Buffer.compare(await readFile(flat.outputPath), flattened)).toBe(0);
  });

  it('saves a turned or adjusted file even when it is not smaller', async () => {
    const options = { compress: true, skipIfNotSmaller: true };
    const same = await runTask(task(tiny, 'tiny-same.png', options), testContext());
    expect(same).toMatchObject({ status: 'skipped', code: 'not-smaller' });
    for (const [name, change] of [
      ['tiny-turned.png', { rotate: 'right' as const }],
      ['tiny-mirrored.png', { flipHorizontal: true }],
      ['tiny-lighter.png', { brightness: 10 }],
    ] as const) {
      const outcome = await runTask(task(tiny, name, { ...options, ...change }), testContext());
      expect(outcome).toMatchObject({ status: 'done' });
    }
  });

  it('meets a size target with a turn and an adjustment', async () => {
    const big = join(dir, 'noise.png');
    await sharp({
      create: {
        width: 600,
        height: 400,
        channels: 3,
        background: '#888888',
        noise: { type: 'gaussian', mean: 128, sigma: 50 },
      },
    })
      .png()
      .toFile(big);
    const t = task(big, 'noise.jpg', {
      compress: true,
      format: 'jpeg',
      targetBytes: 30 * 1024,
      rotate: 'left',
      contrast: 20,
    });
    const outcome = await runTask(t, testContext());
    expect(outcome.status).toBe('done');
    expect(outcome.status === 'done' && outcome.outputBytes).toBeLessThanOrEqual(30 * 1024);
    const meta = await sharp(t.outputPath).metadata();
    expect(meta.height! > meta.width!).toBe(true);
  });
});
