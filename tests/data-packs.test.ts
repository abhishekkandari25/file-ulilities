import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADDON_IDS } from '@shared/addons';
import {
  DATA_PACK_IDS,
  type DataFiles,
  type DataItemState,
  type DataItemUpdate,
} from '@shared/data-packs';
import type { EngineTask } from '@shared/engine-protocol';
import { DEFAULT_OUTPUT_RULES } from '@shared/output-rules';
import { TOOLS } from '@shared/tools';
import { OCR_LANGUAGE_NAMES } from '@shared/ocr-languages';
import generated from '../src/main/addons/catalog.json';
import {
  DATA_CATALOG,
  DATA_PACKS,
  DataPackManager,
  isTessdataHeader,
  type DataCatalog,
} from '../src/main/addons/data-packs';
import { CATALOG } from '../src/main/addons/definitions';
import { Args } from '../src/main/ipc/schemas';
import { JobManager } from '../src/main/jobs/job-manager';
import type { TaskEvents, TaskRunner } from '../src/main/jobs/task-runner';
import { ENG_DATA } from './helpers/ocr';

// Data add-ons: language files for Make searchable, each pinned by SHA-256
// and installed by download or from a file, never unpacked or run.

const MIRROR = 'https://github.com/owner/repo/releases/download';

/** A small file laid out like Tesseract's data: a table of parts, then the parts. */
function fakeTessdata(seed: number, size = 4096): Buffer {
  const data = Buffer.alloc(size, seed);
  data.writeInt32LE(3, 0);
  data.writeBigInt64LE(-1n, 4);
  data.writeBigInt64LE(BigInt(28 + seed), 12);
  data.writeBigInt64LE(BigInt(size - 16), 20);
  return data;
}

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

const GERMAN = fakeTessdata(1);
const FRENCH = fakeTessdata(2, 8192);
const CATALOG_FOR_TESTS: DataCatalog = {
  tessdata: {
    version: '2024-08-01',
    release: 'addons-tessdata-test-1',
    files: {
      deu: { file: 'deu.traineddata', bytes: GERMAN.length, sha256: sha256(GERMAN) },
      fra: { file: 'fra.traineddata', bytes: FRENCH.length, sha256: sha256(FRENCH) },
    },
  },
};

let base: string;
let count = 0;
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'data-packs-'));
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

interface Rig {
  manager: DataPackManager;
  root: string;
  updates: DataItemUpdate[];
  fetched: string[];
  gate: { opened: number; open: number };
  asked: string[][];
  item(code: string): DataItemState;
}

async function rig(
  options: {
    root?: string;
    fetch?: (url: string, signal: AbortSignal) => Promise<Response>;
    confirm?: boolean;
  } = {},
): Promise<Rig> {
  count += 1;
  const root = options.root ?? join(base, `root-${count}`);
  const updates: DataItemUpdate[] = [];
  const fetched: string[] = [];
  const gate = { opened: 0, open: 0 };
  const asked: string[][] = [];
  const manager = new DataPackManager({
    root,
    definitions: DATA_PACKS,
    catalog: CATALOG_FOR_TESTS,
    mirror: MIRROR,
    bundled: { tessdata: { eng: ENG_DATA } },
    fetch: async (url, signal) => {
      fetched.push(url);
      if (gate.open === 0) throw new Error('The gate is shut.');
      return (options.fetch ?? (async () => new Response(null, { status: 404 })))(url, signal);
    },
    openGate: () => {
      gate.opened += 1;
      gate.open += 1;
      return () => {
        gate.open -= 1;
      };
    },
    onChange: (update) => updates.push(update),
    confirmUnverified: async (names) => {
      asked.push(names);
      return options.confirm ?? false;
    },
  });
  await manager.init();
  return {
    manager,
    root,
    updates,
    fetched,
    gate,
    asked,
    item: (code) => manager.list()[0]!.items.find((item) => item.code === code)!,
  };
}

/** Files under the data folder, other than the record of what is installed. */
async function filesIn(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name !== 'state.json') out.push(entry.name);
  }
  return out.sort();
}

describe('the pinned language files', () => {
  it('pins every language of the fast data, and the orientation data, once each', () => {
    const files = DATA_CATALOG.tessdata!.files;
    const codes = Object.keys(files);
    expect(codes).toHaveLength(123);
    expect(codes).toContain('osd');
    // English ships with the app; equ is no language; frk is only a link upstream.
    for (const left of ['eng', 'equ', 'frk']) expect(codes).not.toContain(left);
    for (const [code, file] of Object.entries(files)) {
      expect(file.file).toBe(`${code}.traineddata`);
      if (code !== 'osd') expect(OCR_LANGUAGE_NAMES[code], code).toBeDefined();
    }
    expect(DATA_PACKS.tessdata.nameOf('osd')).toBe('Page orientation');
    expect(DATA_CATALOG.tessdata!.release).toMatch(/^addons-tessdata-/);
  });

  it('records the same fingerprints as the sources file it was built from', async () => {
    const sources = JSON.parse(await readFile('scripts/addon-sources.json', 'utf8')) as {
      tessdata: {
        commit: string;
        files: Record<string, { bytes: number; sha256: string }>;
      };
    };
    expect(sources.tessdata.commit).toMatch(/^[0-9a-f]{40}$/);
    for (const [code, pinned] of Object.entries(DATA_CATALOG.tessdata!.files)) {
      expect(sources.tessdata.files[pinned.file], code).toEqual({
        bytes: pinned.bytes,
        sha256: pinned.sha256,
      });
    }
    expect(sources.tessdata.files.LICENSE).toBeDefined();
  });

  it('matches the mirror files when they are here', async () => {
    const entry = DATA_CATALOG.tessdata!;
    for (const pinned of Object.values(entry.files)) {
      const local = join(process.cwd(), 'release-addons', entry.release, pinned.file);
      if (!existsSync(local)) continue;
      expect((await stat(local)).size, pinned.file).toBe(pinned.bytes);
      expect(sha256(await readFile(local)), pinned.file).toBe(pinned.sha256);
    }
  });

  it('keeps add-ons and data packs apart in one catalogue', () => {
    for (const key of Object.keys(generated)) {
      expect([...ADDON_IDS, ...DATA_PACK_IDS] as string[], key).toContain(key);
    }
    expect(Object.keys(CATALOG)).not.toContain('tessdata');
  });

  it('recognises Tesseract data by its first bytes', async () => {
    const english = await readFile(ENG_DATA);
    expect(isTessdataHeader(english.subarray(0, 4 + 8 * 64), english.length)).toBe(true);
    expect(isTessdataHeader(GERMAN, GERMAN.length)).toBe(true);
    expect(isTessdataHeader(Buffer.from('%PDF-1.7 not language data at all'), 1000)).toBe(false);
    // A table pointing past the end of the file, or out of order.
    expect(isTessdataHeader(GERMAN, 100)).toBe(false);
    const shuffled = Buffer.from(GERMAN);
    shuffled.writeBigInt64LE(4000n, 12);
    shuffled.writeBigInt64LE(100n, 20);
    expect(isTessdataHeader(shuffled, shuffled.length)).toBe(false);
  });

  it('only ever takes a pack and an item’s code from the window', () => {
    expect(Args.dataItem.safeParse(['tessdata', 'deu']).success).toBe(true);
    expect(Args.dataItem.safeParse(['tessdata', 'chi_sim_vert']).success).toBe(true);
    for (const bad of [
      ['tessdata'],
      ['other', 'deu'],
      ['tessdata', '../deu'],
      ['tessdata', 'C:\\deu.traineddata'],
      ['tessdata', 'https://evil.example/deu'],
      ['tessdata', 'DEU'],
    ]) {
      expect(Args.dataItem.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('downloading a language', () => {
  it('fetches the pinned file, checks it, and only then puts it in place', async () => {
    const r = await rig({ fetch: async () => new Response(new Uint8Array(GERMAN)) });
    expect(r.item('deu')).toMatchObject({
      name: 'German',
      installed: null,
      download: { bytes: GERMAN.length, sha256: sha256(GERMAN) },
    });
    expect(await r.manager.download('tessdata', 'deu')).toEqual({ ok: true });
    expect(r.fetched).toEqual([`${MIRROR}/addons-tessdata-test-1/deu.traineddata`]);
    expect(r.gate).toEqual({ opened: 1, open: 0 });
    // Progress within a phase comes as time passes, so only the order of phases is fixed.
    const phases = r.updates.map((u) => u.item.activity.phase);
    expect(phases.filter((phase, i) => phase !== phases[i - 1])).toEqual([
      'idle',
      'downloading',
      'checking',
      'idle',
    ]);
    expect(r.item('deu').installed).toEqual({
      source: 'download',
      verified: true,
      bytes: GERMAN.length,
    });

    const files = r.manager.filesOf('tessdata');
    expect(files).toEqual({ eng: ENG_DATA, deu: join(r.root, 'tessdata', 'deu.traineddata') });
    expect((await readFile(files.deu!)).equals(GERMAN)).toBe(true);
    expect(await filesIn(r.root)).toEqual(['deu.traineddata']);

    // Remembered across restarts.
    const again = await rig({ root: r.root });
    expect(again.item('deu').installed).toMatchObject({ source: 'download', verified: true });
  });

  it('throws away a file that is not the pinned one', async () => {
    const tampered = Buffer.from(GERMAN);
    tampered[200] ^= 0xff;
    const r = await rig({ fetch: async () => new Response(new Uint8Array(tampered)) });
    expect(await r.manager.download('tessdata', 'deu')).toEqual({
      ok: false,
      cancelled: false,
      error:
        'The downloaded file is not the one this app expects, so it was thrown away. Nothing was installed.',
    });
    expect(r.item('deu')).toMatchObject({ installed: null, error: expect.any(String) });
    expect(r.manager.filesOf('tessdata')).toEqual({ eng: ENG_DATA });
    expect(await filesIn(r.root)).toEqual([]);
    expect(r.gate.open).toBe(0);
  });

  it('stops as soon as a download runs past the size it should be', async () => {
    let served = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        served += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    const r = await rig({ fetch: async () => new Response(endless) });
    const result = await r.manager.download('tessdata', 'deu');
    expect(result).toMatchObject({ ok: false, cancelled: false });
    expect(served).toBeLessThan(10);
    expect(await filesIn(r.root)).toEqual([]);
  });

  it('says what went wrong when the mirror cannot be reached', async () => {
    const r = await rig({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(await r.manager.download('tessdata', 'fra')).toEqual({
      ok: false,
      cancelled: false,
      error: 'Could not reach github.com. Check the connection. You can import the file instead.',
    });
  });

  it('can be cancelled, leaving nothing behind', async () => {
    let started: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => (started = resolve));
    const r = await rig({
      fetch: async (_url, signal) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(GERMAN.subarray(0, 100)));
              started();
              signal.addEventListener('abort', () => controller.error(new Error('aborted')));
            },
          }),
        ),
    });
    const pending = r.manager.download('tessdata', 'deu');
    await ready;
    r.manager.cancel('tessdata', 'deu');
    expect(await pending).toEqual({ ok: false, cancelled: true });
    expect(r.item('deu')).toMatchObject({ installed: null, error: null });
    expect(await filesIn(r.root)).toEqual([]);
  });

  it('offers nothing to download, or remove, for what ships with the app', async () => {
    const r = await rig();
    expect(r.item('eng')).toMatchObject({
      name: 'English',
      download: null,
      installed: { source: 'bundled', verified: true },
    });
    expect(await r.manager.remove('tessdata', 'eng')).toEqual({
      ok: false,
      cancelled: false,
      error: 'That cannot be installed or removed.',
    });
    expect(r.manager.filesOf('tessdata')).toEqual({ eng: ENG_DATA });
    // English first, then the others by name.
    expect(r.manager.list()[0]!.items.map((item) => item.code)).toEqual(['eng', 'fra', 'deu']);
  });
});

describe('importing language files', () => {
  async function saved(name: string, data: Buffer): Promise<string> {
    const dir = join(base, `picked-${(count += 1)}`);
    await mkdir(dir, { recursive: true });
    const path = join(dir, name);
    await writeFile(path, data);
    return path;
  }

  it('recognises the pinned file by its fingerprint, whatever it is called', async () => {
    const r = await rig();
    const picked = await saved('download (3).traineddata', GERMAN);
    expect(await r.manager.importFiles('tessdata', [picked])).toEqual({
      ok: true,
      installed: ['deu'],
      problems: [],
    });
    expect(r.asked).toEqual([]);
    expect(r.item('deu').installed).toEqual({
      source: 'import',
      verified: true,
      bytes: GERMAN.length,
    });
    // The file chosen stays where it was.
    expect(existsSync(picked)).toBe(true);
    expect(r.gate.opened).toBe(0);
  });

  it('asks before installing a file that is not the pinned one, recognised by its name', async () => {
    const other = fakeTessdata(9);
    const declined = await rig({ confirm: false });
    const picked = await saved('ita.traineddata', other);
    expect(await declined.manager.importFiles('tessdata', [picked])).toEqual({
      ok: false,
      cancelled: true,
    });
    expect(declined.asked).toEqual([['ita.traineddata']]);
    expect(declined.manager.filesOf('tessdata')).toEqual({ eng: ENG_DATA });

    const accepted = await rig({ confirm: true });
    expect(await accepted.manager.importFiles('tessdata', [picked])).toEqual({
      ok: true,
      installed: ['ita'],
      problems: [],
    });
    expect(accepted.item('ita')).toMatchObject({
      name: 'Italian',
      installed: { source: 'import', verified: false },
    });
    expect(Object.keys(accepted.manager.filesOf('tessdata')).sort()).toEqual(['eng', 'ita']);
  });

  it('installs what it can from several files, and says why it left out the others', async () => {
    const r = await rig({ confirm: true });
    const result = await r.manager.importFiles('tessdata', [
      await saved('fra.traineddata', FRENCH),
      await saved('deu.traineddata', Buffer.from('this is not language data, just text')),
      await saved('eng.traineddata', fakeTessdata(3)),
      await saved('notes.txt', Buffer.from('hello')),
      join(base, 'no-such-file.traineddata'),
    ]);
    expect(result).toEqual({
      ok: true,
      installed: ['fra'],
      problems: [
        'deu.traineddata is damaged, or is not Tesseract language data.',
        'English comes with the app already, so eng.traineddata is not needed.',
        'notes.txt is not a file this app recognises. Its name must be the language’s code, such as deu.traineddata.',
        'no-such-file.traineddata could not be read.',
      ],
    });
    expect(r.item('fra').installed).toMatchObject({ verified: true });
  });

  it('removes an imported language, and forgets it', async () => {
    const r = await rig();
    await r.manager.importFiles('tessdata', [await saved('x.traineddata', FRENCH)]);
    expect(r.item('fra').installed).not.toBeNull();
    expect(await r.manager.remove('tessdata', 'fra')).toEqual({ ok: true });
    expect(r.item('fra').installed).toBeNull();
    expect(r.manager.filesOf('tessdata')).toEqual({ eng: ENG_DATA });
    expect(await filesIn(r.root)).toEqual([]);
    expect((await rig({ root: r.root })).item('fra').installed).toBeNull();
  });
});

describe('remembering what is installed', () => {
  it('forgets a language whose file has gone, and clears files nothing refers to', async () => {
    const r = await rig({ fetch: async () => new Response(new Uint8Array(GERMAN)) });
    await r.manager.download('tessdata', 'deu');
    await r.manager.importFiles('tessdata', [
      await (async () => {
        const path = join(base, `fr-${(count += 1)}.traineddata`);
        await writeFile(path, FRENCH);
        return path;
      })(),
    ]);
    await rm(join(r.root, 'tessdata', 'deu.traineddata'));
    await writeFile(join(r.root, 'tessdata', 'spa.traineddata'), fakeTessdata(5));
    await mkdir(join(r.root, 'tmp'), { recursive: true });
    await writeFile(join(r.root, 'tmp', 'deu-0123456789ab'), 'half a download');

    const again = await rig({ root: r.root });
    expect(again.item('deu').installed).toBeNull();
    expect(again.item('fra').installed).toMatchObject({ source: 'import', verified: true });
    expect(await filesIn(r.root)).toEqual(['fra.traineddata']);
  });

  it('starts empty when the record is unreadable', async () => {
    const root = join(base, `broken-${(count += 1)}`);
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'state.json'), '{ not json');
    const r = await rig({ root });
    expect(r.manager.filesOf('tessdata')).toEqual({ eng: ENG_DATA });
  });
});

describe('the job manager and language files', () => {
  class RecordingRunner implements TaskRunner {
    size = 2;
    tasks: { task: EngineTask; events: TaskEvents }[] = [];
    get busy(): number {
      return this.tasks.length;
    }
    run(task: EngineTask, events: TaskEvents) {
      this.tasks.push({ task, events });
      return { abort: () => undefined };
    }
    shutdown(): void {
      this.tasks = [];
    }
  }

  function jobManager(installed: DataFiles) {
    const runner = new RecordingRunner();
    let id = 0;
    const jobs = new JobManager({
      runner,
      expand: async (paths) => ({
        files: paths.map((path) => ({ path, size: 10, relDir: '' })),
        unsupported: 0,
        truncated: false,
        skippedFolders: 0,
      }),
      exists: () => false,
      isDirectory: () => false,
      removeFile: async () => undefined,
      onJobs: () => undefined,
      onBatch: () => undefined,
      newId: () => `id-${(id += 1)}`,
      platform: 'win32',
      flushMs: 0,
      dataOf: (pack) => installed[pack] ?? null,
    });
    return { jobs, runner };
  }

  it('tells Make searchable where the languages are as each file starts, and no other tool', async () => {
    const installed: DataFiles = { tessdata: { eng: '/app/eng.traineddata' } };
    const { jobs, runner } = jobManager(installed);
    await jobs.addInputs('pdf-ocr', ['/in/a.pdf', '/in/b.png', '/in/c.pdf'], []);
    jobs.start('pdf-ocr', TOOLS['pdf-ocr'].defaults, DEFAULT_OUTPUT_RULES);
    expect(runner.tasks.map((t) => t.task.data)).toEqual([installed, installed]);

    // A language removed mid-batch is missing from the next file's task.
    installed.tessdata = {};
    runner.tasks.shift()!.events.onResult({ status: 'done', outputBytes: 1 });
    expect(runner.tasks.at(-1)!.task.data).toEqual({ tessdata: {} });

    const images = jobManager(installed);
    await images.jobs.addInputs('images', ['/in/a.jpg'], []);
    images.jobs.start('images', TOOLS.images.defaults, DEFAULT_OUTPUT_RULES);
    expect(images.runner.tasks[0]!.task.data).toBeUndefined();
  });
});
