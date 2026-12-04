import type { WatermarkPosition, WatermarkSize } from '@shared/tools/watermark';

export interface Size {
  width: number;
  height: number;
}

/**
 * Maps text space (ems, y down, the ink's middle at the origin) onto a page
 * (y down, origin top left): x' = a·x + c·y + e, y' = b·x + d·y + f. The
 * same six numbers as an SVG `matrix()` and a PDF `cm`.
 */
export type Matrix = readonly [number, number, number, number, number, number];

/** Room left free along every edge, as a share of the page's width or height. */
const FIT = 0.9;

/** How much of the room a middle line fills, and the largest it may get (ems per shorter side). */
const MIDDLE: Record<WatermarkSize, { fill: number; cap: number }> = {
  small: { fill: 0.45, cap: 0.22 },
  medium: { fill: 0.7, cap: 0.35 },
  large: { fill: 1, cap: 0.5 },
};

/** Letter size (em) as a share of the shorter side. */
const REPEATED_EM: Record<WatermarkSize, number> = { small: 0.04, medium: 0.06, large: 0.09 };
const EDGE_EM: Record<WatermarkSize, number> = { small: 0.03, medium: 0.045, large: 0.065 };

/** Distance of a top or bottom line from its edge, as a share of the shorter side. */
const EDGE_MARGIN = 0.04;

/** Text this size, centred on (x, y), rising at `angle` radians. */
function place(x: number, y: number, em: number, angle: number): Matrix {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [em * cos, -em * sin, em * sin, em * cos, x, y];
}

/** Half the width and height of the box around the ink, once turned. */
function turnedHalf(ink: Size, em: number, angle: number): Size {
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const w = (ink.width * em) / 2;
  const h = (ink.height * em) / 2;
  return { width: w * cos + h * sin, height: w * sin + h * cos };
}

/**
 * Where the text goes on a page of this size: one placement, or many when it
 * is repeated. Everything scales with the page, so the watermark looks the
 * same on a small photo as on a poster. `ink` is the text's size in ems.
 */
export function layoutWatermark(
  page: Size,
  ink: Size,
  position: WatermarkPosition,
  size: WatermarkSize,
): Matrix[] {
  const { width: W, height: H } = page;
  const short = Math.min(W, H);
  if (W <= 0 || H <= 0 || ink.width <= 0 || ink.height <= 0) return [];

  switch (position) {
    case 'diagonal':
    case 'across': {
      const angle = position === 'diagonal' ? Math.atan2(H, W) : 0;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      // The largest letter size at which the turned text still fits.
      const fits = Math.min(
        (FIT * W) / (ink.width * cos + ink.height * sin),
        (FIT * H) / (ink.width * sin + ink.height * cos),
      );
      const { fill, cap } = MIDDLE[size];
      return [place(W / 2, H / 2, Math.min(fits * fill, short * cap), angle)];
    }

    case 'top':
    case 'bottom': {
      const em = Math.min(short * EDGE_EM[size], (FIT * W) / ink.width);
      const margin = short * EDGE_MARGIN;
      const half = (ink.height * em) / 2;
      return [place(W / 2, position === 'top' ? margin + half : H - margin - half, em, 0)];
    }

    case 'repeated': {
      const angle = Math.atan2(H, W);
      const diagonal = Math.hypot(W, H);
      // A long text gets smaller rather than run off the page.
      const em = Math.min(short * REPEATED_EM[size], (0.6 * diagonal) / ink.width);
      // Along the line: the text and a gap. Between lines: three letters' height.
      const along = ink.width * em + 1.5 * em;
      const between = Math.max(3 * em, ink.height * em * 2);
      const half = turnedHalf(ink, em, angle);
      const reach = diagonal / 2 + ink.width * em;
      const rows = Math.ceil(reach / between) + 1;
      const columns = Math.ceil(reach / along) + 1;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      const placements: Matrix[] = [];
      for (let row = -rows; row <= rows; row += 1) {
        // Every other line is shifted by half a step, like bricks.
        const shift = Math.abs(row) % 2 === 1 ? along / 2 : 0;
        for (let column = -columns; column <= columns; column += 1) {
          const u = column * along + shift;
          const v = row * between;
          const x = W / 2 + u * cos + v * sin;
          const y = H / 2 - u * sin + v * cos;
          const onPage =
            x + half.width > 0 && x - half.width < W && y + half.height > 0 && y - half.height < H;
          if (onPage) placements.push(place(x, y, em, angle));
        }
      }
      return placements;
    }
  }
}

/** `outer` applied after `inner`. */
export function compose(outer: Matrix, inner: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}
