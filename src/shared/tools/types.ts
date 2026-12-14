import type { z } from 'zod';
import type { AddonId } from '../addons';
import type { DataPackId } from '../data-packs';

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
  'pdf-to-images',
  'office-to-pdf',
  'video',
  'video-join',
  'archive-create',
  'archive-extract',
  'audio',
  'spreadsheets',
  'pdf-ocr',
  'extract-text',
  'metadata',
  'pdf-number',
] as const;
export type ToolId = (typeof TOOL_IDS)[number];

/** Input extensions a tool takes (lower-case, with the dot), or `any` for every file. */
export type Accepts = readonly string[] | 'any';

/** Whether a tool takes a file with this extension (with the dot, any case). */
export function acceptsExtension(accepts: Accepts, ext: string): boolean {
  return accepts === 'any' || accepts.includes(ext.toLowerCase());
}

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
  /** Accepted input extensions, lower-case, with the leading dot; `any` for every file. */
  accepts: Accepts;
  optionsSchema: z.ZodType<O>;
  defaults: O;
  presets: readonly Preset<O>[];
  /** Extension (with dot) of the file written for an input with `inputExt`. */
  outputExt(inputExt: string, options: O): string;
  /**
   * `folder`: each input becomes a folder of files (a PDF split into parts),
   * named like a file would be, with `outputExt` returning ''. Unset: a file.
   * `file-or-folder`: a file, or a folder named like it without its extension,
   * whichever the processor finds it has to write (one page, or several); both
   * names are kept free, and a folder's path comes back in the outcome.
   */
  outputKind?(options: O): 'file' | 'folder' | 'file-or-folder';
  /**
   * Per-file tools only: the output's name for an input of this file name,
   * without extension, when it is not simply the input's own name without its
   * extension ("photos.tar.gz" gives "photos", not "photos.tar").
   */
  outputStem?(fileName: string): string;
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
  /**
   * Data add-ons the tool reads (see `shared/data-packs.ts`): where each
   * installed file is, with what ships in the app, travels with every task.
   */
  usesData?: readonly DataPackId[];
  /** Whether the tool takes session-only passwords (see `shared/secrets.ts`). */
  usesSecrets?: boolean;
  /**
   * At most this many of the tool's files are worked on at once, for tools
   * whose engine already uses every core on one file. Other tools still run
   * beside it. Unset: as many as there are workers.
   */
  maxConcurrent?: number;
  /**
   * A resource this tool shares with other tools, which only one task at a
   * time may use across all the tools that name it: a video encode already
   * takes every core, so a conversion and a join at once would only both
   * finish later. The others wait, and say why. When the slot frees, the tool
   * that has waited longest gets it, so the tools take turns task by task
   * rather than one finishing its whole batch first. Unset: shares nothing.
   */
  sharesSlot?: SharedSlot;
  /**
   * What a tool waiting for the shared slot calls this one while it holds it,
   * as in "Waiting for the join to finish". Unset: the tool's title.
   */
  slotHolderName?: string;
}

/** Resources tools can share (see `ToolManifest.sharesSlot`). */
export type SharedSlot = 'video-encode';
