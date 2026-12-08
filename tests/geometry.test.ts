import { describe, expect, it } from 'vitest';
import type { ImageOptions } from '@shared/tools/images';
import { planGeometry, scaleGeometry } from '../src/engine/processors/images/geometry';
import { layoutPage } from '../src/engine/processors/images/to-pdf';

const source = { width: 4000, height: 3000 };
const none = { resize: { mode: 'none' }, crop: { mode: 'none' } } satisfies Pick<
  ImageOptions,
  'resize' | 'crop'
>;

describe('planGeometry', () => {
  it('returns null when nothing changes', () => {
    expect(planGeometry(source, none)).toBeNull();
  });

  it('fits inside a box, keeping the aspect ratio', () => {
    const resize = { mode: 'fit', maxWidth: 1920, maxHeight: 1920 } as const;
    expect(planGeometry(source, { ...none, resize })).toMatchObject({
      width: 1920,
      height: 1440,
      cover: false,
    });
  });

  it('honours a single-sided limit', () => {
    const resize = { mode: 'fit', maxWidth: null, maxHeight: 600 } as const;
    expect(planGeometry(source, { ...none, resize })).toMatchObject({ width: 800, height: 600 });
  });

  it('never enlarges', () => {
    const resize = { mode: 'fit', maxWidth: 8000, maxHeight: 8000 } as const;
    expect(planGeometry(source, { ...none, resize })).toBeNull();
  });

  it('scales by percentage', () => {
    const resize = { mode: 'percent', percent: 25 } as const;
    expect(planGeometry(source, { ...none, resize })).toMatchObject({ width: 1000, height: 750 });
  });

  it('crops to an aspect ratio using the largest box that fits', () => {
    const crop = { mode: 'aspect', ratioW: 1, ratioH: 1, anchor: 'attention' } as const;
    expect(planGeometry(source, { ...none, crop })).toEqual({
      width: 3000,
      height: 3000,
      cover: true,
      anchor: 'attention',
    });
    const tall = { mode: 'aspect', ratioW: 9, ratioH: 16, anchor: 'center' } as const;
    expect(planGeometry(source, { ...none, crop: tall })).toMatchObject({
      width: 1688,
      height: 3000,
      cover: true,
    });
  });

  it('crops first, then resizes', () => {
    const crop = { mode: 'aspect', ratioW: 16, ratioH: 9, anchor: 'center' } as const;
    const resize = { mode: 'fit', maxWidth: 1280, maxHeight: null } as const;
    expect(planGeometry(source, { crop, resize })).toMatchObject({
      width: 1280,
      height: 720,
      cover: true,
    });
  });

  it('does not report a crop when the image already has that ratio', () => {
    const crop = { mode: 'aspect', ratioW: 4, ratioH: 3, anchor: 'center' } as const;
    expect(planGeometry(source, { ...none, crop })).toBeNull();
  });
});

describe('scaleGeometry', () => {
  it('leaves the plan alone at full scale', () => {
    expect(scaleGeometry(null, source, 1)).toBeNull();
  });

  it('scales the source when there was no plan', () => {
    expect(scaleGeometry(null, source, 0.5)).toMatchObject({ width: 2000, height: 1500 });
  });

  it('scales an existing plan and keeps its crop', () => {
    const planned = { width: 1000, height: 1000, cover: true, anchor: 'attention' } as const;
    expect(scaleGeometry(planned, source, 0.85)).toEqual({ ...planned, width: 850, height: 850 });
  });
});

describe('layoutPage', () => {
  it('sizes the page to the image plus margins in fit mode', () => {
    const layout = layoutPage(
      { width: 960, height: 480 },
      { pageSize: 'fit', orientation: 'auto', marginMm: 25.4 },
    );
    expect(layout.width).toBeCloseTo(720);
    expect(layout.height).toBeCloseTo(360);
    expect(layout.page.width).toBeCloseTo(720 + 144);
    expect(layout.x).toBeCloseTo(72);
  });

  it('centres the image on a fixed page and turns it for wide images', () => {
    const layout = layoutPage(
      { width: 2000, height: 1000 },
      { pageSize: 'a4', orientation: 'auto', marginMm: 0 },
    );
    expect(layout.page.width).toBeCloseTo(841.89);
    expect(layout.width).toBeCloseTo(841.89);
    expect(layout.height).toBeCloseTo(841.89 / 2);
    expect(layout.y).toBeCloseTo((595.28 - 841.89 / 2) / 2);
  });

  it('respects a forced orientation', () => {
    const layout = layoutPage(
      { width: 2000, height: 1000 },
      { pageSize: 'letter', orientation: 'portrait', marginMm: 0 },
    );
    expect(layout.page).toEqual({ width: 612, height: 792 });
    expect(layout.width).toBeCloseTo(612);
  });
});
