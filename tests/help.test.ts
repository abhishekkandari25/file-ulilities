import { describe, expect, it } from 'vitest';
import { TOOL_IDS, TOOLS } from '@shared/tools';
import { APP_NAV, TOOL_NAV } from '../src/renderer/src/app/nav';
import { featureOf, FEATURES, searchFeatures } from '../src/renderer/src/help/features';
import { CARD_GAP, placeCard, tourSteps, tourToStart } from '../src/renderer/src/help/tours';

// Help and the tours are written once, in the catalogue of features. These
// keep it complete: a tool added without an entry would have no tour and
// would be missing from the Help page.

describe('the catalogue of features', () => {
  it('has every tool once, on the page of the menu that holds it', () => {
    expect(FEATURES.map((feature) => feature.id).sort()).toEqual([...TOOL_IDS].sort());
    for (const feature of FEATURES) {
      const item = TOOL_NAV.find((candidate) => candidate.id === feature.page);
      expect(item?.tools, feature.id).toContain(feature.id);
      expect(TOOLS[feature.id].id).toBe(feature.id);
    }
  });

  it('names a tab exactly where a page has several tools, and no tab twice', () => {
    for (const item of TOOL_NAV) {
      const onPage = FEATURES.filter((feature) => feature.page === item.id);
      expect(onPage.length, item.id).toBe(item.tools?.length);
      const tabs = onPage.map((feature) => feature.tab);
      if (onPage.length === 1) expect(tabs).toEqual([undefined]);
      else expect(new Set(tabs).size, item.id).toBe(onPage.length);
      for (const tab of tabs) if (onPage.length > 1) expect(tab, item.id).toBeTruthy();
    }
  });

  it('says of every tool what it does, what it takes and what there is to choose', () => {
    for (const feature of FEATURES) {
      for (const text of [feature.name, feature.summary, feature.takes, feature.options]) {
        expect(text.trim().length, feature.id).toBeGreaterThan(3);
      }
      // Sentences, so that they can be put one after another in a tour.
      for (const text of [feature.summary, feature.takes, feature.options, feature.needs]) {
        if (text !== undefined) expect(text, feature.id).toMatch(/[.)]$/);
      }
      expect(feature.where.startsWith(TOOL_NAV.find((i) => i.id === feature.page)!.label)).toBe(
        true,
      );
    }
    expect(() => featureOf('pdf-number')).not.toThrow();
  });

  it('has Help itself in the menu', () => {
    expect(APP_NAV.map((item) => item.id)).toContain('help');
  });
});

describe('searching the tools', () => {
  const ids = (query: string): string[] => searchFeatures(query).map((feature) => feature.id);

  it('lists everything when nothing is typed', () => {
    expect(ids('')).toHaveLength(FEATURES.length);
    expect(ids('   ')).toHaveLength(FEATURES.length);
  });

  it('finds a tool by what someone wants done, whatever the case', () => {
    expect(ids('password')).toEqual(expect.arrayContaining(['unlock', 'protect']));
    expect(ids('PAGE numbers')).toEqual(['pdf-number']);
    expect(ids('bates')).toEqual(['pdf-number']);
    expect(ids('author')).toEqual(['metadata']);
    expect(ids('txt')).toEqual(['extract-text']);
    expect(ids('ocr')).toEqual(expect.arrayContaining(['pdf-ocr', 'extract-text']));
    expect(ids('smaller pdf')).toContain('pdf-compress');
    expect(ids('mp3')).toEqual(['audio']);
  });

  it('needs every word typed, and finds nothing for nonsense', () => {
    expect(ids('password zip')).not.toContain('watermark');
    expect(ids('password qqqq')).toEqual([]);
    expect(ids('zzzz')).toEqual([]);
  });
});

describe('the steps of a tour', () => {
  const feature = featureOf('pdf-number');

  it('walks through the whole window when it is the full tour', () => {
    const steps = tourSteps(feature, 'full');
    expect(steps.map((step) => step.target)).toEqual([
      'header',
      'options',
      'output',
      'add',
      'list',
      'start',
      'restart',
    ]);
    expect(steps[0]!.title).toBe(feature.name);
    expect(steps[0]!.body).toContain(feature.summary);
    expect(steps[0]!.body).toContain(feature.takes);
    expect(steps[1]!.body).toBe(feature.options);
  });

  it('says only what is different about the tool when it is the brief one', () => {
    const steps = tourSteps(feature, 'brief');
    expect(steps.map((step) => step.target)).toEqual(['header', 'options']);
    expect(steps[1]!.body.startsWith(feature.options)).toBe(true);
    expect(steps[1]!.body).toContain('as in the other tools');
  });

  it('mentions what a tool needs that does not come with the app', () => {
    expect(tourSteps(featureOf('video'), 'full')[0]!.body).toContain('ffmpeg add-on');
  });
});

describe('whether a tour starts when a tool is opened', () => {
  const fresh = { wanted: null, running: false, autoTours: true, seen: [] as string[] };

  it('shows the full tour on the very first tool, and a brief one on later tools', () => {
    expect(tourToStart('images', fresh)).toEqual({ auto: true, length: 'full' });
    expect(tourToStart('unlock', { ...fresh, seen: ['images'] })).toEqual({
      auto: true,
      length: 'brief',
    });
  });

  it('shows a tool its tour only once', () => {
    expect(tourToStart('images', { ...fresh, seen: ['images'] })).toBeNull();
  });

  it('shows nothing by itself once tours are turned off', () => {
    expect(tourToStart('images', { ...fresh, autoTours: false })).toBeNull();
  });

  it('always shows the full tour that was asked for, even of a tool seen before', () => {
    const asked = { wanted: 'images' as const, running: false, autoTours: false, seen: ['images'] };
    expect(tourToStart('images', asked)).toEqual({ auto: false, length: 'full' });
  });

  it("does not start one tool's tour while another's is wanted or being shown", () => {
    expect(tourToStart('images', { ...fresh, wanted: 'unlock' })).toBeNull();
    expect(tourToStart('images', { ...fresh, running: true })).toBeNull();
  });
});

describe("where a tour's card goes", () => {
  const view = { width: 1000, height: 700 };
  const card = { width: 340, height: 180 };

  it('goes below what it points at, centred on it', () => {
    const target = { top: 50, left: 300, width: 400, height: 60 };
    expect(placeCard(target, card, view)).toEqual({ top: 50 + 60 + CARD_GAP, left: 330 });
  });

  it('goes above when there is no room below', () => {
    const target = { top: 640, left: 800, width: 150, height: 32 };
    const placed = placeCard(target, card, view);
    expect(placed.top).toBe(640 - CARD_GAP - card.height);
    // And never past the edge of the window.
    expect(placed.left).toBe(view.width - card.width - CARD_GAP);
  });

  it('lies over the lower part of something that fills the window', () => {
    const target = { top: 100, left: 0, width: 1000, height: 560 };
    const placed = placeCard(target, card, view);
    expect(placed.top).toBe(100 + 560 - card.height - CARD_GAP);
    expect(placed.top + card.height).toBeLessThanOrEqual(view.height - CARD_GAP);
  });

  it('stays inside the window at its left edge', () => {
    const target = { top: 50, left: 0, width: 80, height: 30 };
    expect(placeCard(target, card, view).left).toBe(CARD_GAP);
  });

  it('is in the middle of the window when there is nothing to point at', () => {
    expect(placeCard(null, card, view)).toEqual({ top: 260, left: 330 });
  });
});
