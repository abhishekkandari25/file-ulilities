import { z } from 'zod';
import { ADDON_IDS } from '@shared/addons';
import { DATA_PACK_IDS } from '@shared/data-packs';
import { LINK_KEYS } from '@shared/channels';
import { SORT_MODES } from '@shared/jobs';
import { MONITOR_LEVELS } from '@shared/monitor';
import { OutputRulesSchema } from '@shared/output-rules';
import { MAX_SECRET_LENGTH, MAX_SECRETS } from '@shared/secrets';
import { SettingsPatchSchema } from '@shared/settings';
import { TOOL_IDS } from '@shared/tools';
import { WatermarkOptionsSchema } from '@shared/tools/watermark';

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
  batchStart: z.tuple([toolId, z.unknown(), OutputRulesSchema, z.string().max(200).optional()]),
  job: z.tuple([toolId, id]),
  secretsSet: z.tuple([toolId, z.array(z.string().max(MAX_SECRET_LENGTH)).max(MAX_SECRETS)]),
  settingsSet: z.tuple([SettingsPatchSchema]),
  watermarkPreview: z.tuple([WatermarkOptionsSchema]),
  addon: z.tuple([z.enum(ADDON_IDS)]),
  dataPack: z.tuple([z.enum(DATA_PACK_IDS)]),
  /** An item of a data pack: a code, never a path (the manager checks it is one it knows). */
  dataItem: z.tuple([z.enum(DATA_PACK_IDS), z.string().regex(/^[a-z][a-z_]{1,23}$/)]),
  openLink: z.tuple([z.enum(LINK_KEYS)]),
  monitorWatch: z.tuple([z.enum(MONITOR_LEVELS)]),
} as const;
