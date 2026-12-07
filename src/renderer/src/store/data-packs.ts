import { useMemo } from 'react';
import { create } from 'zustand';
import type { DataItemState, DataItemUpdate, DataPackId, DataPackState } from '@shared/data-packs';
import { ORIENTATION_DATA } from '@shared/ocr-languages';

interface DataPacksStore {
  /** False until the first list has arrived; nothing is "missing" before then. */
  loaded: boolean;
  packs: Partial<Record<DataPackId, DataPackState>>;
  apply(update: DataItemUpdate): void;
  load(): Promise<void>;
}

/** A mirror of what the main process knows about data add-ons; never a source of truth. */
export const useDataPacksStore = create<DataPacksStore>((set) => ({
  loaded: false,
  packs: {},

  apply: ({ pack, item }) =>
    set((current) => {
      const state = current.packs[pack];
      if (!state) return current;
      const at = state.items.findIndex((known) => known.code === item.code);
      const items =
        at === -1
          ? [...state.items, item]
          : state.items.map((known, i) => (i === at ? item : known));
      return { packs: { ...current.packs, [pack]: { ...state, items } } };
    }),

  load: async () => {
    const list = await window.api.addons.data.list();
    set({ loaded: true, packs: Object.fromEntries(list.map((pack) => [pack.id, pack])) });
  },
}));

/** Subscribes to main-process pushes and loads the current state. Call once. */
export async function connectDataPacksStore(): Promise<void> {
  const store = useDataPacksStore.getState();
  window.api.on.dataItem(store.apply);
  await store.load();
}

export interface OcrData {
  /** False until the main process has said what is installed. */
  loaded: boolean;
  /** Languages that can be read now, English first, then by name. */
  installed: DataItemState[];
  /** True when the file that turns pages the right way up is installed. */
  orientation: boolean;
}

/** What text recognition can use on this computer right now. */
export function useOcrData(): OcrData {
  const loaded = useDataPacksStore((state) => state.loaded);
  const pack = useDataPacksStore((state) => state.packs.tessdata);
  return useMemo(() => {
    const items = pack?.items ?? [];
    return {
      loaded,
      installed: items.filter((item) => item.installed && item.code !== ORIENTATION_DATA),
      orientation: items.some((item) => item.code === ORIENTATION_DATA && item.installed),
    };
  }, [loaded, pack]);
}
