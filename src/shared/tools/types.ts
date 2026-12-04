import type { z } from 'zod';
import type { AddonId } from '../addons';

/** Every tool that has a processor. Add an id here when a new tool is registered. */
export const TOOL_IDS = [
  'images',
  'images-to-pdf',
  'unlock',
  'protect',
  'watermark',
  'pdf-compress',
  'pdf-merge',
  'pdf-pages',
  'video',
] as const;
export type ToolId = (typeof TOOL_IDS)[number];

export interface Preset<O> {
  id: string;
  label: string;
  description: string;
  options: O;
}

/**
 * Everything the queue, IPC layer and UI shell need to know about a tool.
 * Adding a tool means: one manifest (here), one options panel (renderer),
 * one processor (engine) — the queue and IPC code stay untouched.
 */
export interface ToolManifest<O> {
  id: ToolId;
  title: string;
  /** `per-file`: one output per input. `aggregate`: all inputs produce one output. */
  mode: 'per-file' | 'aggregate';
  /** Accepted input extensions, lower-case, with the leading dot. */
  accepts: readonly string[];
  optionsSchema: z.ZodType<O>;
  defaults: O;
  presets: readonly Preset<O>[];
  /** Extension (with dot) of the file written for an input with `inputExt`. */
  outputExt(inputExt: string, options: O): string;
  /**
   * `folder`: each input becomes a folder of files (a PDF split into parts),
   * named like a file would be, with `outputExt` returning ''. Unset: a file.
   */
  outputKind?(options: O): 'file' | 'folder';
  /** Aggregate tools only: name of the single output file, without extension. */
  outputBaseName?(options: O): string;
  /**
   * A reason these (schema-valid) options cannot be run, or null. Shown next
   * to the Start button and enforced again in the main process.
   */
  validate?(options: O): string | null;
  /** Add-ons that must be installed before this tool can run (later phases). */
  requires?: readonly string[];
  /**
   * Add-ons the tool runs for some of its files when they are installed, and
   * does without otherwise. Where each one is travels with every task.
   */
  usesAddons?: readonly AddonId[];
  /** Whether the tool takes session-only passwords (see `shared/secrets.ts`). */
  usesSecrets?: boolean;
  /**
   * At most this many of the tool's files are worked on at once, for tools
   * whose engine already uses every core on one file. Other tools still run
   * beside it. Unset: as many as there are workers.
   */
  maxConcurrent?: number;
}
