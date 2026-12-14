import type { ToolId } from '@shared/tools';
import type { Feature } from './features';

/** What a step points at: the value of an element's `data-tour` attribute. */
export type TourTarget = 'header' | 'options' | 'output' | 'add' | 'list' | 'start' | 'restart';

export interface TourStep {
  target: TourTarget;
  title: string;
  body: string;
}

/**
 * `full` walks through the whole window. `brief` is for a tool opened for the
 * first time by someone who has seen another tool's tour: only what is
 * different about this one.
 */
export type TourLength = 'full' | 'brief';

/** The steps that are the same in every tool, since every tool has the same window. */
const COMMON: readonly TourStep[] = [
  {
    target: 'output',
    title: 'Where the copies go',
    body: 'Copies are saved in a subfolder next to the originals, unless you choose another place here. The originals are never changed.',
  },
  {
    target: 'add',
    title: 'Add your files',
    body: 'Use these buttons, or drop files and folders anywhere in the window. Folders are searched all the way down.',
  },
  {
    target: 'list',
    title: 'The list',
    body: 'Every file gets a row. While the tool works, the row shows how far along it is; afterwards it says what happened, and why when a file was left out.',
  },
  {
    target: 'start',
    title: 'Start',
    body: 'This button starts the work on everything in the list. The line beside it says what to do next whenever something needs you.',
  },
  {
    target: 'restart',
    title: 'See this again',
    body: 'This button shows the tour of the tool you are on, whenever you want it. The Help page, on the left, lists every tool.',
  },
];

export function tourSteps(feature: Feature, length: TourLength): TourStep[] {
  const intro: TourStep = {
    target: 'header',
    title: feature.name,
    body: [feature.summary, `It takes: ${feature.takes}`, feature.needs].filter(Boolean).join(' '),
  };
  const options: TourStep = {
    target: 'options',
    title: 'What there is to choose',
    body:
      length === 'brief'
        ? `${feature.options} The rest works as in the other tools: add files, then press the button at the bottom right.`
        : feature.options,
  };
  return length === 'brief' ? [intro, options] : [intro, options, ...COMMON];
}

/**
 * What decides whether a tool's tour starts now that the tool is on the
 * screen: one asked for from the Help page always does; otherwise the first
 * visit does, unless tours have been turned off.
 */
export function tourToStart(
  id: ToolId,
  state: { wanted: ToolId | null; running: boolean; autoTours: boolean; seen: readonly string[] },
): { auto: boolean; length: TourLength } | null {
  if (state.wanted === id) return { auto: false, length: 'full' };
  // Another tool's tour was asked for, or one is being shown: not now.
  if (state.wanted !== null || state.running) return null;
  if (!state.autoTours || state.seen.includes(id)) return null;
  // The first tour ever shows the whole window; later ones only what differs.
  return { auto: true, length: state.seen.length === 0 ? 'full' : 'brief' };
}

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Space kept between the card and what it points at, and the window's edges. */
export const CARD_GAP = 12;

/**
 * Where the tour's card goes: below what it points at, above it when there is
 * no room below, and otherwise over its lower part. Never outside the window.
 * With nothing to point at, the middle of the window.
 */
export function placeCard(
  target: Box | null,
  card: { width: number; height: number },
  view: { width: number; height: number },
): { top: number; left: number } {
  const clamp = (value: number, max: number): number =>
    Math.max(CARD_GAP, Math.min(value, max - CARD_GAP));
  const maxLeft = view.width - card.width;
  const maxTop = view.height - card.height;
  if (!target) {
    return { top: clamp(maxTop / 2, maxTop), left: clamp(maxLeft / 2, maxLeft) };
  }
  const below = target.top + target.height + CARD_GAP;
  const above = target.top - CARD_GAP - card.height;
  const top =
    below + card.height + CARD_GAP <= view.height
      ? below
      : above >= CARD_GAP
        ? above
        : target.top + target.height - card.height - CARD_GAP;
  const left = target.left + target.width / 2 - card.width / 2;
  return { top: clamp(top, maxTop), left: clamp(left, maxLeft) };
}
