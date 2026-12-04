import { useCallback, useMemo } from 'react';
import { create } from 'zustand';
import type { OutputRules } from '@shared/output-rules';
import { DEFAULT_SETTINGS, type Settings, type SettingsPatch } from '@shared/settings';
import type { ToolManifest } from '@shared/tools';

interface SettingsStore {
  settings: Settings;
  loaded: boolean;
  load(): Promise<void>;
  /** Applies locally at once and saves shortly after, so typing stays smooth. */
  update(patch: SettingsPatch): void;
}

const SAVE_DELAY_MS = 300;
let pending: SettingsPatch = {};
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Sends the changes still waiting for the timer, and waits until the main
 * process has them: closing the window must not lose a change made in its
 * last moments, which an asynchronous call might not deliver in time.
 */
function flushPending(): void {
  clearTimeout(timer);
  timer = undefined;
  if (Object.keys(pending).length === 0) return;
  const toSave = pending;
  pending = {};
  window.api.settings.flush(toSave);
}

window.addEventListener('beforeunload', flushPending);

function merge(base: Settings, patch: SettingsPatch): Settings {
  return {
    ...base,
    ...patch,
    toolOptions: { ...base.toolOptions, ...patch.toolOptions },
  };
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,

  load: async () => {
    set({ settings: await window.api.settings.get(), loaded: true });
  },

  update: (patch) => {
    set((state) => ({ settings: merge(state.settings, patch) }));
    pending = {
      ...pending,
      ...patch,
      toolOptions: { ...pending.toolOptions, ...patch.toolOptions },
    };
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const toSave = pending;
      pending = {};
      void window.api.settings.set(toSave);
    }, SAVE_DELAY_MS);
  },
}));

/** A tool's last-used options, falling back to its defaults when missing or outdated. */
export function useToolOptions<O>(tool: ToolManifest<O>): [O, (next: O) => void] {
  const stored = useSettingsStore((state) => state.settings.toolOptions[tool.id]);
  const options = useMemo(() => {
    const parsed = tool.optionsSchema.safeParse(stored);
    return parsed.success ? parsed.data : tool.defaults;
  }, [stored, tool]);
  const setOptions = useCallback(
    (next: O) => useSettingsStore.getState().update({ toolOptions: { [tool.id]: next } }),
    [tool.id],
  );
  return [options, setOptions];
}

export function useOutputRules(): [OutputRules, (patch: Partial<OutputRules>) => void] {
  const rules = useSettingsStore((state) => state.settings.outputRules);
  const setRules = useCallback((patch: Partial<OutputRules>) => {
    const store = useSettingsStore.getState();
    store.update({ outputRules: { ...store.settings.outputRules, ...patch } });
  }, []);
  return [rules, setRules];
}
