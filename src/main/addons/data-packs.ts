import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { AddonResult } from '@shared/addons';
import {
  DATA_PACK_IDS,
  type DataImportResult,
  type DataItemActivity,
  type DataItemState,
  type DataItemUpdate,
  type DataPackId,
  type DataPackState,
  type InstalledDataItem,
} from '@shared/data-packs';
import {
  BUNDLED_LANGUAGE,
  LANGUAGE_CODE_PATTERN,
  languageName,
  ORIENTATION_DATA,
} from '@shared/ocr-languages';
import generated from './catalog.json';

/**
 * Installs, remembers and removes data add-ons: files a tool reads, offered
 * one by one from a pack (one file per OCR language). They are the same for
 * every system, so each has a single pinned download rather than one per
 * system, and nothing is unpacked or run to install one: the file is checked
 * and put in place.
 *
 * As with the program add-ons, an item gets onto the computer by download
 * (accepted only if its SHA-256 equals the one shipped inside the app) or by
 * importing a file the user fetched themselves (verified when it is the
 * pinned file; otherwise installed only when the user says so).
 */

export interface DataPackDefinition {
  title: string;
  licence: string;
  /** An item's file name is its code plus this. */
  extension: string;
  /** What an item imported under its own file name may be called. */
  codePattern: RegExp;
  nameOf(code: string): string;
  /** A first look at a file: could it be such data at all? */
  looksRight(head: Buffer, size: number): boolean;
  /** The largest file accepted. */
  maxBytes: number;
}

/**
 * Whether a file starts like Tesseract's language data: a count of parts,
 * then where each part starts (-1 for an absent one), every start inside the
 * file and in order.
 */
export function isTessdataHeader(head: Buffer, size: number): boolean {
  if (head.length < 4) return false;
  const parts = head.readInt32LE(0);
  const table = 4 + 8 * parts;
  if (parts < 1 || parts > 64 || head.length < table || table > size) return false;
  let previous = table - 1;
  let present = 0;
  for (let index = 0; index < parts; index += 1) {
    const start = Number(head.readBigInt64LE(4 + 8 * index));
    if (start === -1) continue;
    if (start <= previous || start >= size) return false;
    previous = start;
    present += 1;
  }
  return present > 0;
}

export const DATA_PACKS: Record<DataPackId, DataPackDefinition> = {
  tessdata: {
    title: 'Text recognition languages',
    licence: 'Apache License 2.0',
    extension: '.traineddata',
    codePattern: LANGUAGE_CODE_PATTERN,
    nameOf: (code) => (code === ORIENTATION_DATA ? 'Page orientation' : languageName(code)),
    looksRight: isTessdataHeader,
    // The largest "fast" file is 12 MB; Tesseract's "best" and older data run to about 50 MB.
    maxBytes: 100 * 1024 * 1024,
  },
};

// ── The pinned downloads ────────────────────────────────────────────────
//
// Data packs are pinned in the same catalogue as the program add-ons, written
// by `scripts/build-addon-mirror.mjs`: one entry per pack, one file per item.

const DataCatalogSchema = z.partialRecord(
  z.enum(DATA_PACK_IDS),
  z.strictObject({
    version: z.string().min(1).max(40),
    release: z.string().regex(/^[\w.-]+$/),
    files: z.record(
      z.string().regex(/^[a-z][a-z_]{1,23}$/),
      z.strictObject({
        file: z.string().regex(/^[\w.-]+$/),
        bytes: z.number().int().positive(),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    ),
  }),
);
export type DataCatalog = z.infer<typeof DataCatalogSchema>;

/** Throws at start-up if the generated file is malformed, rather than at download time. */
export const DATA_CATALOG: DataCatalog = DataCatalogSchema.parse(
  Object.fromEntries(
    Object.entries(generated).filter(([key]) => (DATA_PACK_IDS as readonly string[]).includes(key)),
  ),
);

// ── The manager ─────────────────────────────────────────────────────────

export interface DataPackManagerDeps {
  /** The app's own folder for data add-ons. Created if missing. */
  root: string;
  definitions: Record<DataPackId, DataPackDefinition>;
  catalog: DataCatalog;
  /** Where the releases named in the catalogue are, e.g. `https://github.com/<repo>/releases/download`. */
  mirror: string;
  /** What ships inside the app: pack → item → absolute path. */
  bundled: Partial<Record<DataPackId, Record<string, string>>>;
  /** Fetches a pinned download. Only called between `openGate` and its close. */
  fetch(url: string, signal: AbortSignal): Promise<Response>;
  /** Lets requests out for the length of one download; the result shuts it again. */
  openGate(): () => void;
  onChange(update: DataItemUpdate): void;
  /** Asks whether to install files that are not the pinned ones, by file name. */
  confirmUnverified(fileNames: string[]): Promise<boolean>;
}

const StoredItemSchema = z.strictObject({
  source: z.enum(['download', 'import']),
  verified: z.boolean(),
  bytes: z.number().int().positive(),
});
type StoredItem = z.infer<typeof StoredItemSchema>;
const StoredSchema = z.partialRecord(
  z.enum(DATA_PACK_IDS),
  z.record(z.string().regex(/^[a-z][a-z_]{1,23}$/), StoredItemSchema),
);

interface Slot {
  stored: StoredItem | null;
  activity: DataItemActivity;
  error: string | null;
  controller: AbortController | null;
}

class DataError extends Error {}

const NOT_EXPECTED =
  'The downloaded file is not the one this app expects, so it was thrown away. Nothing was installed.';
const ELSEWHERE = 'You can import the file instead.';
const PROGRESS_EVERY_MS = 100;
/** Enough of a file to read the table at its start. */
const HEAD_BYTES = 4 + 8 * 64;

const token = (): string => randomBytes(6).toString('hex');
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function hashFile(path: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, signal ? { signal } : {})) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

async function readHead(path: string): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** A file just written may briefly be held by a virus scanner on Windows. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 8 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error;
      await pause(250);
    }
  }
}

export class DataPackManager {
  private readonly slots = new Map<string, Slot>();
  private readonly lastProgress = new Map<string, number>();
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly deps: DataPackManagerDeps) {}

  // ── Start-up and queries ────────────────────────────────────────────────

  /** Reads what is installed, and clears anything an interrupted install left behind. */
  async init(): Promise<void> {
    const { root } = this.deps;
    await mkdir(root, { recursive: true });
    await rm(this.tmpDir, { recursive: true, force: true }).catch(() => undefined);
    let raw: unknown = {};
    try {
      raw = JSON.parse(await readFile(this.stateFile, 'utf8'));
    } catch {
      // Nothing installed yet, or the file is unreadable: start empty.
    }
    const parsed = StoredSchema.safeParse(raw);
    for (const pack of DATA_PACK_IDS) {
      const kept = new Set<string>();
      for (const [code, stored] of Object.entries((parsed.success && parsed.data[pack]) || {})) {
        const size = await stat(this.pathOf(pack, code))
          .then((info) => (info.isFile() ? info.size : -1))
          .catch(() => -1);
        if (size !== stored.bytes || !this.isItemCode(pack, code)) continue;
        this.slot(pack, code).stored = stored;
        kept.add(this.fileNameOf(pack, code));
      }
      // Files that nothing refers to: an install that stopped half-way.
      for (const name of await readdir(this.packDir(pack)).catch(() => [] as string[])) {
        if (!kept.has(name)) {
          await rm(join(this.packDir(pack), name), { force: true, recursive: true }).catch(
            () => undefined,
          );
        }
      }
    }
  }

  list(): DataPackState[] {
    return DATA_PACK_IDS.map((pack) => this.packState(pack));
  }

  /** Every installed item of a pack, including what ships with the app: item → absolute path. */
  filesOf(pack: DataPackId): Record<string, string> {
    const files: Record<string, string> = { ...this.deps.bundled[pack] };
    for (const [key, slot] of this.slots) {
      const [owner, code] = key.split('/') as [DataPackId, string];
      if (owner === pack && slot.stored) files[code] = this.pathOf(pack, code);
    }
    return files;
  }

  // ── Actions ─────────────────────────────────────────────────────────────

  /** Fetches the pinned file of one item. The one action here that uses the network. */
  download(pack: DataPackId, code: string): Promise<AddonResult> {
    return this.act(pack, code, async (signal) => {
      const pinned = this.deps.catalog[pack]?.files[code];
      const release = this.deps.catalog[pack]?.release;
      if (!pinned || !release) throw new DataError('No download is offered for this.');
      const url = `${this.deps.mirror}/${release}/${pinned.file}`;
      const host = new URL(url).host;
      const tmp = join(await this.makeTmpDir(), `${code}-${token()}`);
      try {
        this.setActivity(pack, code, { phase: 'downloading', received: 0, total: pinned.bytes });
        const hash = createHash('sha256');
        let received = 0;
        const shut = this.deps.openGate();
        try {
          let response: Response;
          try {
            response = await this.deps.fetch(url, signal);
          } catch (error) {
            if (signal.aborted) throw error;
            throw new DataError(`Could not reach ${host}. Check the connection. ${ELSEWHERE}`);
          }
          if (!response.ok || !response.body) {
            void response.body?.cancel().catch(() => undefined);
            throw new DataError(
              response.status === 404
                ? `The download is not available right now (${host} answered 404). ${ELSEWHERE}`
                : `The download failed (${host} answered ${response.status}). Try again later. ${ELSEWHERE}`,
            );
          }
          const handle = await open(tmp, 'wx');
          const reader = response.body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              received += value.length;
              // More than the pinned size can only be the wrong file: stop paying for it.
              if (received > pinned.bytes) throw new DataError(NOT_EXPECTED);
              hash.update(value);
              for (let written = 0; written < value.length;) {
                written += (await handle.write(value, written, value.length - written, null))
                  .bytesWritten;
              }
              this.setProgress(pack, code, {
                phase: 'downloading',
                received,
                total: pinned.bytes,
              });
            }
          } catch (error) {
            if (signal.aborted || error instanceof DataError) throw error;
            throw new DataError(`The download was interrupted. Try again. ${ELSEWHERE}`);
          } finally {
            await reader.cancel().catch(() => undefined);
            await handle.close();
          }
        } finally {
          shut();
        }
        this.setActivity(pack, code, { phase: 'checking' });
        if (received !== pinned.bytes || hash.digest('hex') !== pinned.sha256) {
          throw new DataError(NOT_EXPECTED);
        }
        await this.place(pack, code, tmp, { source: 'download', verified: true, bytes: received });
      } finally {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
    });
  }

  /**
   * Installs files the user fetched themselves; they are left where they
   * are. Each is recognised by its fingerprint, else by its file name, and
   * one that is not the pinned file is installed only if the user says so.
   * Files that cannot be used are reported one by one; the rest are installed.
   */
  async importFiles(pack: DataPackId, paths: readonly string[]): Promise<DataImportResult> {
    const definition = this.deps.definitions[pack];
    const pinned = this.deps.catalog[pack]?.files ?? {};
    const bundled = this.deps.bundled[pack] ?? {};
    const problems: string[] = [];
    const chosen = new Map<string, { path: string; sha256: string; verified: boolean }>();

    for (const path of paths) {
      const name = basename(path);
      try {
        const info = await stat(path);
        if (!info.isFile()) {
          problems.push(`${name} is not a file.`);
          continue;
        }
        if (info.size > definition.maxBytes) {
          problems.push(`${name} is far larger than such a file should be.`);
          continue;
        }
        const sha256 = await hashFile(path);
        const match = Object.entries(pinned).find(([, item]) => item.sha256 === sha256)?.[0];
        const lower = name.toLowerCase();
        const byName = lower.endsWith(definition.extension)
          ? lower.slice(0, -definition.extension.length)
          : null;
        const named =
          byName !== null && (pinned[byName] || definition.codePattern.test(byName))
            ? byName
            : null;
        const code = match ?? named;
        if (code === null) {
          problems.push(
            `${name} is not a file this app recognises. Its name must be the language’s code, such as deu${definition.extension}.`,
          );
          continue;
        }
        if (bundled[code]) {
          problems.push(
            `${definition.nameOf(code)} comes with the app already, so ${name} is not needed.`,
          );
          continue;
        }
        if (!definition.looksRight(await readHead(path), info.size)) {
          problems.push(`${name} is damaged, or is not Tesseract language data.`);
          continue;
        }
        if (this.slot(pack, code).controller) {
          problems.push(`${definition.nameOf(code)} is being installed already.`);
          continue;
        }
        const earlier = chosen.get(code);
        if (earlier && (earlier.verified || !match)) {
          problems.push(
            `${name} was left out: another file for ${definition.nameOf(code)} was chosen.`,
          );
          continue;
        }
        chosen.set(code, { path, sha256, verified: match !== undefined });
      } catch {
        problems.push(`${name} could not be read.`);
      }
    }

    const unverified = [...chosen.values()].filter((item) => !item.verified);
    if (unverified.length > 0) {
      const goAhead = await this.deps.confirmUnverified(
        unverified.map((item) => basename(item.path)),
      );
      if (!goAhead) {
        if (unverified.length === chosen.size && problems.length === 0) {
          return { ok: false, cancelled: true };
        }
        for (const [code, item] of chosen) {
          if (item.verified) continue;
          chosen.delete(code);
          problems.push(`${basename(item.path)} was not installed.`);
        }
      }
    }

    const installed: string[] = [];
    for (const [code, item] of chosen) {
      const result = await this.act(pack, code, async (signal) => {
        this.setActivity(pack, code, { phase: 'checking' });
        const tmp = join(await this.makeTmpDir(), `${code}-${token()}`);
        try {
          await copyFile(item.path, tmp);
          // The copy is what gets used: it must still be the file that was checked.
          if ((await hashFile(tmp, signal)) !== item.sha256) {
            throw new DataError(`${basename(item.path)} changed while it was being installed.`);
          }
          const { size } = await stat(tmp);
          await this.place(pack, code, tmp, {
            source: 'import',
            verified: item.verified,
            bytes: size,
          });
        } finally {
          await rm(tmp, { force: true }).catch(() => undefined);
        }
      });
      if (result.ok) installed.push(code);
      else if (!result.cancelled) problems.push(result.error);
    }
    return { ok: true, installed, problems };
  }

  remove(pack: DataPackId, code: string): Promise<AddonResult> {
    return this.act(pack, code, async () => {
      const slot = this.slot(pack, code);
      if (!slot.stored) return;
      slot.stored = null;
      await this.save();
      await rm(this.pathOf(pack, code), { force: true }).catch(() => undefined);
    });
  }

  /** Stops a download or import of one item; things are left as they were. */
  cancel(pack: DataPackId, code: string): void {
    this.slots.get(`${pack}/${code}`)?.controller?.abort();
  }

  /** Stops everything. Call before quitting. */
  async shutdown(): Promise<void> {
    for (const slot of this.slots.values()) slot.controller?.abort();
    await rm(this.tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }

  // ── Steps and state ─────────────────────────────────────────────────────

  private get stateFile(): string {
    return join(this.deps.root, 'state.json');
  }

  private get tmpDir(): string {
    return join(this.deps.root, 'tmp');
  }

  private async makeTmpDir(): Promise<string> {
    await mkdir(this.tmpDir, { recursive: true });
    return this.tmpDir;
  }

  private packDir(pack: DataPackId): string {
    return join(this.deps.root, pack);
  }

  private fileNameOf(pack: DataPackId, code: string): string {
    return `${code}${this.deps.definitions[pack].extension}`;
  }

  private pathOf(pack: DataPackId, code: string): string {
    return join(this.packDir(pack), this.fileNameOf(pack, code));
  }

  /** Whether a code names an item of the pack that may be installed (never what ships with the app). */
  private isItemCode(pack: DataPackId, code: string): boolean {
    if (this.deps.bundled[pack]?.[code]) return false;
    return (
      this.deps.catalog[pack]?.files[code] !== undefined ||
      this.deps.definitions[pack].codePattern.test(code)
    );
  }

  /** Puts a checked file in place and records it: the last step of every install. */
  private async place(
    pack: DataPackId,
    code: string,
    tmp: string,
    stored: StoredItem,
  ): Promise<void> {
    await mkdir(this.packDir(pack), { recursive: true });
    await renameWithRetry(tmp, this.pathOf(pack, code));
    this.slot(pack, code).stored = stored;
    await this.save();
  }

  private slot(pack: DataPackId, code: string): Slot {
    const key = `${pack}/${code}`;
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { stored: null, activity: { phase: 'idle' }, error: null, controller: null };
      this.slots.set(key, slot);
    }
    return slot;
  }

  private save(): Promise<void> {
    const snapshot: Partial<Record<DataPackId, Record<string, StoredItem>>> = {};
    for (const [key, slot] of this.slots) {
      if (!slot.stored) continue;
      const [pack, code] = key.split('/') as [DataPackId, string];
      (snapshot[pack] ??= {})[code] = slot.stored;
    }
    const json = JSON.stringify(snapshot, null, 2);
    const write = async (): Promise<void> => {
      const tmp = `${this.stateFile}.tmp`;
      await writeFile(tmp, json, 'utf8');
      await rename(tmp, this.stateFile);
    };
    this.saving = this.saving.then(write, write);
    return this.saving;
  }

  private itemState(pack: DataPackId, code: string): DataItemState {
    const definition = this.deps.definitions[pack];
    const pinned = this.deps.catalog[pack]?.files[code];
    const slot = this.slots.get(`${pack}/${code}`);
    const bundledPath = this.deps.bundled[pack]?.[code];
    let installed: InstalledDataItem | null = null;
    if (bundledPath) installed = { source: 'bundled', verified: true, bytes: 0 };
    else if (slot?.stored) installed = { ...slot.stored };
    return {
      code,
      name: definition.nameOf(code),
      download: pinned && !bundledPath ? { bytes: pinned.bytes, sha256: pinned.sha256 } : null,
      installed,
      activity: slot?.activity ?? { phase: 'idle' },
      error: slot?.error ?? null,
    };
  }

  private packState(pack: DataPackId): DataPackState {
    const definition = this.deps.definitions[pack];
    const entry = this.deps.catalog[pack];
    const bundled = Object.keys(this.deps.bundled[pack] ?? {});
    const others = new Set(Object.keys(entry?.files ?? {}));
    for (const [key, slot] of this.slots) {
      const [owner, code] = key.split('/') as [DataPackId, string];
      if (owner === pack && slot.stored) others.add(code);
    }
    for (const code of bundled) others.delete(code);
    const byName = [...others].sort((a, b) =>
      definition.nameOf(a).localeCompare(definition.nameOf(b), 'en'),
    );
    return {
      id: pack,
      version: entry?.version ?? null,
      host: entry ? new URL(`${this.deps.mirror}/${entry.release}/x`).host : null,
      licence: definition.licence,
      items: [...bundled.sort(), ...byName].map((code) => this.itemState(pack, code)),
    };
  }

  private emit(pack: DataPackId, code: string): void {
    this.deps.onChange({ pack, item: this.itemState(pack, code) });
  }

  private setActivity(pack: DataPackId, code: string, activity: DataItemActivity): void {
    this.slot(pack, code).activity = activity;
    this.lastProgress.set(`${pack}/${code}`, Date.now());
    this.emit(pack, code);
  }

  /** Like `setActivity`, for the steady stream of progress: at most ten a second per item. */
  private setProgress(pack: DataPackId, code: string, activity: DataItemActivity): void {
    this.slot(pack, code).activity = activity;
    const key = `${pack}/${code}`;
    const now = Date.now();
    if (now - (this.lastProgress.get(key) ?? 0) < PROGRESS_EVERY_MS) return;
    this.lastProgress.set(key, now);
    this.emit(pack, code);
  }

  /** Runs one action on an item: one at a time, cancellable, never throwing. */
  private async act(
    pack: DataPackId,
    code: string,
    work: (signal: AbortSignal) => Promise<void>,
  ): Promise<AddonResult> {
    if (!this.isItemCode(pack, code)) {
      return { ok: false, cancelled: false, error: 'That cannot be installed or removed.' };
    }
    const slot = this.slot(pack, code);
    if (slot.controller) {
      return {
        ok: false,
        cancelled: false,
        error: 'Already working on this. Wait for it to finish, or cancel it.',
      };
    }
    const controller = new AbortController();
    slot.controller = controller;
    slot.error = null;
    this.emit(pack, code);
    try {
      await work(controller.signal);
      return { ok: true };
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, cancelled: true };
      slot.error =
        error instanceof DataError
          ? error.message
          : 'Something went wrong, and nothing was changed.';
      return { ok: false, cancelled: false, error: slot.error };
    } finally {
      slot.controller = null;
      slot.activity = { phase: 'idle' };
      this.emit(pack, code);
    }
  }
}

/** The one item of a pack that ships with the app, where it is in this build. */
export const BUNDLED_TESSDATA_FILE = `${BUNDLED_LANGUAGE}.traineddata`;
