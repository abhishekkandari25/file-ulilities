import { useEffect } from 'react';
import { create } from 'zustand';
import type { ToolId } from '@shared/tools';
import { useSettingsStore } from '../store/settings';
import { featureOf } from './features';
import { tourSteps, tourToStart, type TourLength, type TourStep } from './tours';

interface ActiveTour {
  id: ToolId;
  steps: TourStep[];
  index: number;
  /** True when it started by itself, on the first visit to the tool. */
  auto: boolean;
}

interface TourStore {
  active: ActiveTour | null;
  /**
   * A tour asked for from another page (Help). It starts once its tool is on
   * the screen, since a tour points at things that have to be there.
   */
  wanted: ToolId | null;
  want(id: ToolId | null): void;
  start(id: ToolId, how?: { auto?: boolean; length?: TourLength }): void;
  /** One step on (1) or back (-1). A step on from the last one ends the tour. */
  go(delta: 1 | -1): void;
  stop(): void;
}

export const useTourStore = create<TourStore>((set) => ({
  active: null,
  wanted: null,

  want: (id) => set({ wanted: id }),

  start: (id, how = {}) =>
    set({
      wanted: null,
      active: {
        id,
        steps: tourSteps(featureOf(id), how.length ?? 'full'),
        index: 0,
        auto: how.auto ?? false,
      },
    }),

  go: (delta) =>
    set(({ active }) => {
      if (!active) return {};
      const index = active.index + delta;
      if (index >= active.steps.length) return { active: null };
      return { active: { ...active, index: Math.max(0, index) } };
    }),

  stop: () => set({ active: null }),
}));

/** Remembers that a tool's tour has been shown, so that it does not start by itself again. */
function markSeen(id: ToolId): void {
  const { settings, update } = useSettingsStore.getState();
  if (!settings.toursSeen.includes(id)) update({ toursSeen: [...settings.toursSeen, id] });
}

/**
 * Called by the header of the tool on the screen. Starts the tool's tour when
 * one is due, and returns the way to start it by hand.
 */
export function useTour(id: ToolId | undefined): () => void {
  useEffect(() => {
    if (!id) return;
    const tours = useTourStore.getState();
    const { autoTours, toursSeen } = useSettingsStore.getState().settings;
    const due = tourToStart(id, {
      wanted: tours.wanted,
      running: tours.active !== null,
      autoTours,
      seen: toursSeen,
    });
    if (!due) return;
    tours.start(id, due);
    markSeen(id);
  }, [id]);

  return () => {
    if (!id) return;
    useTourStore.getState().start(id);
    markSeen(id);
  };
}
