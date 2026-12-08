import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { configure, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADDON_IDS, type AddonState } from '@shared/addons';
import { binFolderName } from '@shared/platform';
import { exec } from '../src/engine/lib/exec';
import {
  ADDONS,
  CATALOG,
  fileNameOf,
  isOlderVersion,
  ownHint,
  programFileName,
  targetFor,
  type AddonDefinition,
  type AddonTarget,
} from '../src/main/addons/definitions';
import { ArchiveError, extractArchive, LIMITS, safeRelativePath } from '../src/main/addons/extract';
import { AddonManager, type AddonManagerDeps } from '../src/main/addons/manager';
import { DownloadGate, isMirrorUrl } from '../src/main/addons/net-gate';
import { Args } from '../src/main/ipc/schemas';
import { TEST_BIN_DIR } from './helpers/context';

// The Add-On Manager: the one place the app goes online, and the one place it
// unpacks and runs files that did not ship with it.

configure({ useWebWorkers: false });

let dir: string;
let count = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-addons-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

interface ZipPart {
  name: string;
  data: Uint8Array | string;
  password?: string;
  /** Unix mode, to forge things like symbolic links. */
  mode?: number;
}

async function zipOf(parts: ZipPart[]): Promise<Buffer> {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  for (const part of parts) {
    const data = typeof part.data === 'string' ? new TextEncoder().encode(part.data) : part.data;
    await writer.add(part.name, new Uint8ArrayReader(data), {
      password: part.password,
      ...(part.mode === undefined
        ? {}
        : { msDosCompatible: false, externalFileAttributes: (part.mode << 16) >>> 0 }),
    });
  }
  return Buffer.from(await writer.close());
}

async function fresh(name: string): Promise<string> {
  count += 1;
  const path = join(dir, `${count}-${name}`);
  await mkdir(path, { recursive: true });
  return path;
}

async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walk(path)).map((inner) => `${entry.name}/${inner}`));
    } else {
      out.push(entry.name);
    }
  }
  return out.sort();
}

describe('the gate to the network', () => {
  it('lets a download reach GitHub and the hosts it serves files from', () => {
    for (const url of [
      'https://github.com/owner/repo/releases/download/tag/file.zip',
      'https://objects.githubusercontent.com/github-production-release-asset/1/2?sig=x',
      'https://release-assets.githubusercontent.com/github-production-release-asset/1/2',
      'https://GitHub.com/owner/repo/releases/download/tag/file.zip',
    ]) {
      expect(isMirrorUrl(url), url).toBe(true);
    }
  });

  it('refuses everything else, however close it looks', () => {
    for (const url of [
      'http://github.com/owner/repo/releases/download/tag/file.zip',
      'https://github.com.evil.example/file.zip',
      'https://evilgithub.com/file.zip',
      'https://githubusercontent.com.evil.example/file.zip',
      'https://notgithubusercontent.com/file.zip',
      'https://user:secret@github.com/file.zip',
      'https://github.com:8443/file.zip',
      'https://example.com/?next=https://github.com/',
      'ftp://github.com/file.zip',
      'file:///C:/Windows/system32/calc.exe',
      'not a url',
      '',
    ]) {
      expect(isMirrorUrl(url), url).toBe(false);
    }
  });

  it('accepts a stand-in mirror only at exactly the address named', () => {
    const standIn = 'http://127.0.0.1:5123';
    expect(isMirrorUrl('http://127.0.0.1:5123/tag/file.zip', standIn)).toBe(true);
    expect(isMirrorUrl('http://127.0.0.1:5124/tag/file.zip', standIn)).toBe(false);
    expect(isMirrorUrl('http://localhost:5123/tag/file.zip', standIn)).toBe(false);
    // And not at all unless one was named.
    expect(isMirrorUrl('http://127.0.0.1:5123/tag/file.zip')).toBe(false);
  });

  it('is shut unless a download is in progress', () => {
    const gate = new DownloadGate();
    const url = 'https://github.com/owner/repo/releases/download/tag/file.zip';
    expect(gate.allows(url)).toBe(false);

    const first = gate.enter();
    expect(gate.allows(url)).toBe(true);
    expect(gate.allows('https://example.com/')).toBe(false);

    const second = gate.enter();
    first();
    first(); // leaving twice counts once
    expect(gate.allows(url)).toBe(true);
    second();
    expect(gate.allows(url)).toBe(false);
    expect(gate.isOpen).toBe(false);
  });
});

describe('names inside an archive', () => {
  it('accepts ordinary relative paths', () => {
    expect(safeRelativePath('bin/ffmpeg.exe')).toBe('bin/ffmpeg.exe');
    expect(safeRelativePath('ffmpeg-9.1\\bin\\avcodec-63.dll')).toBe(
      'ffmpeg-9.1/bin/avcodec-63.dll',
    );
    expect(safeRelativePath('docs/')).toBe('docs');
    expect(safeRelativePath('LICENSE.txt')).toBe('LICENSE.txt');
  });

  it('refuses anything that could land outside the folder or be read differently', () => {
    for (const name of [
      '../evil.exe',
      'bin/../../evil.exe',
      'bin\\..\\..\\evil.exe',
      '/etc/passwd',
      'C:/Windows/evil.exe',
      'C:\\Windows\\evil.exe',
      'c:evil.exe',
      '',
      '/',
      'bin//ffmpeg.exe',
      'bin/./ffmpeg.exe',
      'bin/ffmpeg.exe ',
      'bin/ffmpeg.exe.',
      'bin/nul',
      'bin/CON.txt',
      'bin/com1',
      'bin/ffmpeg.exe:stream',
      'bin/ff\u0000mpeg.exe',
      'bin/ff\nmpeg.exe',
    ]) {
      expect(safeRelativePath(name), JSON.stringify(name)).toBeNull();
    }
  });
});

describe('unpacking an archive', () => {
  const unpack = async (
    bytes: Uint8Array,
  ): Promise<{ dest: string; outside: string; error: unknown; files: string[] }> => {
    const outside = await fresh('unpack');
    const zip = join(outside, 'in.zip');
    const dest = join(outside, 'inner', 'dest');
    await writeFile(zip, bytes);
    let error: unknown;
    let files: string[] = [];
    try {
      files = (await extractArchive(zip, dest, new AbortController().signal)).files;
    } catch (caught) {
      error = caught;
    }
    return { dest, outside, error, files };
  };

  it('writes every file where its name says, and reports them', async () => {
    const { dest, error, files } = await unpack(
      await zipOf([
        { name: 'top/bin/tool.exe', data: 'program' },
        { name: 'top/bin/lib.dll', data: new Uint8Array(70_000).fill(9) },
        { name: 'top/LICENSE.txt', data: 'licence' },
      ]),
    );
    expect(error).toBeUndefined();
    expect(files.sort()).toEqual(['top/LICENSE.txt', 'top/bin/lib.dll', 'top/bin/tool.exe']);
    expect(await walk(dest)).toEqual(['top/LICENSE.txt', 'top/bin/lib.dll', 'top/bin/tool.exe']);
    expect(await readFile(join(dest, 'top', 'bin', 'tool.exe'), 'utf8')).toBe('program');
    expect((await stat(join(dest, 'top', 'bin', 'lib.dll'))).size).toBe(70_000);
  });

  it.each([
    ['a name that climbs out', '../../escaped.txt'],
    ['an absolute name', '/escaped.txt'],
    ['a drive letter', 'C:/escaped.txt'],
  ])('refuses %s, and writes nothing at all', async (_what, name) => {
    const { dest, outside, error } = await unpack(
      await zipOf([
        { name: 'ok.txt', data: 'fine' },
        { name, data: 'gotcha' },
      ]),
    );
    expect(error).toBeInstanceOf(ArchiveError);
    expect((error as ArchiveError).problem).toBe('unsafe-name');
    // Checked before anything is written: not even the harmless file is there.
    expect(existsSync(dest)).toBe(false);
    expect(await walk(outside)).toEqual(['in.zip']);
  });

  it('refuses two names that are the same file on Windows and macOS', async () => {
    const { error } = await unpack(
      await zipOf([
        { name: 'bin/Tool.exe', data: 'a' },
        { name: 'bin/tool.exe', data: 'b' },
      ]),
    );
    expect((error as ArchiveError).problem).toBe('unsafe-name');
  });

  it('refuses a symbolic link', async () => {
    const { error, dest } = await unpack(
      await zipOf([{ name: 'bin/tool', data: '/etc/passwd', mode: 0o120777 }]),
    );
    expect((error as ArchiveError).problem).toBe('links');
    expect(existsSync(dest)).toBe(false);
  });

  it('refuses a password-protected archive', async () => {
    const { error } = await unpack(await zipOf([{ name: 'a.txt', data: 'x', password: 'pw' }]));
    expect((error as ArchiveError).problem).toBe('encrypted');
  });

  it('refuses a file that is not a ZIP archive', async () => {
    const { error } = await unpack(Buffer.from('MZ this is a program, not an archive'.repeat(50)));
    expect((error as ArchiveError).problem).toBe('not-zip');
  });

  it('refuses an archive with an absurd number of files', async () => {
    const before = LIMITS.entries;
    LIMITS.entries = 3;
    try {
      const parts = Array.from({ length: 4 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }));
      const { error } = await unpack(await zipOf(parts));
      expect((error as ArchiveError).problem).toBe('too-large');
    } finally {
      LIMITS.entries = before;
    }
  });

  it('refuses an archive that would unpack to an absurd size', async () => {
    const before = LIMITS.bytes;
    LIMITS.bytes = 1000;
    try {
      const { error, dest } = await unpack(
        await zipOf([{ name: 'big.bin', data: new Uint8Array(5000) }]),
      );
      expect((error as ArchiveError).problem).toBe('too-large');
      expect(existsSync(dest)).toBe(false);
    } finally {
      LIMITS.bytes = before;
    }
  });
});

// ── The whole pipeline, with a real program ────────────────────────────────
//
// The bundled qpdf stands in for an add-on: it is small, really runs, and says
// its version. Two copies under two names play the add-on's two programs.

const exe = (name: string): string => programFileName(name, process.platform);
const STAND_IN_DIR = join(TEST_BIN_DIR, 'qpdf');

const STAND_IN: AddonDefinition = {
  ...ADDONS.ffmpeg,
  title: 'Stand-in add-on',
  programs: [
    { name: 'qpdf', versionArgs: ['--version'], versionPattern: /^qpdf version (\S+)/m },
    // qpdf introduces itself by the name it was started under, which suits
    // this well: like ffmpeg and ffprobe, each program has its own answer.
    { name: 'qpdf2', versionArgs: ['--version'], versionPattern: /^qpdf2 version (\S+)/m },
  ],
  // Asked nothing beyond its version, and looked for nowhere but where a test says.
  features: undefined,
  knownDirs: undefined,
};

/**
 * The stand-in, asked what it can do. qpdf answers `--version` twice over;
 * that both answers reach `parse`, in order, is what is checked.
 */
const ASKED: string[][] = [];
const FEATURED: AddonDefinition = {
  ...STAND_IN,
  features: {
    queries: [['--version'], ['--version']],
    parse: (outputs) => {
      ASKED.push([...outputs]);
      return outputs.length === 2 && outputs.every((o) => /^qpdf version /m.test(o))
        ? ['libx264', 'aac']
        : null;
    },
    asks: ['libx264', 'libx265', 'aac'],
  },
};

/** The stand-in as an archive: every file of the qpdf folder, under `top`. */
async function standInArchive(top = 'stand-in-1.0'): Promise<Buffer> {
  const parts: ZipPart[] = [];
  for (const path of await walk(STAND_IN_DIR)) {
    const data = await readFile(join(STAND_IN_DIR, path));
    parts.push({ name: `${top}/${path}`, data });
    if (path === `bin/${exe('qpdf')}`) parts.push({ name: `${top}/bin/${exe('qpdf2')}`, data });
  }
  return zipOf(parts);
}

interface Rig {
  manager: AddonManager;
  root: string;
  states: AddonState[];
  /** Which steps the add-on went through, in order, without repeats. */
  phases(): string[];
  gate: { opened: number; open: number };
  confirm: { asked: number; answer: boolean };
  fetched: string[];
  /** Every program the manager ran. */
  ran: string[];
}

function bodyOf(bytes: Uint8Array, chunk = 64 * 1024): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) controller.close();
      else controller.enqueue(bytes.subarray(at, (at += chunk)));
    },
  });
}

async function rig(
  options: {
    root?: string;
    target?: AddonTarget | null;
    fetch?: AddonManagerDeps['fetch'];
    definition?: AddonDefinition;
    searchDirs?: string[];
  } = {},
): Promise<Rig> {
  const root = options.root ?? join(await fresh('root'), 'addons');
  const states: AddonState[] = [];
  const gate = { opened: 0, open: 0 };
  const confirm = { asked: 0, answer: false };
  const fetched: string[] = [];
  const ran: string[] = [];
  const manager = new AddonManager({
    root,
    platform: process.platform,
    definitions: { ...ADDONS, ffmpeg: options.definition ?? STAND_IN },
    targets: { ffmpeg: options.target ?? null },
    fetch: (url, signal) => {
      fetched.push(url);
      if (gate.open === 0) throw new Error('the manager fetched with the gate shut');
      if (!options.fetch) throw new Error('no network in this test');
      return options.fetch(url, signal);
    },
    openGate: () => {
      gate.opened += 1;
      gate.open += 1;
      return () => {
        gate.open -= 1;
      };
    },
    run: (file, args, runOptions) => {
      ran.push(file);
      return exec(file, args, runOptions);
    },
    searchDirs: options.searchDirs ?? [],
    onChange: (state) => states.push(state),
    confirmUnverified: async () => {
      confirm.asked += 1;
      return confirm.answer;
    },
  });
  await manager.init();
  return {
    manager,
    root,
    states,
    phases: () =>
      states
        .map((s) => s.activity.phase)
        .filter((phase, i, all) => i === 0 || phase !== all[i - 1]),
    gate,
    confirm,
    fetched,
    ran,
  };
}

const targetOf = (bytes: Uint8Array): AddonTarget => ({
  version: '1.0',
  url: 'https://github.com/owner/repo/releases/download/addons-1/stand-in.zip',
  file: 'stand-in.zip',
  bytes: bytes.length,
  sha256: sha(bytes),
});

const only = (r: Rig): AddonState => r.manager.list()[0]!;

/** Nothing half-done is left in the add-ons folder. */
async function leftovers(root: string): Promise<string[]> {
  const names = await readdir(root).catch(() => [] as string[]);
  const inTmp = await readdir(join(root, 'tmp')).catch(() => [] as string[]);
  return [
    ...names.filter((n) => n !== 'tmp' && n !== 'state.json'),
    ...inTmp.map((n) => `tmp/${n}`),
  ];
}

describe('installing by download', () => {
  let archive: Buffer;
  beforeAll(async () => {
    archive = await standInArchive();
  });

  it('fetches, checks the fingerprint, unpacks, runs it, and only then switches it on', async () => {
    const target = targetOf(archive);
    const r = await rig({ target, fetch: async () => new Response(bodyOf(archive)) });
    expect(only(r)).toMatchObject({ installed: null, activity: { phase: 'idle' } });
    expect(only(r).info.download).toEqual({
      version: '1.0',
      host: 'github.com',
      fileName: 'stand-in.zip',
      bytes: archive.length,
      sha256: target.sha256,
    });

    expect(await r.manager.download('ffmpeg')).toEqual({ ok: true });

    expect(r.fetched).toEqual([target.url]);
    expect(r.phases()).toEqual(['idle', 'downloading', 'checking', 'unpacking', 'testing', 'idle']);
    expect(r.gate).toEqual({ opened: 1, open: 0 });

    const state = only(r);
    expect(state.installed).toMatchObject({ source: 'download', verified: true });
    expect(state.installed!.version).toMatch(/^\d+\.\d+/);
    expect(state.error).toBeNull();

    const programs = r.manager.programsOf('ffmpeg')!;
    expect(Object.keys(programs).sort()).toEqual(['qpdf', 'qpdf2']);
    for (const path of Object.values(programs)) {
      expect(path.startsWith(r.root), path).toBe(true);
      expect(existsSync(path), path).toBe(true);
    }
    // The download itself is not kept, and nothing is left half-done.
    const left = await leftovers(r.root);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/^ffmpeg-[0-9a-f]{12}$/);
  });

  it('throws away a file whose fingerprint is wrong, without unpacking or running it', async () => {
    const tampered = Buffer.from(archive);
    const middle = tampered.length >> 1; // same size, one byte different
    tampered.writeUInt8(tampered.readUInt8(middle) ^ 0xff, middle);
    const r = await rig({
      target: targetOf(archive),
      fetch: async () => new Response(bodyOf(tampered)),
    });

    const result = await r.manager.download('ffmpeg');
    expect(result).toEqual({
      ok: false,
      cancelled: false,
      error:
        'The downloaded file is not the one this app expects, so it was thrown away. Nothing was installed.',
    });
    expect(r.phases()).toEqual(['idle', 'downloading', 'checking', 'idle']);
    expect(r.ran).toEqual([]);
    expect(only(r)).toMatchObject({
      installed: null,
      error: result.ok ? null : expect.any(String),
    });
    expect(r.manager.programsOf('ffmpeg')).toBeNull();
    expect(await leftovers(r.root)).toEqual([]);
    expect(r.gate.open).toBe(0);
  });

  it('stops as soon as a download runs past the size it should be', async () => {
    let served = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        served += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
    const small = { ...targetOf(archive), bytes: 200_000 };
    const r = await rig({ target: small, fetch: async () => new Response(endless) });
    const result = await r.manager.download('ffmpeg');
    expect(result).toMatchObject({ ok: false, cancelled: false });
    // It did not keep reading: a handful of chunks, not megabytes.
    expect(served).toBeLessThan(20);
    expect(await leftovers(r.root)).toEqual([]);
  });

  it('says so plainly when the file is not there, or the network is', async () => {
    const missing = await rig({
      target: targetOf(archive),
      fetch: async () => new Response('Not Found', { status: 404 }),
    });
    expect(await missing.manager.download('ffmpeg')).toEqual({
      ok: false,
      cancelled: false,
      error:
        'The download is not available right now (github.com answered 404). You can import the file instead.',
    });

    const offline = await rig({
      target: targetOf(archive),
      fetch: async () => {
        throw new TypeError('net::ERR_INTERNET_DISCONNECTED');
      },
    });
    const result = await offline.manager.download('ffmpeg');
    expect(result).toEqual({
      ok: false,
      cancelled: false,
      error: 'Could not reach github.com. Check the connection. You can import the file instead.',
    });
    expect(offline.gate).toEqual({ opened: 1, open: 0 });
    expect(await leftovers(offline.root)).toEqual([]);
  });

  it('can be cancelled part-way, leaving nothing behind', async () => {
    let cancelNow: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      cancelNow = resolve;
    });
    const r = await rig({
      target: targetOf(archive),
      fetch: async (_url, signal) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(archive.subarray(0, 1000));
              cancelNow();
              // Then nothing more arrives, until the app gives up.
              signal.addEventListener('abort', () => controller.error(signal.reason));
            },
          }),
        ),
    });
    const running = r.manager.download('ffmpeg');
    await started;
    r.manager.cancel('ffmpeg');
    expect(await running).toEqual({ ok: false, cancelled: true });
    expect(only(r)).toMatchObject({ installed: null, error: null, activity: { phase: 'idle' } });
    expect(await leftovers(r.root)).toEqual([]);
    expect(r.gate.open).toBe(0);
  });

  it('does one thing at a time to an add-on', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const r = await rig({
      target: targetOf(archive),
      fetch: async () => {
        await held;
        return new Response(bodyOf(archive));
      },
    });
    const first = r.manager.download('ffmpeg');
    expect(await r.manager.download('ffmpeg')).toMatchObject({
      ok: false,
      cancelled: false,
      error: expect.stringContaining('Already working'),
    });
    release();
    expect(await first).toEqual({ ok: true });
  });

  it('offers no download where none is pinned', async () => {
    const r = await rig({ target: null });
    expect(only(r).info.download).toBeNull();
    expect(await r.manager.download('ffmpeg')).toMatchObject({ ok: false, cancelled: false });
    expect(r.fetched).toEqual([]);
    expect(r.gate.opened).toBe(0);
  });
});

describe('installing from a file', () => {
  let archive: Buffer;
  let archivePath: string;
  beforeAll(async () => {
    archive = await standInArchive('some-other-layout/deeper');
    archivePath = join(await fresh('import'), 'picked.zip');
    await writeFile(archivePath, archive);
  });

  it('counts the pinned file as verified, without asking', async () => {
    const r = await rig({ target: targetOf(archive) });
    expect(await r.manager.importArchive('ffmpeg', archivePath)).toEqual({ ok: true });
    expect(r.confirm.asked).toBe(0);
    expect(only(r).installed).toMatchObject({ source: 'import', verified: true });
    // Never touches the network, and leaves the user's file alone.
    expect(r.fetched).toEqual([]);
    expect(r.gate.opened).toBe(0);
    expect(sha(await readFile(archivePath))).toBe(sha(archive));
  });

  it('asks before installing any other file, and takes no for an answer', async () => {
    const other = { ...targetOf(archive), sha256: 'a'.repeat(64) };
    const r = await rig({ target: other });
    expect(await r.manager.importArchive('ffmpeg', archivePath)).toEqual({
      ok: false,
      cancelled: true,
    });
    expect(r.confirm.asked).toBe(1);
    expect(only(r).installed).toBeNull();
    expect(await leftovers(r.root)).toEqual([]);
  });

  it('installs it as unverified when the user says yes', async () => {
    const r = await rig({ target: null });
    r.confirm.answer = true;
    expect(await r.manager.importArchive('ffmpeg', archivePath)).toEqual({ ok: true });
    expect(r.confirm.asked).toBe(1);
    expect(only(r).installed).toMatchObject({ source: 'import', verified: false });
  });

  it('refuses an archive that does not hold the programs', async () => {
    const path = join(await fresh('import'), 'photos.zip');
    await writeFile(path, await zipOf([{ name: 'holiday/readme.txt', data: 'not an add-on' }]));
    const r = await rig();
    r.confirm.answer = true;
    expect(await r.manager.importArchive('ffmpeg', path)).toEqual({
      ok: false,
      cancelled: false,
      error: 'That archive does not contain qpdf and qpdf2. Nothing was installed.',
    });
    expect(await leftovers(r.root)).toEqual([]);
  });

  it('refuses programs that have the right names but are something else', async () => {
    // The archive is fine and its programs run, but they are not what this
    // add-on is supposed to be.
    const pretending: AddonDefinition = {
      ...STAND_IN,
      programs: STAND_IN.programs.map((program) => ({
        ...program,
        versionPattern: /^ffmpeg version (\S+)/m,
      })),
    };
    const r = await rig({ definition: pretending });
    r.confirm.answer = true;
    expect(await r.manager.importArchive('ffmpeg', archivePath)).toEqual({
      ok: false,
      cancelled: false,
      error: 'The qpdf in that archive did not answer the way qpdf does. Nothing was installed.',
    });
    expect(only(r).installed).toBeNull();
    expect(await leftovers(r.root)).toEqual([]);
  });

  it('refuses an unsafe archive with a sentence, not a stack trace', async () => {
    const path = join(await fresh('import'), 'evil.zip');
    await writeFile(path, await zipOf([{ name: '../../evil.exe', data: 'x' }]));
    const r = await rig();
    r.confirm.answer = true;
    expect(await r.manager.importArchive('ffmpeg', path)).toEqual({
      ok: false,
      cancelled: false,
      error: 'That archive contains file names that are not safe to unpack. Nothing was installed.',
    });
  });

  it('replaces an earlier install and deletes its folder', async () => {
    const r = await rig({ target: targetOf(archive) });
    await r.manager.importArchive('ffmpeg', archivePath);
    const first = dirname(dirname(r.manager.programsOf('ffmpeg')!.qpdf!));
    await r.manager.importArchive('ffmpeg', archivePath);
    const left = await leftovers(r.root);
    expect(left).toHaveLength(1);
    expect(existsSync(first)).toBe(false);
  });
});

describe('using a copy the user already has', () => {
  /** A folder that looks like the user's own install: both programs side by side. */
  async function ownInstall(): Promise<string> {
    const home = await fresh('own');
    for (const path of await walk(STAND_IN_DIR)) {
      await mkdir(dirname(join(home, path)), { recursive: true });
      const data = await readFile(join(STAND_IN_DIR, path));
      await writeFile(join(home, path), data, { mode: 0o755 });
      if (path === `bin/${exe('qpdf')}`) {
        await writeFile(join(home, 'bin', exe('qpdf2')), data, { mode: 0o755 });
      }
    }
    return join(home, 'bin');
  }

  it('remembers where it is, copies nothing, and never deletes it', async () => {
    const bin = await ownInstall();
    const r = await rig();
    expect(await r.manager.useOwn('ffmpeg', join(bin, exe('qpdf')))).toEqual({ ok: true });
    expect(only(r).installed).toMatchObject({
      source: 'own',
      verified: false,
      location: join(bin, exe('qpdf')),
    });
    expect(r.manager.programsOf('ffmpeg')).toEqual({
      qpdf: join(bin, exe('qpdf')),
      qpdf2: join(bin, exe('qpdf2')),
    });
    expect(await leftovers(r.root)).toEqual([]);

    expect(await r.manager.remove('ffmpeg')).toEqual({ ok: true });
    expect(only(r).installed).toBeNull();
    // "Stop using it" forgets the copy; the copy itself is the user's.
    expect(existsSync(join(bin, exe('qpdf')))).toBe(true);
    expect(existsSync(join(bin, exe('qpdf2')))).toBe(true);
  });

  it('needs every program, side by side', async () => {
    const bin = await ownInstall();
    await rm(join(bin, exe('qpdf2')));
    const r = await rig();
    expect(await r.manager.useOwn('ffmpeg', join(bin, exe('qpdf')))).toEqual({
      ok: false,
      cancelled: false,
      error: 'qpdf2 was not found next to it. qpdf and qpdf2 are needed, in the same folder.',
    });
    expect(only(r).installed).toBeNull();
  });

  it('notices a copy on the PATH, offers it, and runs it only when chosen', async () => {
    const bin = await ownInstall();
    const r = await rig({ searchDirs: ['', join(dir, 'nowhere'), bin] });
    expect(only(r).foundAt).toBe(join(bin, exe('qpdf')));
    expect(only(r).installed).toBeNull();
    // Finding it is a look at the folder. Nothing has been run.
    expect(r.ran).toEqual([]);

    expect(await r.manager.useFound('ffmpeg')).toEqual({ ok: true });
    expect(r.ran).toEqual([join(bin, exe('qpdf')), join(bin, exe('qpdf2'))]);
    expect(only(r)).toMatchObject({ installed: { source: 'own' }, foundAt: null });
  });

  it('refuses a copy older than the add-on allows, and says which version is needed', async () => {
    const bin = await ownInstall();
    const r = await rig({ definition: { ...STAND_IN, minVersion: '999.1' } });
    const result = await r.manager.useOwn('ffmpeg', join(bin, exe('qpdf')));
    expect(result).toMatchObject({ ok: false, cancelled: false });
    expect(result.ok === false && !result.cancelled && result.error).toMatch(
      /^qpdf \S+ is too old to be used safely: version 999\.1 or newer is needed\. Nothing was changed\.$/,
    );
    expect(only(r).installed).toBeNull();

    // The same copy passes a floor it reaches.
    const lenient = await rig({ definition: { ...STAND_IN, minVersion: '1.0' } });
    expect(await lenient.manager.useOwn('ffmpeg', join(bin, exe('qpdf')))).toEqual({ ok: true });
  });

  describe('checked again at start-up', () => {
    const floor = (minVersion: string): AddonDefinition => ({ ...STAND_IN, minVersion });
    const NO_LONGER_USED = 'The copy chosen earlier is no longer used.';

    /** A copy chosen and remembered, as after an earlier run of the app. */
    async function chosen(): Promise<{ bin: string; main: string; root: string }> {
      const bin = await ownInstall();
      const main = join(bin, exe('qpdf'));
      const r = await rig({ definition: floor('1.0') });
      expect(await r.manager.useOwn('ffmpeg', main)).toEqual({ ok: true });
      return { bin, main, root: r.root };
    }

    /** As an update or a reinstall leaves it: the same program, written again. */
    const replaced = (path: string): Promise<void> =>
      utimes(path, new Date(), new Date(Date.now() + 120_000));

    it('runs nothing while the program is unchanged', async () => {
      const { main, root } = await chosen();
      const again = await rig({ root, definition: floor('1.0') });
      expect(again.ran).toEqual([]);
      expect(only(again).installed).toMatchObject({ source: 'own', location: main });
      expect(only(again).error).toBeNull();
    });

    it('asks its version again once the program has been replaced, then only then', async () => {
      const { bin, main, root } = await chosen();
      await replaced(main);
      const again = await rig({ root, definition: floor('1.0') });
      expect(again.ran).toEqual([main, join(bin, exe('qpdf2'))]);
      expect(only(again).installed).toMatchObject({ source: 'own', location: main });

      const third = await rig({ root, definition: floor('1.0') });
      expect(third.ran).toEqual([]);
    });

    it('stops using a copy older than this app now needs, without running it', async () => {
      const { main, root } = await chosen();
      const again = await rig({ root, definition: floor('999.1') });
      expect(again.ran).toEqual([]);
      expect(only(again).installed).toBeNull();
      expect(only(again).error).toMatch(
        new RegExp(
          `^qpdf \\S+ is too old to be used safely: version 999\\.1 or newer is needed\\. ${NO_LONGER_USED}$`,
        ),
      );
      expect(again.manager.programsOf('ffmpeg')).toBeNull();
      // Forgotten for good, and never deleted: it is the user's.
      expect(only(await rig({ root, definition: floor('1.0') })).installed).toBeNull();
      expect(existsSync(main)).toBe(true);
    });

    it('stops using a copy replaced by an older version', async () => {
      const { main, root } = await chosen();
      // Recorded as newer than the floor; the program now answers older.
      const stateFile = join(root, 'state.json');
      const state = JSON.parse(await readFile(stateFile, 'utf8')) as {
        ffmpeg: { version: string };
      };
      state.ffmpeg.version = '1000.0';
      await writeFile(stateFile, JSON.stringify(state));
      await replaced(main);

      const again = await rig({ root, definition: floor('999.1') });
      expect(again.ran).toContain(main);
      expect(only(again).installed).toBeNull();
      expect(only(again).error).toMatch(/^qpdf \S+ is too old to be used safely: version 999\.1/);
    });

    it('stops using a copy replaced by something that no longer answers', async () => {
      const { main, root } = await chosen();
      await writeFile(main, 'not a program');
      const again = await rig({ root, definition: floor('1.0') });
      expect(only(again).installed).toBeNull();
      expect(only(again).error).toMatch(new RegExp(`${NO_LONGER_USED}$`));
    });
  });

  it('asks it what it can do, and asks again after a restart, as it may have been upgraded', async () => {
    const bin = await ownInstall();
    const main = join(bin, exe('qpdf'));
    const r = await rig({ definition: FEATURED });
    expect(await r.manager.useOwn('ffmpeg', main)).toEqual({ ok: true });
    // Its version from both programs, then its two questions, from the main one.
    expect(r.ran).toEqual([main, join(bin, exe('qpdf2')), main, main]);
    expect(only(r).installed?.features).toEqual(['libx264', 'aac']);

    const again = await rig({ root: r.root, definition: FEATURED });
    expect(only(again).installed?.features).toEqual(['libx264', 'aac']);
    expect(again.ran).toEqual([]);
    await again.manager.refreshFeatures();
    expect(again.ran).toEqual([main, main]);
    // The same answer: nothing to tell the window.
    expect(again.states).toEqual([]);
  });

  it('looks first in the folders its installers use, and starts the picker there', async () => {
    const here =
      process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'other';
    const bin = await ownInstall();
    const empty = await fresh('empty');
    const onPath = await ownInstall();
    const known = (dirs: string[]): AddonDefinition => ({
      ...STAND_IN,
      knownDirs: { [here]: dirs },
    });

    const r = await rig({
      definition: known([join(dir, 'nowhere'), empty, bin]),
      searchDirs: [onPath],
    });
    expect(only(r).foundAt).toBe(join(bin, exe('qpdf')));
    expect(r.manager.pickerStartOf('ffmpeg')).toBe(bin);

    // Nothing found: the picker opens in the first of those folders that exists.
    const none = await rig({ definition: known([join(dir, 'nowhere'), empty]) });
    expect(only(none).foundAt).toBeNull();
    expect(none.manager.pickerStartOf('ffmpeg')).toBe(empty);
    expect((await rig()).manager.pickerStartOf('ffmpeg')).toBeUndefined();
  });
});

describe('what an add-on can do', () => {
  let archivePath: string;
  let target: AddonTarget;
  beforeAll(async () => {
    const archive = await standInArchive();
    archivePath = join(await fresh('import'), 'a.zip');
    await writeFile(archivePath, archive);
    target = targetOf(archive);
  });
  /** The pinned file is imported, so nothing is asked. */
  const pinned = (options: Parameters<typeof rig>[0]): Promise<Rig> => rig({ target, ...options });

  it('is asked once, at install, and remembered', async () => {
    ASKED.length = 0;
    const r = await pinned({ definition: FEATURED });
    expect(await r.manager.importArchive('ffmpeg', archivePath)).toMatchObject({ ok: true });
    expect(ASKED).toHaveLength(1);
    expect(only(r).installed?.features).toEqual(['libx264', 'aac']);

    const again = await pinned({ root: r.root, definition: FEATURED });
    await again.manager.refreshFeatures();
    expect(only(again).installed?.features).toEqual(['libx264', 'aac']);
    // Its own folder's copy does not change under it: not asked again.
    expect(again.ran).toEqual([]);
  });

  it('never stands in the way: a copy whose answers cannot be read is installed all the same', async () => {
    const r = await pinned({
      definition: {
        ...FEATURED,
        features: { ...FEATURED.features!, queries: [['--no-such-option']] },
      },
    });
    expect(await r.manager.importArchive('ffmpeg', archivePath)).toMatchObject({ ok: true });
    expect(only(r).installed).toMatchObject({ source: 'import', features: null });
  });

  it('is asked later when it was not known, and the window is told', async () => {
    const before = await pinned({ definition: STAND_IN });
    await before.manager.importArchive('ffmpeg', archivePath);
    expect(only(before).installed?.features).toBeNull();

    const r = await pinned({ root: before.root, definition: FEATURED });
    expect(only(r).installed?.features).toBeNull();
    await r.manager.refreshFeatures();
    expect(r.states.at(-1)?.installed?.features).toEqual(['libx264', 'aac']);

    // And remembered from then on.
    const later = await pinned({ root: before.root, definition: FEATURED });
    expect(only(later).installed?.features).toEqual(['libx264', 'aac']);
  });

  it('is asked again once the list it was asked about has grown', async () => {
    const before = await pinned({ definition: FEATURED });
    await before.manager.importArchive('ffmpeg', archivePath);
    expect(only(before).installed?.features).toEqual(['libx264', 'aac']);

    // A tool added since needs a name the old answer does not cover: until it
    // is asked again, nothing is known, rather than that name being missing.
    const grown: AddonDefinition = {
      ...FEATURED,
      features: { ...FEATURED.features!, asks: [...FEATURED.features!.asks, 'libmp3lame'] },
    };
    ASKED.length = 0;
    const r = await pinned({ root: before.root, definition: grown });
    expect(only(r).installed?.features).toBeNull();
    await r.manager.refreshFeatures();
    expect(ASKED).toHaveLength(1);
    expect(r.states.at(-1)?.installed?.features).toEqual(['libx264', 'aac']);

    // And from then on it is current.
    ASKED.length = 0;
    const later = await pinned({ root: before.root, definition: grown });
    await later.manager.refreshFeatures();
    expect(ASKED).toHaveLength(0);
    expect(only(later).installed?.features).toEqual(['libx264', 'aac']);
  });

  it('changes nothing an action has changed in the meantime', async () => {
    const before = await pinned({ definition: STAND_IN });
    await before.manager.importArchive('ffmpeg', archivePath);
    const r = await pinned({ root: before.root, definition: FEATURED });
    const refreshing = r.manager.refreshFeatures();
    await r.manager.remove('ffmpeg');
    await refreshing;
    expect(only(r).installed).toBeNull();
    const later = await pinned({ root: before.root, definition: FEATURED });
    expect(only(later).installed).toBeNull();
  });
});

// ── The 7-Zip add-on's own rules ───────────────────────────────────────────

describe('the 7-Zip add-on', () => {
  const sevenZip = ADDONS['7zip'].programs[0]!;
  const version = (output: string): string | undefined => sevenZip.versionPattern.exec(output)?.[1];

  // What `7z i` prints, cut down to the lines that matter.
  const listing = (banner: string, codecs: string[], eol = '\n'): string =>
    [
      '',
      banner,
      '',
      'Formats:',
      ' 0  ...F..................  Rar      rar r00       R a r ! 1A 07 00',
      ' 0  ...F..................  Rar5     rar r00       R a r ! 1A 07 01 00',
      ' 0  C...F........m+.wd.hc.  7z       7z            7 z BC AF 27 1C',
      '',
      'Codecs:',
      ' 0 4ED   303011B BCJ2',
      ' 0  ED     30101 LZMA',
      ...codecs,
      '',
      'Hashers:',
      ' 0    4        1 CRC32',
      '',
    ].join(eol);
  const RAR_CODECS = [' 0   D     40303 Rar3', ' 0   D     40305 Rar5'];
  const FULL = '7-Zip 26.06 (x64) : Copyright (c) 1999-2026 Igor Pavlov : 2026-11-06';

  it('recognises the full 7-Zip, by whatever name the system gives it', () => {
    expect(version(listing(FULL, RAR_CODECS, '\r\n'))).toBe('26.06');
    // On Linux and macOS the program is 7zz, says so with "(z)", and has its
    // decoders built in rather than in a library, so that column is empty.
    const unix = '7-Zip (z) 26.06 (arm64) : Copyright (c) 1999-2026 Igor Pavlov : 2026-11-06';
    expect(version(listing(unix, ['     D     40303 Rar3', '     D     40305 Rar5']))).toBe(
      '26.06',
    );
  });

  it('refuses its reduced versions, the old p7zip, and anything that is not 7-Zip', () => {
    for (const banner of [
      '7-Zip (a) 26.06 (x64) : Copyright (c) 1999-2026 Igor Pavlov : 2026-11-06',
      '7-Zip (r) 26.06 (x86) : Copyright (c) 1999-2026 Igor Pavlov : 2026-11-06',
      '7-Zip [64] 16.02 : Copyright (c) 1999-2016 Igor Pavlov : 2016-05-21',
      'UnRAR 7.10 freeware      Copyright (c) 1993-2026 Alexander Roshal',
      'qpdf version 12.2.0',
    ]) {
      expect(version(listing(banner, RAR_CODECS)), banner).toBeUndefined();
    }
  });

  it('refuses a build that names RAR among its formats but cannot unpack it', () => {
    // What a copy built with the RAR decoders taken out is expected to print;
    // Homebrew's formula builds it that way.
    expect(version(listing(FULL.replace('7-Zip', '7-Zip (z)'), []))).toBeUndefined();
  });

  it('accepts nothing older than the first version safe to hand a stranger’s archive', () => {
    expect(ADDONS['7zip'].minVersion).toBe('25.01');
    expect(isOlderVersion('22.01', '25.01')).toBe(true);
    expect(isOlderVersion('25.00', '25.01')).toBe(true);
    expect(isOlderVersion('25.01', '25.01')).toBe(false);
    expect(isOlderVersion('26.06', '25.01')).toBe(false);
    // Compared number by number, not as text.
    expect(isOlderVersion('9.9', '9.10')).toBe(true);
    expect(isOlderVersion('10.0', '9.10')).toBe(false);
    expect(isOlderVersion('9', '9.0.1')).toBe(true);
  });

  it('goes by 7z.exe on Windows and 7zz everywhere else', () => {
    expect(fileNameOf(sevenZip, 'win32')).toBe('7z.exe');
    expect(fileNameOf(sevenZip, 'linux')).toBe('7zz');
    expect(fileNameOf(sevenZip, 'darwin')).toBe('7zz');
    // A program with one name everywhere keeps it.
    expect(fileNameOf(ADDONS.ffmpeg.programs[0]!, 'win32')).toBe('ffmpeg.exe');
    expect(fileNameOf(ADDONS.ffmpeg.programs[0]!, 'linux')).toBe('ffmpeg');
  });

  it('says how to get a copy that will be accepted', () => {
    expect(ownHint('7zip', 'win32')).toBe('For example with winget: winget install 7zip.7zip');
    expect(ownHint('7zip', 'darwin')).toMatch(/7-zip\.org.*Homebrew.*not accepted/);
    expect(ownHint('7zip', 'linux')).toMatch(/7-zip\.org/);
    // The plain Homebrew ffmpeg cannot turn HDR into standard-range H.264.
    expect(ownHint('ffmpeg', 'darwin')).toBe('For example with Homebrew: brew install ffmpeg-full');
    expect(ownHint('ffmpeg', 'freebsd')).toBe(
      'For example with your package manager: sudo apt install ffmpeg',
    );
  });

  it('is told apart on the Add-Ons page: its own name, its own tools, its own programs', async () => {
    const r = await rig();
    const [, card] = r.manager.list();
    expect(card!.info).toMatchObject({
      id: '7zip',
      title: 'Archive engine (7-Zip)',
      usedBy: 'Unlock needs it for RAR and 7z; Archives needs it to extract anything but a ZIP.',
      programs: [process.platform === 'win32' ? '7z' : '7zz'],
      download: null,
    });
    expect(card!.installed).toBeNull();
  });
});

describe('remembering what is installed', () => {
  it('is still installed after a restart, and forgets a copy that has gone', async () => {
    const archive = await standInArchive();
    const archivePath = join(await fresh('import'), 'a.zip');
    await writeFile(archivePath, archive);
    const first = await rig({ target: targetOf(archive) });
    await first.manager.importArchive('ffmpeg', archivePath);
    const programs = first.manager.programsOf('ffmpeg')!;

    const second = await rig({ root: first.root, target: targetOf(archive) });
    expect(only(second).installed).toMatchObject({ source: 'import', verified: true });
    expect(second.manager.programsOf('ffmpeg')).toEqual(programs);

    await rm(programs.qpdf2!);
    const third = await rig({ root: first.root });
    expect(only(third).installed).toBeNull();
    // What was left of it is cleared away.
    expect(await leftovers(first.root)).toEqual([]);
  });

  it('does not follow a tampered record out of its own folder', async () => {
    const r = await rig();
    await writeFile(
      join(r.root, 'state.json'),
      JSON.stringify({
        ffmpeg: {
          source: 'import',
          version: '1',
          verified: true,
          dir: 'ffmpeg-000000000000',
          programs: { qpdf: '../../../outside.exe', qpdf2: '../../../outside.exe' },
        },
      }),
    );
    const again = await rig({ root: r.root });
    expect(only(again).installed).toBeNull();
    expect(again.manager.programsOf('ffmpeg')).toBeNull();
  });

  it('clears away what an interrupted install left, and only that', async () => {
    const root = join(await fresh('root'), 'addons');
    await mkdir(join(root, 'tmp', 'ffmpeg-half'), { recursive: true });
    await mkdir(join(root, 'ffmpeg-0123456789ab'), { recursive: true });
    await mkdir(join(root, 'something-else'), { recursive: true });
    await rig({ root });
    expect((await readdir(root)).sort()).toEqual(['something-else']);
  });
});

describe('the pinned catalogue', () => {
  it('builds a download address from the mirror, the release and the file', () => {
    const catalog = {
      ffmpeg: {
        version: '9.9',
        release: 'addons-x',
        targets: { 'win-x64': { file: 'f.zip', bytes: 5, sha256: 'b'.repeat(64) } },
      },
    };
    expect(targetFor('ffmpeg', 'win32', 'x64', 'https://example.test/dl', catalog)).toEqual({
      version: '9.9',
      url: 'https://example.test/dl/addons-x/f.zip',
      file: 'f.zip',
      bytes: 5,
      sha256: 'b'.repeat(64),
    });
    expect(targetFor('ffmpeg', 'darwin', 'arm64', 'https://example.test/dl', catalog)).toBeNull();
  });

  it('names its files consistently, and matches the mirror files when they are here', async () => {
    for (const id of ADDON_IDS) {
      const entry = CATALOG[id];
      if (!entry) {
        // Only an add-on that is never downloaded, on any system, has nothing pinned.
        expect(ADDONS[id].ownOnly, id).toBeTruthy();
        continue;
      }
      expect(entry.release, id).toMatch(new RegExp(`^addons-${id}-`));
      for (const [key, target] of Object.entries(entry.targets)) {
        expect(target.file).toBe(`${id}-${entry.version}-${key}.zip`);
        // `scripts/build-addon-mirror.mjs` leaves the files here on the machine
        // that prepared them; elsewhere there is nothing to compare with.
        const local = join(process.cwd(), 'release-addons', entry.release, target.file);
        if (!existsSync(local)) continue;
        expect((await stat(local)).size, target.file).toBe(target.bytes);
      }
      expect(Object.keys(entry.targets), id).toContain(binFolderName('win32', 'x64'));
    }
    // The 7-Zip that is pinned is one the add-on's own floor lets in.
    expect(isOlderVersion(CATALOG['7zip']!.version, ADDONS['7zip'].minVersion!)).toBe(false);
  });

  it('only ever takes the name of an add-on from the window', () => {
    for (const id of ADDON_IDS) expect(Args.addon.safeParse([id]).success, id).toBe(true);
    for (const bad of [
      [],
      ['winrar'],
      ['ffmpeg', 'https://evil.example/x.zip'],
      [{ id: 'ffmpeg' }],
      ['../ffmpeg'],
    ]) {
      expect(Args.addon.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
