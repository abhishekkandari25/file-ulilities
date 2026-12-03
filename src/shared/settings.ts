import { z } from 'zod';
import { DEFAULT_OUTPUT_RULES, OutputRulesSchema } from './output-rules';

/**
 * Persisted preferences. Deliberately contains no file history, no queue
 * contents and no secrets — only how the user likes the tools configured.
 */
export const SettingsSchema = z.strictObject({
  theme: z.enum(['system', 'light', 'dark']),
  outputRules: OutputRulesSchema,
  /** Last-used options per tool id; validated against the tool's schema on use. */
  toolOptions: z.record(z.string(), z.unknown()),
});

export type Settings = z.infer<typeof SettingsSchema>;

export const SettingsPatchSchema = SettingsSchema.partial();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  outputRules: DEFAULT_OUTPUT_RULES,
  toolOptions: {},
};
