import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import {
  ADDON_IDS,
  type AddonActivity,
  type AddonId,
  type AddonResult,
  type AddonState,
  type InstalledAddon,
} from '@shared/addons';
import type { ExecOptions, ExecResult } from '../../engine/lib/exec';
import {
  ownHint,
  programFileName,
  type AddonDefinition,
  type AddonTarget,
  type ProgramSpec,
} from './definitions';
import { ArchiveError, extractArchive, safeRelativePath, type ArchiveProblem } from './extract';

/**
 * Installs, remembers and removes add-ons.
 *
 * An add-on gets onto the computer in one of three ways, and the first is the
 * only thing in the whole app that touches the network:
 *
 * - **download**: the pinned file is fetched, and accepted only if its
 *   SHA-256 equals the one that ships inside the app;
 * - **import**: an archive the user fetched themselves is unpacked. If it is
 *   the pinned file it counts as verified; if not, the user is asked first;
 * - **own**: a program the user already has is used where it is.
 *
 * Whichever way, the programs are run once ("what version are you?") before
 * the add-on is switched on, and the switch is a single folder rename, so an
 * install that fails or is cancelled leaves things exactly as they were.
 */

export interface AddonManagerDeps {
  /** The app's own folder for add-ons. Created if missing. */
  root: string;
  platform: NodeJS.Platform;
  definitions: Record<AddonId, AddonDefinition>;
  /** The pinned download of each add-on for this computer, if one is offered. */
  targets: Partial<Record<AddonId, AddonTarget | null>>;
  /** Fetches a pinned download. Only called between `openGate` and its close. */
  fetch(url: string, signal: AbortSignal): Promise<Response>;
  /** Lets requests out for the length of one download; the result shuts it again. */
  openGate(): () => void;
  run(file: string, args: readonly string[], options?: ExecOptions): Promise<ExecResult>;
  /** Folders to look in for a copy the user already has (the PATH). */
  searchDirs: readonly string[];
  onChange(state: AddonState): void;
  /** Asks whether to install an archive that is not the pinned file. */
  confirmUnverified(title: string): Promise<boolean>;
}

/** A failure with a sentence fit to show the user. */
export class AddonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AddonError';
  }
}

const StoredSchema = z.strictObject({
  source: z.enum(['download', 'import', 'own']),
  version: z.string().min(1).max(200),
  verified: z.boolean(),
  /** Folder under the add-ons root. Absent for the user's own copy. */
  dir: z
    .string()
    .regex(/^[\w.-]+$/)
    .optional(),
  /** Program → where it is: inside `dir`, or an absolute path for the user's own copy. */
  programs: z.record(z.string(), z.string().min(1).max(32_767)),
});
type Stored = z.infer<typeof StoredSchema>;

interface Slot {
  stored: Stored | null;
  activity: AddonActivity;
  error: string | null;
  /** Present while something is being done to this add-on. */
  controller: AbortController | null;
  foundAt: string | null;
}

const NOT_EXPECTED =
  'The downloaded file is not the one this app expects, so it was thrown away. Nothing was installed.';

const ARCHIVE_MESSAGE: Record<ArchiveProblem, string> = {
  'not-zip': 'That file is damaged, or is not a ZIP archive. Nothing was installed.',
  'unsafe-name':
    'That archive contains file names that are not safe to unpack. Nothing was installed.',
  'too-large': 'That archive is far larger than this add-on should be. Nothing was installed.',
  encrypted: 'That archive is password-protected. Nothing was installed.',
  links:
    'That archive contains links instead of files, which are not accepted. Nothing was installed.',
};

/** How long a program gets to say what version it is. */
const PROBE_TIMEOUT_MS = 20_000;
const PROGRESS_EVERY_MS = 100;

const token = (): string => randomBytes(6).toString('hex');
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const listOf = (names: string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

async function hashFile(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** A just-unpacked folder may briefly be held by a virus scanner on Windows. */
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

export class AddonManager {
  private readonly slots: Record<AddonId, Slot>;
  private lastProgress = 0;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly deps: AddonManagerDeps) {
    this.slots = Object.fromEntries(
      ADDON_IDS.map((id) => [
        id,
        { stored: null, activity: { phase: 'idle' }, error: null, controller: null, foundAt: null },
      ]),
    ) as Record<AddonId, Slot>;
  }

  // ── Start-up and queries ────────────────────────────────────────────────

  /** Reads what is installed and clears anything an interrupted install left behind. */
  async init(): Promise<void> {
    const { root } = this.deps;
    await mkdir(root, { recursive: true });
    await rm(this.tmpDir, { recursive: true, force: true }).catch(() => undefined);

    let raw: Record<string, unknown> = {};
    try {
      raw = JSON.parse(await readFile(this.stateFile, 'utf8')) as Record<string, unknown>;
    } catch {
      // Nothing installed yet, or the file is unreadable: start empty.
    }
    for (const id of ADDON_IDS) {
      const parsed = StoredSchema.safeParse(raw[id]);
      if (parsed.success && this.isIntact(id, parsed.data)) this.slots[id].stored = parsed.data;
      this.slots[id].foundAt = this.slots[id].stored ? null : this.findOwn(id);
    }

    // Folders of earlier installs that nothing refers to any more.
    const kept = new Set(ADDON_IDS.map((id) => this.slots[id].stored?.dir).filter(Boolean));
    const owned = new RegExp(`^(?:${ADDON_IDS.join('|')})-[0-9a-f]{12}$`);
    for (const name of await readdir(root).catch(() => [] as string[])) {
      if (owned.test(name) && !kept.has(name)) {
        await rm(join(root, name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  list(): AddonState[] {
    return ADDON_IDS.map((id) => this.stateOf(id));
  }

  /** Where each program of an installed add-on is, or null if it is not installed. */
  programsOf(id: AddonId): Record<string, string> | null {
    const stored = this.slots[id].stored;
    return stored ? this.resolvePrograms(stored) : null;
  }

  /** A path to show in the file manager for an installed add-on. */
  revealPathOf(id: AddonId): string | null {
    const programs = this.programsOf(id);
    const main = this.deps.definitions[id].programs[0]!.name;
    return programs?.[main] ?? null;
  }

  // ── Actions ─────────────────────────────────────────────────────────────

  /** Fetches the pinned build. The one action that uses the network. */
  download(id: AddonId): Promise<AddonResult> {
    return this.act(id, async (signal) => {
      const target = this.deps.targets[id];
      if (!target) throw new AddonError('No download is offered for this system.');
      const zip = join(await this.makeTmpDir(), `${id}-${token()}.zip`);
      try {
        await this.fetchTo(id, target, zip, signal);
        await this.install(id, zip, { source: 'download', verified: true }, signal);
      } finally {
        await rm(zip, { force: true }).catch(() => undefined);
      }
    });
  }

  /** Installs from an archive the user fetched themselves. The archive is left where it is. */
  importArchive(id: AddonId, zipPath: string): Promise<AddonResult> {
    return this.act(id, async (signal) => {
      this.setActivity(id, { phase: 'checking' });
      const target = this.deps.targets[id];
      const verified = target ? (await hashFile(zipPath, signal)) === target.sha256 : false;
      if (!verified) {
        const goAhead = await this.deps.confirmUnverified(this.deps.definitions[id].title);
        if (!goAhead) return { ok: false, cancelled: true };
      }
      await this.install(id, zipPath, { source: 'import', verified }, signal);
      return { ok: true };
    });
  }

  /** Uses a program the user already has, where it is. Nothing is copied. */
  useOwn(id: AddonId, mainProgramPath: string): Promise<AddonResult> {
    return this.act(id, async (signal) => {
      const { definitions, platform } = this.deps;
      const [main, ...others] = definitions[id].programs;
      const programs: Record<string, string> = { [main!.name]: mainProgramPath };
      for (const other of others) {
        const beside = join(dirname(mainProgramPath), programFileName(other.name, platform));
        if (!existsSync(beside)) {
          throw new AddonError(
            `${other.name} was not found next to it. ${listOf(definitions[id].programs.map((p) => p.name))} are needed, in the same folder.`,
          );
        }
        programs[other.name] = beside;
      }
      this.setActivity(id, { phase: 'testing' });
      const version = await this.probeAll(id, programs, signal, 'own');
      await this.replace(id, { source: 'own', verified: false, version, programs });
    });
  }

  /** Uses the copy found on this computer. */
  useFound(id: AddonId): Promise<AddonResult> {
    const found = this.findOwn(id);
    if (!found) {
      return Promise.resolve({
        ok: false,
        cancelled: false,
        error: 'It is no longer where it was found.',
      });
    }
    return this.useOwn(id, found);
  }

  remove(id: AddonId): Promise<AddonResult> {
    return this.act(id, async () => {
      const old = this.slots[id].stored;
      this.slots[id].stored = null;
      await this.save();
      if (old?.dir) {
        await rm(join(this.deps.root, old.dir), { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
      this.slots[id].foundAt = this.findOwn(id);
    });
  }

  /** Stops whatever is being done to an add-on; things are left as they were before. */
  cancel(id: AddonId): void {
    this.slots[id].controller?.abort();
  }

  /** Stops everything. Call before quitting. */
  async shutdown(): Promise<void> {
    for (const id of ADDON_IDS) this.cancel(id);
    await rm(this.tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }

  // ── The steps ───────────────────────────────────────────────────────────

  private async fetchTo(
    id: AddonId,
    target: AddonTarget,
    zip: string,
    signal: AbortSignal,
  ): Promise<void> {
    const host = new URL(target.url).host;
    const elsewhere = 'You can import the file instead.';
    this.setActivity(id, { phase: 'downloading', received: 0, total: target.bytes });

    const hash = createHash('sha256');
    let received = 0;
    const shut = this.deps.openGate();
    try {
      let response: Response;
      try {
        response = await this.deps.fetch(target.url, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        throw new AddonError(`Could not reach ${host}. Check the connection. ${elsewhere}`);
      }
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        throw new AddonError(
          response.status === 404
            ? `The download is not available right now (${host} answered 404). ${elsewhere}`
            : `The download failed (${host} answered ${response.status}). Try again later. ${elsewhere}`,
        );
      }

      const handle = await open(zip, 'wx');
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.length;
          // More than the pinned size can only be the wrong file: stop paying for it.
          if (received > target.bytes) throw new AddonError(NOT_EXPECTED);
          hash.update(value);
          for (let done = 0; done < value.length;) {
            done += (await handle.write(value, done, value.length - done, null)).bytesWritten;
          }
          this.setProgress(id, { phase: 'downloading', received, total: target.bytes });
        }
      } catch (error) {
        if (signal.aborted || error instanceof AddonError) throw error;
        throw new AddonError(`The download was interrupted. Try again. ${elsewhere}`);
      } finally {
        await reader.cancel().catch(() => undefined);
        await handle.close();
      }
    } finally {
      shut();
    }

    this.setActivity(id, { phase: 'checking' });
    if (received !== target.bytes || hash.digest('hex') !== target.sha256) {
      throw new AddonError(NOT_EXPECTED);
    }
  }

  /** Unpacks, finds the programs, runs each once, and only then switches the add-on on. */
  private async install(
    id: AddonId,
    zipPath: string,
    how: { source: 'download' | 'import'; verified: boolean },
    signal: AbortSignal,
  ): Promise<void> {
    const { root, platform, definitions } = this.deps;
    const staging = join(await this.makeTmpDir(), `${id}-${token()}`);
    try {
      this.setActivity(id, { phase: 'unpacking', fraction: 0 });
      let files: string[];
      try {
        const extracted = await extractArchive(zipPath, staging, signal, (fraction) =>
          this.setProgress(id, { phase: 'unpacking', fraction }),
        );
        files = extracted.files;
      } catch (error) {
        if (error instanceof ArchiveError) throw new AddonError(ARCHIVE_MESSAGE[error.problem]);
        throw error;
      }

      const programs = this.locate(id, files);
      if (!programs) {
        const names = listOf(definitions[id].programs.map((program) => program.name));
        throw new AddonError(`That archive does not contain ${names}. Nothing was installed.`);
      }
      if (platform !== 'win32') {
        for (const path of Object.values(programs)) await chmod(join(staging, path), 0o755);
      }

      this.setActivity(id, { phase: 'testing' });
      const absolute = Object.fromEntries(
        Object.entries(programs).map(([name, path]) => [name, join(staging, ...path.split('/'))]),
      );
      const version = await this.probeAll(id, absolute, signal, 'unpacked');

      const dir = `${id}-${token()}`;
      await renameWithRetry(staging, join(root, dir));
      await this.replace(id, { ...how, version, dir, programs });
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Finds the add-on's programs among unpacked files, wherever the archive
   * keeps them, as long as they sit together. The shallowest set wins.
   */
  private locate(id: AddonId, files: readonly string[]): Record<string, string> | null {
    const { definitions, platform } = this.deps;
    const same = (a: string, b: string): boolean =>
      platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    const folderOf = (path: string): string =>
      path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

    const [main, ...others] = definitions[id].programs;
    const mains = files
      .filter((path) => same(nameOf(path), programFileName(main!.name, platform)))
      .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));

    for (const candidate of mains) {
      const found: Record<string, string> = { [main!.name]: candidate };
      for (const other of others) {
        const wanted = programFileName(other.name, platform);
        const beside = files.find(
          (path) => folderOf(path) === folderOf(candidate) && same(nameOf(path), wanted),
        );
        if (beside) found[other.name] = beside;
      }
      if (Object.keys(found).length === definitions[id].programs.length) return found;
    }
    return null;
  }

  /** Runs every program once. Returns the main program's version. */
  private async probeAll(
    id: AddonId,
    programs: Record<string, string>,
    signal: AbortSignal,
    what: 'unpacked' | 'own',
  ): Promise<string> {
    let version = '';
    for (const [index, spec] of this.deps.definitions[id].programs.entries()) {
      const found = await this.probe(spec, programs[spec.name]!, signal, what);
      if (index === 0) version = found;
    }
    return version;
  }

  private async probe(
    spec: ProgramSpec,
    path: string,
    signal: AbortSignal,
    what: 'unpacked' | 'own',
  ): Promise<string> {
    const nothing = what === 'own' ? 'Nothing was changed.' : 'Nothing was installed.';
    let output: string;
    try {
      const result = await this.deps.run(path, spec.versionArgs, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]),
        maxOutputBytes: 64 * 1024,
      });
      output = `${result.stdout}\n${result.stderr}`;
    } catch (error) {
      if (signal.aborted) throw error;
      throw new AddonError(`${spec.name} could not be run on this computer. ${nothing}`);
    }
    const match = spec.versionPattern.exec(output);
    if (!match?.[1]) {
      throw new AddonError(
        what === 'own'
          ? `${basename(path)} did not answer the way ${spec.name} does. ${nothing}`
          : `The ${spec.name} in that archive did not answer the way ${spec.name} does. ${nothing}`,
      );
    }
    return match[1].slice(0, 80);
  }

  // ── State ───────────────────────────────────────────────────────────────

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

  private resolvePrograms(stored: Stored): Record<string, string> {
    return Object.fromEntries(
      Object.entries(stored.programs).map(([name, path]) => [
        name,
        stored.dir ? join(this.deps.root, stored.dir, ...path.split('/')) : path,
      ]),
    );
  }

  /** Whether what the state file describes is really there, and stays inside its folder. */
  private isIntact(id: AddonId, stored: Stored): boolean {
    const wanted = this.deps.definitions[id].programs.map((program) => program.name);
    if (!wanted.every((name) => typeof stored.programs[name] === 'string')) return false;
    if (stored.source !== 'own') {
      if (!stored.dir) return false;
      if (!Object.values(stored.programs).every((path) => safeRelativePath(path) === path)) {
        return false;
      }
    }
    return Object.values(this.resolvePrograms(stored)).every((path) => existsSync(path));
  }

  /** A complete copy of the add-on's programs in one of the search folders, if any. */
  private findOwn(id: AddonId): string | null {
    const { definitions, platform, searchDirs } = this.deps;
    const names = definitions[id].programs.map((program) =>
      programFileName(program.name, platform),
    );
    for (const dir of searchDirs) {
      if (dir === '' || !names.every((name) => existsSync(join(dir, name)))) continue;
      return join(dir, names[0]!);
    }
    return null;
  }

  private async replace(id: AddonId, next: Stored): Promise<void> {
    const old = this.slots[id].stored;
    this.slots[id].stored = next;
    this.slots[id].foundAt = null;
    await this.save();
    if (old?.dir && old.dir !== next.dir) {
      await rm(join(this.deps.root, old.dir), { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }

  private save(): Promise<void> {
    const snapshot: Record<string, Stored> = {};
    for (const id of ADDON_IDS) {
      const stored = this.slots[id].stored;
      if (stored) snapshot[id] = stored;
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

  private stateOf(id: AddonId): AddonState {
    const { definitions, targets, platform } = this.deps;
    const definition = definitions[id];
    const target = targets[id] ?? null;
    const slot = this.slots[id];
    let installed: InstalledAddon | null = null;
    if (slot.stored) {
      const main = this.resolvePrograms(slot.stored)[definition.programs[0]!.name]!;
      installed = {
        source: slot.stored.source,
        version: slot.stored.version,
        verified: slot.stored.verified,
        location: slot.stored.source === 'own' ? main : dirname(main),
      };
    }
    return {
      info: {
        id,
        title: definition.title,
        summary: definition.summary,
        usedBy: definition.usedBy,
        programs: definition.programs.map((program) => program.name),
        licence: definition.licence,
        licenceNote: definition.licenceNote,
        ownHint: ownHint(id, platform),
        download: target
          ? {
              version: target.version,
              host: new URL(target.url).host,
              fileName: target.file,
              bytes: target.bytes,
              sha256: target.sha256,
            }
          : null,
      },
      installed,
      activity: slot.activity,
      error: slot.error,
      foundAt: installed ? null : slot.foundAt,
    };
  }

  private emit(id: AddonId): void {
    this.deps.onChange(this.stateOf(id));
  }

  private setActivity(id: AddonId, activity: AddonActivity): void {
    this.slots[id].activity = activity;
    this.lastProgress = Date.now();
    this.emit(id);
  }

  /** Like `setActivity`, for the steady stream of progress: at most ten a second. */
  private setProgress(id: AddonId, activity: AddonActivity): void {
    this.slots[id].activity = activity;
    const now = Date.now();
    if (now - this.lastProgress < PROGRESS_EVERY_MS) return;
    this.lastProgress = now;
    this.emit(id);
  }

  /** Runs one action on an add-on: one at a time, cancellable, never throwing. */
  private async act(
    id: AddonId,
    work: (signal: AbortSignal) => Promise<AddonResult | void>,
  ): Promise<AddonResult> {
    const slot = this.slots[id];
    if (slot.controller) {
      return {
        ok: false,
        cancelled: false,
        error: 'Already working on this add-on. Wait for it to finish, or cancel it.',
      };
    }
    const controller = new AbortController();
    slot.controller = controller;
    slot.error = null;
    this.emit(id);
    try {
      return (await work(controller.signal)) ?? { ok: true };
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, cancelled: true };
      slot.error =
        error instanceof AddonError
          ? error.message
          : 'Something went wrong, and nothing was changed.';
      return { ok: false, cancelled: false, error: slot.error };
    } finally {
      slot.controller = null;
      slot.activity = { phase: 'idle' };
      this.emit(id);
    }
  }
}
