import { create } from 'zustand';
import type { AddonId, AddonState } from '@shared/addons';

interface AddonsStore {
  /** In the order the main process lists them. */
  order: AddonId[];
  states: Partial<Record<AddonId, AddonState>>;
  apply(state: AddonState): void;
  load(): Promise<void>;
}

/** A mirror of what the main process knows about add-ons; never a source of truth. */
export const useAddonsStore = create<AddonsStore>((set) => ({
  order: [],
  states: {},

  apply: (state) =>
    set((current) => ({
      order: current.order.includes(state.info.id)
        ? current.order
        : [...current.order, state.info.id],
      states: { ...current.states, [state.info.id]: state },
    })),

  load: async () => {
    const list = await window.api.addons.list();
    set({
      order: list.map((state) => state.info.id),
      states: Object.fromEntries(list.map((state) => [state.info.id, state])),
    });
  },
}));

/** Subscribes to main-process pushes and loads the current state. Call once. */
export async function connectAddonsStore(): Promise<void> {
  const store = useAddonsStore.getState();
  window.api.on.addonState(store.apply);
  await store.load();
}
