import { z } from 'zod';
import { LINK_KEYS } from '@shared/channels';
import { SORT_MODES } from '@shared/jobs';
import { OutputRulesSchema } from '@shared/output-rules';
import { MAX_SECRET_LENGTH } from '@shared/secrets';
import { SettingsPatchSchema } from '@shared/settings';
import { TOOL_IDS } from '@shared/tools';

const toolId = z.enum(TOOL_IDS);
const id = z.string().min(1).max(64);
const path = z.string().min(1).max(32_767);

/** Argument tuples for every invokable channel. Nothing reaches a handler unparsed. */
export const Args = {
  none: z.tuple([]),
  tool: z.tuple([toolId]),
  queueAdd: z.tuple([toolId, z.array(path).max(10_000)]),
  ids: z.tuple([toolId, z.array(id).max(200_000)]),
  moveTo: z.tuple([toolId, id, z.number().int().min(0).max(1_000_000)]),
  sort: z.tuple([toolId, z.enum(SORT_MODES)]),
  batchStart: z.tuple([toolId, z.unknown(), OutputRulesSchema]),
  job: z.tuple([toolId, id]),
  // Length is checked again by the vault, which also explains a refusal.
  secretAdd: z.tuple([toolId, z.string().max(MAX_SECRET_LENGTH * 4)]),
  settingsSet: z.tuple([SettingsPatchSchema]),
  openLink: z.tuple([z.enum(LINK_KEYS)]),
} as const;
