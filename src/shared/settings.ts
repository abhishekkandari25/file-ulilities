import { z } from 'zod';
import { DEFAULT_OUTPUT_RULES, OutputRulesSchema } from './output-rules';

/**
 * Persisted preferences. Deliberately contains no file history, no queue
 * contents and no secrets — only how the user likes the tools configured, the
 * one folder the file pickers open in, and which tours have been shown.
 */
export const SettingsSchema = z.strictObject({
  theme: z.enum(['system', 'light', 'dark']),
  outputRules: OutputRulesSchema,
  /** Last-used options per tool id; validated against the tool's schema on use. */
  toolOptions: z.record(z.string(), z.unknown()),
  /**
   * The folder the last Add files or Add folder picker ended in, so the next
   * one opens there. Written by the main process only.
   */
  lastFolder: z.string().max(4096).nullable(),
  /** Whether a tool's tour starts by itself the first time the tool is opened. */
  autoTours: z.boolean(),
  /** The tours already shown, by tool id, so that each starts by itself only once. */
  toursSeen: z.array(z.string().max(64)).max(200),
});

export type Settings = z.infer<typeof SettingsSchema>;

/** What the window may change. Where the pickers open is not among it. */
export const SettingsPatchSchema = SettingsSchema.omit({ lastFolder: true }).partial();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  outputRules: DEFAULT_OUTPUT_RULES,
  toolOptions: {},
  lastFolder: null,
  autoTours: true,
  toursSeen: [],
};
