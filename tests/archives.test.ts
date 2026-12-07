import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync, gzipSync, zstdCompressSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AggregateTask, Outcome, SingleTask } from '@shared/engine-protocol';
import { archiveExtractManifest } from '@shared/tools/archives';
import type { JobContext } from '../src/engine/context';
import { numberedName, PathPlanner, userEntryPath } from '../src/engine/lib/archive-paths';
import { exec } from '../src/engine/lib/exec';
import { planEntries } from '../src/engine/processors/archives/create';
import { extractArchiveFile } from '../src/engine/processors/archives/extract';
import { ListingReader } from '../src/engine/processors/archives/extract-addon';
import { runTask } from '../src/engine/run-task';
import { expandInputs } from '../src/main/files/expand-inputs';
import { testContext } from './helpers/context';
import { makeRar } from './helpers/rar';
import {
  byName,
  installSevenZip,
  make7z,
  readTree,
  SEVEN_ZIP_FILE,
  writeTree,
  type TreeEntry,
} from './helpers/seven-zip';
import { listZip, makeZip, zipBytes } from './helpers/zip';

// Create ZIP and Extract, through the real processors. The 7-Zip half needs
// the add-on's mirror file (see helpers/seven-zip.ts) and is skipped without it.

const ESCAPES =
  'Some names in it lead outside the folder it would be unpacked into, which is how a harmful archive overwrites other files. Nothing was unpacked.';
const LINKS =
  'It holds links to other files, which are not unpacked here: a link can lead outside its folder. Nothing was unpacked.';
const SIZE_LIE =
  'Its files unpack to more than the archive says, which is how a “zip bomb” fills a disk. Nothing was kept.';
const NEEDS_PASSWORD: Outcome = {
  status: 'failed',
  code: 'password-needed',
  detail: 'Type its password above.',
};
const WRONG_PASSWORD: Outcome = {
  status: 'failed',
  code: 'wrong-password',
  detail: 'The password did not open this file.',
};

let dir: string;
let sevenZip = '';
let count = 0;

const when = new Date(2022, 2, 14, 9, 26, 52);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-archives-'));
  if (SEVEN_ZIP_FILE) sevenZip = await installSevenZip(join(dir, '7-zip'));
}, 60_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** A new, empty folder for one test. */
async function fresh(name: string): Promise<string> {
  count += 1;
  const path = join(dir, `${count}-${name}`);
  await mkdir(path, { recursive: true });
  return path;
}

function expectNothingWritten(outputPath: string): void {
  expect(existsSync(outputPath)).toBe(false);
  expect(existsSync(`${outputPath}.partial`)).toBe(false);
}

/** No password appears anywhere in what is reported about a file. */
function expectNoPassword(outcome: Outcome, ...passwords: string[]): void {
  const reported = JSON.stringify(outcome);
  for (const password of passwords) expect(reported).not.toContain(password.trim());
}

/** Same names and contents; times to within two seconds where given. */
function expectTree(found: readonly TreeEntry[], expected: readonly TreeEntry[]): void {
  expect(found.map((entry) => entry.name)).toEqual(byName(expected).map((entry) => entry.name));
  const wanted = new Map(expected.map((entry) => [entry.name, entry]));
  for (const entry of found) {
    const original = wanted.get(entry.name)!;
    expect(entry.text, entry.name).toBe(original.text);
    if (original.date) {
      expect(Math.abs(entry.date!.getTime() - original.date.getTime())).toBeLessThanOrEqual(2000);
    }
  }
}

// ── Raw archives ───────────────────────────────────────────────────────────
// Archives a careful writer refuses to make, built byte by byte.

interface RawEntry {
  name: string;
  data?: Buffer;
  /** The size the archive claims, when it lies. */
  declaredSize?: number;
  /** Unix file mode; 0o120777 makes a symbolic link. */
  unixMode?: number;
  /** 8 deflates `data`; any other number is written as is with the data stored. */
  method?: number;
}

function rawZip(entries: RawEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = entry.data ?? Buffer.alloc(0);
    const method = entry.method ?? 0;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const size = entry.declaredSize ?? data.length;
    const sum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0x4a00, 10);
    local.writeUInt16LE(0x5221, 12);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(entry.unixMode === undefined ? 20 : (3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0x4a00, 12);
    central.writeUInt16LE(0x5221, 14);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(entry.unixMode === undefined ? 0 : (entry.unixMode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** A tar archive, with names and links no careful writer would put in one. */
function rawTar(entries: { name: string; text?: string; linkTo?: string }[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.text ?? '');
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100, 'utf8');
    header.write('0000644', 100);
    header.write('0000000', 108);
    header.write('0000000', 116);
    header.write(data.length.toString(8).padStart(11, '0'), 124);
    header.write(
      Math.floor(when.getTime() / 1000)
        .toString(8)
        .padStart(11, '0'),
      136,
    );
    header.write('        ', 148);
    header.write(entry.linkTo === undefined ? '0' : '2', 156);
    if (entry.linkTo !== undefined) header.write(entry.linkTo, 157, 100, 'utf8');
    header.write('ustar', 257);
    header.write('00', 263);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, '0')}`, 148);
    header[154] = 0;
    header[155] = 0x20;
    parts.push(header);
    const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512);
    data.copy(padded);
    parts.push(padded);
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

// ── Running the processors ─────────────────────────────────────────────────

interface Extracted {
  outcome: Outcome;
  outputPath: string;
}

async function extract(
  inputPath: string,
  options: {
    withoutAddon?: boolean;
    signal?: AbortSignal;
    freeBytes?: number;
    /** The passwords typed in the window. */
    secrets?: string[];
    wrap?: (ctx: JobContext) => JobContext;
  } = {},
): Promise<Extracted> {
  count += 1;
  const outputPath = join(dir, 'out', `${count}-extracted`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'archive-extract',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: {},
  };
  const base = testContext({
    signal: options.signal,
    secrets: options.secrets,
    addons: options.withoutAddon || !sevenZip ? {} : { '7zip': { '7z': sevenZip } },
  });
  const ctx = options.wrap ? options.wrap(base) : base;
  const outcome =
    options.freeBytes === undefined
      ? await runTask(task, ctx)
      : await extractArchiveFile(task, ctx, { freeBytes: async () => options.freeBytes! });
  return { outcome, outputPath };
}

async function zipOf(
  inputs: { inputPath: string; relDir: string }[],
  options: { signal?: AbortSignal; wrap?: (ctx: JobContext) => JobContext } = {},
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const outputPath = join(dir, 'out', `${count}-archive.zip`);
  const task: AggregateTask = {
    kind: 'aggregate',
    taskId: `t${count}`,
    toolId: 'archive-create',
    inputs: inputs.map((input, index) => ({ jobId: `j${index + 1}`, ...input })),
    outputPath,
    options: { fileName: 'archive' },
  };
  const base = testContext({ signal: options.signal });
  const outcome = await runTask(task, options.wrap ? options.wrap(base) : base);
  return { outcome, outputPath };
}

const sample: TreeEntry[] = [
  { name: 'Trip/' },
  { name: 'Trip/notes.txt', text: 'notes about the trip\n'.repeat(500), date: when },
  { name: 'Trip/photo.jpg', text: 'pretend JPEG data', date: when },
  { name: 'Trip/données été 文件.txt', text: 'accents and 文件', date: when },
  { name: 'Trip/day 2/' },
  { name: 'Trip/day 2/plan.txt', text: 'day two', date: when },
  { name: 'Trip/day 2/empty.txt', text: '', date: when },
  { name: 'Trip/.hidden-file', text: 'a dot file', date: when },
];

// ── Names ──────────────────────────────────────────────────────────────────

describe('names from an archive', () => {
  it('refuses a name that leads out of the folder, and no other', () => {
    for (const name of [
      '../x',
      'a/../../x',
      'a\\..\\x',
      '/etc/passwd',
      '\\x',
      'C:/x',
      'c:\\x',
      'c:',
    ]) {
      expect(userEntryPath(name), name).toEqual({ kind: 'escapes' });
    }
    expect(userEntryPath('a/b/c.txt')).toEqual({
      kind: 'ok',
      parts: ['a', 'b', 'c.txt'],
      renamed: false,
    });
    expect(userEntryPath('a\\b.txt')).toEqual({
      kind: 'ok',
      parts: ['a', 'b.txt'],
      renamed: false,
    });
    expect(userEntryPath('./a//b/')).toEqual({ kind: 'ok', parts: ['a', 'b'], renamed: false });
    expect(userEntryPath('./')).toEqual({ kind: 'empty' });
  });

  it('makes names Windows cannot hold writable, rather than refusing them', () => {
    const fixed = (name: string): string => {
      const where = userEntryPath(name);
      return where.kind === 'ok' ? where.parts.join('/') : where.kind;
    };
    expect(fixed('a:b.txt')).toBe('a_b.txt');
    expect(fixed('Note: draft.txt')).toBe('Note_ draft.txt');
    expect(fixed('Icon\r')).toBe('Icon_');
    expect(fixed('what?*.txt')).toBe('what__.txt');
    expect(fixed('<x>|"y"')).toBe('_x___y_');
    expect(fixed('dots...')).toBe('dots___');
    expect(fixed('space ')).toBe('space_');
    expect(fixed('CON')).toBe('_CON');
    expect(fixed('nul.txt')).toBe('_nul.txt');
    expect(fixed('folder/COM1.log')).toBe('folder/_COM1.log');
    expect(fixed('console.txt')).toBe('console.txt');
  });

  it('numbers names taken twice, ignoring case, and keeps folders spelled two ways as one', () => {
    const planner = new PathPlanner();
    expect(planner.file(['Docs', 'a.txt'])).toEqual({ path: 'Docs/a.txt', numbered: false });
    expect(planner.file(['docs', 'A.TXT'])).toEqual({ path: 'Docs/A (2).TXT', numbered: true });
    expect(planner.file(['DOCS', 'b.txt'])).toEqual({ path: 'Docs/b.txt', numbered: false });
    // A file where a folder is, and a folder where a file is.
    expect(planner.file(['docs'])).toEqual({ path: 'docs (2)', numbered: true });
    expect(planner.file(['report'])).toEqual({ path: 'report', numbered: false });
    expect(planner.file(['report', 'x.txt'])).toEqual({
      path: 'report (2)/x.txt',
      numbered: false,
    });
    expect(numberedName('.env', 2)).toBe('.env (2)');
    expect(numberedName('a.tar.gz', 3)).toBe('a.tar (3).gz');
  });

  it('names the folder of a compressed tar without its two extensions', () => {
    const stem = archiveExtractManifest.outputStem!;
    expect(stem('photos.tar.gz')).toBe('photos');
    expect(stem('photos.TAR.XZ')).toBe('photos');
    expect(stem('photos.tgz')).toBe('photos');
    expect(stem('photos.zip')).toBe('photos');
    expect(stem('v1.2.release.7z')).toBe('v1.2.release');
  });
});

// ── Create ZIP ─────────────────────────────────────────────────────────────

describe('Create ZIP', () => {
  it('keeps the folders a file was added in, and puts loose files at the top', () => {
    const planned = planEntries([
      {
        jobId: 'a',
        inputPath: join('x', 'Trip', 'day 2', 'plan.txt'),
        relDir: join('Trip', 'day 2'),
      },
      { jobId: 'b', inputPath: join('elsewhere', 'plan.txt'), relDir: '' },
      { jobId: 'c', inputPath: join('again', 'PLAN.txt'), relDir: '' },
      { jobId: 'd', inputPath: join('x', 'Trip', 'notes.txt') },
    ]);
    expect(planned.map((entry) => [entry.name, entry.renamed])).toEqual([
      ['Trip/day 2/plan.txt', false],
      ['plan.txt', false],
      ['PLAN (2).txt', true],
      ['notes.txt', false],
    ]);
  });

  it('packs a folder as it was added: structure, names, contents and times', async () => {
    const root = await fresh('create');
    await writeTree(root, sample);
    const loose = join(root, 'loose.txt');
    await writeFile(loose, 'a file added on its own');
    await utimes(loose, when, when);

    // As the app adds them: the folder is walked, the loose file stays loose.
    const found = await expandInputs([join(root, 'Trip'), loose], 'any', {
      skipDirNames: ['output'],
    });
    expect(found.files).toHaveLength(7);
    const { outcome, outputPath } = await zipOf(
      found.files.map((file) => ({ inputPath: file.path, relDir: file.relDir })),
    );
    expect(outcome).toMatchObject({ status: 'done', outputBytes: (await stat(outputPath)).size });
    expect('notes' in outcome && outcome.notes).toBeFalsy();
    expectNothingWritten(`${outputPath}.never`);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);

    const listing = await listZip(outputPath);
    const byEntry = new Map(listing.entries.map((entry) => [entry.name, entry]));
    expect([...byEntry.keys()].sort()).toEqual(
      [
        'Trip/.hidden-file',
        'Trip/day 2/empty.txt',
        'Trip/day 2/plan.txt',
        'Trip/données été 文件.txt',
        'Trip/notes.txt',
        'Trip/photo.jpg',
        'loose.txt',
      ].sort(),
    );
    expect(byEntry.get('Trip/données été 文件.txt')?.text).toBe('accents and 文件');
    expect(byEntry.get('Trip/notes.txt')?.text).toBe('notes about the trip\n'.repeat(500));
    // Pictures are compressed already: stored. Text is deflated.
    expect(byEntry.get('Trip/photo.jpg')?.stored).toBe(true);
    expect(byEntry.get('Trip/notes.txt')?.stored).toBe(false);
    for (const entry of listing.entries) {
      expect(Math.abs(entry.date.getTime() - when.getTime()), entry.name).toBeLessThanOrEqual(2000);
    }
  });

  it('numbers a file whose name another took, and says so on its row', async () => {
    const root = await fresh('dupes');
    await writeTree(root, [
      { name: 'a/report.txt', text: 'first' },
      { name: 'b/Report.TXT', text: 'second' },
    ]);
    const { outcome, outputPath } = await zipOf([
      { inputPath: join(root, 'a', 'report.txt'), relDir: '' },
      { inputPath: join(root, 'b', 'Report.TXT'), relDir: '' },
    ]);
    expect(outcome).toMatchObject({
      status: 'done',
      notes: [
        {
          jobId: 'j2',
          detail: 'Another file had the same name, so this one is “Report (2).TXT” in the ZIP.',
        },
      ],
    });
    const listing = await listZip(outputPath);
    expect(listing.entries.map((entry) => [entry.name, entry.text])).toEqual([
      ['report.txt', 'first'],
      ['Report (2).TXT', 'second'],
    ]);
  });

  it('names the file that has gone, and writes nothing', async () => {
    const root = await fresh('gone');
    await writeFile(join(root, 'here.txt'), 'here');
    const { outcome, outputPath } = await zipOf([
      { inputPath: join(root, 'here.txt'), relDir: '' },
      { inputPath: join(root, 'gone.txt'), relDir: '' },
    ]);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'The file no longer exists. Remove it from the list.',
      jobId: 'j2',
    });
    expectNothingWritten(outputPath);
  });

  it('stops when cancelled and leaves nothing behind', async () => {
    const root = await fresh('cancel-create');
    const big = join(root, 'big.bin');
    // Random bytes do not compress, so this takes many steps.
    await writeFile(
      big,
      Buffer.from(Array.from({ length: 6 * 1024 * 1024 }, (_, i) => (i * 7919) % 251)),
    );
    const controller = new AbortController();
    const { outcome, outputPath } = await zipOf([{ inputPath: big, relDir: '' }], {
      signal: controller.signal,
      wrap: (ctx) => ({
        ...ctx,
        progress: (jobId, value) => {
          if (value > 0 && value < 1) controller.abort();
          ctx.progress(jobId, value);
        },
      }),
    });
    expect(outcome).toEqual({ status: 'failed', code: 'cancelled', detail: 'Cancelled' });
    expectNothingWritten(outputPath);
  });
});

// ── Extract: ZIP ───────────────────────────────────────────────────────────

describe('Extract a ZIP', () => {
  it('unpacks folders, empty folders, names, contents and times', async () => {
    const root = await fresh('zip');
    const input = join(root, 'trip.zip');
    await makeZip(input, [
      { name: 'Trip/', date: when },
      { name: 'Trip/notes.txt', text: 'notes about the trip\n'.repeat(500), date: when },
      { name: 'Trip/données été 文件.txt', text: 'accents and 文件', date: when, stored: true },
      { name: 'Trip/day 2/plan.txt', text: 'day two', date: when },
      { name: 'Trip/empty folder/', date: when },
      { name: 'top.txt', text: '', date: when },
    ]);
    const before = await readFile(input);
    const { outcome, outputPath } = await extract(input);
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: 'notes about the trip\n'.length * 500 + 'accents and 文件'.length + 7 + 4,
      detail: '4 files.',
    });
    expectTree(await readTree(outputPath), [
      { name: 'Trip/' },
      { name: 'Trip/day 2/' },
      { name: 'Trip/day 2/plan.txt', text: 'day two', date: when },
      { name: 'Trip/données été 文件.txt', text: 'accents and 文件', date: when },
      { name: 'Trip/empty folder/' },
      { name: 'Trip/notes.txt', text: 'notes about the trip\n'.repeat(500), date: when },
      { name: 'top.txt', text: '', date: when },
    ]);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
    expect(await readFile(input)).toEqual(before);
  });

  it('gives an empty archive an empty folder', async () => {
    const input = join(await fresh('empty'), 'nothing.zip');
    await makeZip(input, []);
    const { outcome, outputPath } = await extract(input);
    expect(outcome).toEqual({ status: 'done', outputBytes: 0, detail: 'The archive was empty.' });
    expect(await readdir(outputPath)).toEqual([]);
  });

  it.each([
    ['../evil.txt'],
    ['a/../../evil.txt'],
    ['..\\evil.txt'],
    ['/etc/evil.txt'],
    ['C:/Windows/evil.txt'],
  ])('refuses an archive holding "%s", and writes nothing', async (name) => {
    const input = join(await fresh('escape'), 'harmful.zip');
    await writeFile(
      input,
      rawZip([
        { name: 'fine.txt', data: Buffer.from('fine') },
        { name, data: Buffer.from('evil') },
      ]),
    );
    const { outcome, outputPath } = await extract(input);
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: ESCAPES });
    expectNothingWritten(outputPath);
    expect(existsSync(join(dir, 'evil.txt'))).toBe(false);
  });

  it('refuses an archive holding a link, and writes nothing', async () => {
    const input = join(await fresh('link'), 'links.zip');
    await writeFile(
      input,
      rawZip([
        { name: 'fine.txt', data: Buffer.from('fine') },
        { name: 'shortcut', data: Buffer.from('../../../etc/passwd'), unixMode: 0o120777 },
      ]),
    );
    const { outcome, outputPath } = await extract(input);
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: LINKS });
    expectNothingWritten(outputPath);
  });

  it('renames what Windows cannot hold, and numbers names taken twice', async () => {
    const input = join(await fresh('odd'), 'odd names.zip');
    await writeFile(
      input,
      rawZip([
        { name: 'a:b.txt', data: Buffer.from('colon') },
        { name: 'CON.txt', data: Buffer.from('con') },
        { name: 'Icon\r', data: Buffer.from('icon') },
        { name: 'Read.txt', data: Buffer.from('first') },
        { name: 'read.TXT', data: Buffer.from('second') },
        { name: 'ok/fine.txt', data: Buffer.from('fine'), unixMode: 0o100644 },
      ]),
    );
    const { outcome, outputPath } = await extract(input);
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: 27,
      detail:
        '6 files. Some names held characters Windows cannot use; they became “_”. Some names were taken twice and were numbered.',
    });
    expectTree(await readTree(outputPath), [
      { name: '_CON.txt', text: 'con' },
      { name: 'Icon_', text: 'icon' },
      { name: 'Read.txt', text: 'first' },
      { name: 'a_b.txt', text: 'colon' },
      { name: 'ok/' },
      { name: 'ok/fine.txt', text: 'fine' },
      { name: 'read (2).TXT', text: 'second' },
    ]);
  });

  it('stops at an entry that unpacks to more than it says, and keeps nothing', async () => {
    const input = join(await fresh('bomb'), 'bomb.zip');
    const data = Buffer.alloc(200_000, 0x61);
    await writeFile(
      input,
      rawZip([
        { name: 'first.txt', data: Buffer.from('fine') },
        { name: 'big.txt', data, declaredSize: 1000, method: 8 },
      ]),
    );
    const { outcome, outputPath } = await extract(input);
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: SIZE_LIE });
    expectNothingWritten(outputPath);
  });

  it('refuses before writing when the files would not fit on the disk', async () => {
    const input = join(await fresh('space'), 'large.zip');
    await makeZip(input, [{ name: 'a.txt', text: 'x'.repeat(5000) }]);
    const { outcome, outputPath } = await extract(input, { freeBytes: 1024 });
    expect(outcome).toEqual({
      status: 'failed',
      code: 'write-error',
      detail: 'Needs 4.88 KB of free space, but the disk has 1.00 KB.',
    });
    expectNothingWritten(outputPath);
  });

  it.each([
    ['AES', false],
    ['the old ZIP scheme', true],
  ])('unpacks an archive protected with %s with the password typed', async (_, zipCrypto) => {
    const input = join(await fresh('locked'), 'locked.zip');
    await makeZip(input, [
      { name: 'open.txt', text: 'not secret', date: when },
      { name: 'secret.txt', text: 'the secret\n'.repeat(400), password: 'pw-123', zipCrypto },
    ]);
    const { outcome, outputPath } = await extract(input, { secrets: ['pw-123'] });
    expect(outcome).toEqual({ status: 'done', outputBytes: 10 + 11 * 400, detail: '2 files.' });
    expectTree(await readTree(outputPath), [
      { name: 'open.txt', text: 'not secret', date: when },
      { name: 'secret.txt', text: 'the secret\n'.repeat(400) },
    ]);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
    expectNoPassword(outcome, 'pw-123');
  });

  it.each([
    ['AES', false],
    ['the old ZIP scheme', true],
  ])('asks for the password of an archive protected with %s', async (_, zipCrypto) => {
    const input = join(await fresh('locked'), 'locked.zip');
    await makeZip(input, [
      { name: 'open.txt', text: 'not secret' },
      { name: 'secret.txt', text: 'secret', password: 'pw-123', zipCrypto },
    ]);
    const { outcome, outputPath } = await extract(input);
    expect(outcome).toEqual(NEEDS_PASSWORD);
    expectNothingWritten(outputPath);
  });

  it.each([
    ['AES', false],
    ['the old ZIP scheme', true],
  ])('keeps nothing when the password is wrong (%s)', async (_, zipCrypto) => {
    const input = join(await fresh('wrong'), 'locked.zip');
    // Unprotected entries come first: had anything been written before the
    // password was known, they would be.
    await makeZip(input, [
      { name: 'a-open.txt', text: 'not secret' },
      { name: 'b-open.txt', text: 'not secret either' },
      { name: 'secret.txt', text: 'secret', password: 'pw-123', zipCrypto },
    ]);
    const one = await extract(input, { secrets: ['pw-12'] });
    expect(one.outcome).toEqual(WRONG_PASSWORD);
    expectNothingWritten(one.outputPath);
    const three = await extract(input, { secrets: ['PW-123', 'pw-123 ', 'pw 123'] });
    expect(three.outcome).toEqual({
      status: 'failed',
      code: 'wrong-password',
      detail: 'None of your 3 passwords opened this file.',
    });
    expectNothingWritten(three.outputPath);
    expectNoPassword(three.outcome, 'PW-123', 'pw 123');
  });

  it('tries several passwords in order until one opens it', async () => {
    const input = join(await fresh('several'), 'locked.zip');
    await makeZip(input, [
      { name: 'one.txt', text: 'one', password: 'right' },
      { name: 'two.txt', text: 'two', password: 'right', zipCrypto: true },
    ]);
    const { outcome, outputPath } = await extract(input, {
      secrets: ['nope', 'still nope', 'right', 'never reached'],
    });
    expect(outcome).toEqual({ status: 'done', outputBytes: 6, detail: '2 files.' });
    expectTree(await readTree(outputPath), [
      { name: 'one.txt', text: 'one' },
      { name: 'two.txt', text: 'two' },
    ]);
    expectNoPassword(outcome, 'nope', 'right', 'never reached');
  });

  it('opens entries protected with two different passwords, only when both are typed', async () => {
    const input = join(await fresh('two-passwords'), 'mixed.zip');
    await makeZip(input, [
      { name: 'a.txt', text: 'first secret', password: 'alpha-1' },
      { name: 'b.txt', text: 'second secret', password: 'bravo-2', zipCrypto: true },
      { name: 'c.txt', text: 'first again', password: 'alpha-1' },
    ]);
    const both = await extract(input, { secrets: ['bravo-2', 'alpha-1'] });
    expect(both.outcome).toEqual({ status: 'done', outputBytes: 36, detail: '3 files.' });
    expectTree(await readTree(both.outputPath), [
      { name: 'a.txt', text: 'first secret' },
      { name: 'b.txt', text: 'second secret' },
      { name: 'c.txt', text: 'first again' },
    ]);

    // Half an archive would be worse than none.
    const one = await extract(input, { secrets: ['alpha-1'] });
    expect(one.outcome).toEqual(WRONG_PASSWORD);
    expectNothingWritten(one.outputPath);
  });

  it('takes a password with spaces and letters of any language exactly as typed', async () => {
    const password = '  mot de passe été 密码 ✓  ';
    const input = join(await fresh('unicode'), 'locked.zip');
    await makeZip(input, [{ name: 'note.txt', text: 'opened', password }]);
    const trimmed = await extract(input, { secrets: [password.trim()] });
    expect(trimmed.outcome).toEqual(WRONG_PASSWORD);
    expectNothingWritten(trimmed.outputPath);
    const exact = await extract(input, { secrets: [password] });
    expect(exact.outcome).toEqual({ status: 'done', outputBytes: 6, detail: '1 file.' });
    expect(await readFile(join(exact.outputPath, 'note.txt'), 'utf8')).toBe('opened');
    expectNoPassword(exact.outcome, password);
  });

  it('keeps every rule once the password is known: names, sizes and free space', async () => {
    const root = await fresh('locked-rules');
    const odd = join(root, 'odd names.zip');
    await makeZip(odd, [
      { name: 'a:b.txt', text: 'colon', password: 'pw-123' },
      { name: 'Read.txt', text: 'first', password: 'pw-123' },
      { name: 'read.TXT', text: 'second', password: 'pw-123' },
    ]);
    const renamed = await extract(odd, { secrets: ['pw-123'] });
    expect(renamed.outcome).toEqual({
      status: 'done',
      outputBytes: 16,
      detail:
        '3 files. Some names held characters Windows cannot use; they became “_”. Some names were taken twice and were numbered.',
    });
    expectTree(await readTree(renamed.outputPath), [
      { name: 'Read.txt', text: 'first' },
      { name: 'a_b.txt', text: 'colon' },
      { name: 'read (2).TXT', text: 'second' },
    ]);

    const escaping = join(root, 'escaping.zip');
    await makeZip(escaping, [{ name: '../evil.txt', text: 'evil', password: 'pw-123' }]);
    const escaped = await extract(escaping, { secrets: ['pw-123'] });
    expect(escaped.outcome).toEqual({ status: 'failed', code: 'unsafe', detail: ESCAPES });
    expectNothingWritten(escaped.outputPath);
    expect(existsSync(join(dir, 'out', 'evil.txt'))).toBe(false);

    const large = join(root, 'large.zip');
    await makeZip(large, [{ name: 'a.txt', text: 'x'.repeat(5000), password: 'pw-123' }]);
    const full = await extract(large, { secrets: ['pw-123'], freeBytes: 1024 });
    expect(full.outcome).toEqual({
      status: 'failed',
      code: 'write-error',
      detail: 'Needs 4.88 KB of free space, but the disk has 1.00 KB.',
    });
    expectNothingWritten(full.outputPath);
  });

  it('stops a protected entry that unpacks to more than it says, while its password is checked', async () => {
    const input = join(await fresh('locked-bomb'), 'bomb.zip');
    const bytes = Buffer.from(
      await zipBytes([{ name: 'big.txt', text: 'a'.repeat(200_000), password: 'pw-123' }]),
    );
    // The central directory is what is read: there, the entry now says 1000 bytes.
    const central = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(bytes.readUInt32LE(central + 24)).toBe(200_000);
    bytes.writeUInt32LE(1000, central + 24);
    await writeFile(input, bytes);
    const { outcome, outputPath } = await extract(input, { secrets: ['pw-123'] });
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: SIZE_LIE });
    expectNothingWritten(outputPath);
  });

  it('says a damaged file, or one that is not a ZIP, is damaged', async () => {
    const root = await fresh('damaged');
    const fake = join(root, 'fake.zip');
    await writeFile(fake, 'this is not a zip archive at all');
    expect((await extract(fake)).outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a ZIP archive.',
    });

    // The names are fine; the data of one entry is not.
    const broken = join(root, 'broken.zip');
    const bytes = rawZip([{ name: 'a.txt', data: Buffer.alloc(5000, 0x62), method: 8 }]);
    bytes[40] ^= 0xff;
    bytes[41] ^= 0xff;
    await writeFile(broken, bytes);
    const { outcome, outputPath } = await extract(broken);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'Part of this archive is damaged, so it could not all be unpacked.',
    });
    expectNothingWritten(outputPath);
  });

  it('stops when cancelled and leaves nothing behind', async () => {
    const input = join(await fresh('cancel-zip'), 'big.zip');
    await makeZip(
      input,
      Array.from({ length: 40 }, (_, i) => ({ name: `f${i}.txt`, text: `${i}`.repeat(50_000) })),
    );
    const controller = new AbortController();
    const { outcome, outputPath } = await extract(input, {
      signal: controller.signal,
      wrap: (ctx) => ({
        ...ctx,
        progress: (jobId, value) => {
          if (value > 0.2) controller.abort();
          ctx.progress(jobId, value);
        },
      }),
    });
    expect(outcome).toEqual({ status: 'failed', code: 'cancelled', detail: 'Cancelled' });
    expect(existsSync(outputPath)).toBe(false);
  });
});

// ── Extract: through the add-on ────────────────────────────────────────────

describe('Extract without the 7-Zip add-on', () => {
  it.each(['a.7z', 'a.rar', 'a.tar.gz', 'a.tgz', 'a.iso'])(
    'says that %s needs the add-on, and touches nothing',
    async (name) => {
      const input = join(await fresh('no-addon'), name);
      await writeFile(input, 'never opened');
      const { outcome, outputPath } = await extract(input, { withoutAddon: true });
      expect(outcome).toEqual({
        status: 'failed',
        code: 'addon-missing',
        detail: 'Needs the 7-Zip add-on. Install it on the Add-Ons page, then try again.',
      });
      expectNothingWritten(outputPath);
    },
  );

  it('says a ZIP packed with another method needs it too', async () => {
    const input = join(await fresh('bzip2-zip'), 'other.zip');
    await writeFile(input, rawZip([{ name: 'a.txt', data: Buffer.from('x'), method: 12 }]));
    const { outcome, outputPath } = await extract(input, { withoutAddon: true });
    expect(outcome).toEqual({
      status: 'failed',
      code: 'addon-missing',
      detail:
        'Packed with a method that needs the 7-Zip add-on. Install it on the Add-Ons page, then try again.',
    });
    expectNothingWritten(outputPath);
  });
});

describe('reading a 7-Zip listing', () => {
  it('adds up sizes, and notices encryption, links, names that escape and names taken twice', () => {
    const reader = new ListingReader();
    const text = [
      'Path = x.tar',
      'Type = tar',
      '',
      '----------',
      'Path = a.txt',
      'Folder = -',
      'Size = 10',
      '',
      'Path = Docs',
      'Folder = +',
      'Size = 0',
      '',
      'Path = docs\\A.TXT',
      'Folder = -',
      'Size = 5',
      'Symbolic Link = ',
      '',
    ].join('\r\n');
    // In two pieces, split inside a line.
    reader.push(Buffer.from(text.slice(0, 37)));
    reader.push(Buffer.from(text.slice(37)));
    expect(reader.end()).toEqual({
      type: 'tar',
      entries: 3,
      bytes: 15,
      sizesKnown: true,
      encrypted: false,
      escapes: false,
      links: false,
      renamed: false,
      numbered: false,
    });

    const odd = new ListingReader();
    odd.push(
      Buffer.from(
        [
          '----------',
          'Path = ..\\evil',
          '',
          'Path = l',
          'Symbolic Link = /etc/passwd',
          '',
          'Path = s',
          'Encrypted = +',
          '',
          'Path = q?.txt',
          '',
          'Path = Q?.TXT',
          '',
        ].join('\n'),
      ),
    );
    expect(odd.end()).toMatchObject({
      entries: 5,
      sizesKnown: false,
      escapes: true,
      links: true,
      encrypted: true,
      renamed: true,
      numbered: true,
    });
  });

  it('does not trust the sizes of gzip, or of a stream that states none', () => {
    const read = (lines: string[]) => {
      const reader = new ListingReader();
      reader.push(Buffer.from(lines.join('\n')));
      return reader.end();
    };
    // gzip keeps only the size after the last whole 4 GB.
    expect(read(['Type = gzip', '----------', 'Path = big.tar', 'Size = 1000', ''])).toMatchObject({
      type: 'gzip',
      entries: 1,
      bytes: 1000,
      sizesKnown: false,
    });
    // An ".lzma" stream: no name, no size.
    expect(
      read(['Type = lzma', '----------', 'Size = ', 'Packed Size = ', 'Method = LZMA:23', '']),
    ).toMatchObject({ type: 'lzma', entries: 1, bytes: 0, sizesKnown: false });
    expect(read(['Type = xz', '----------', 'Path = a.tar', 'Size = 7', ''])).toMatchObject({
      type: 'xz',
      bytes: 7,
      sizesKnown: true,
    });
  });
});

describe.skipIf(!SEVEN_ZIP_FILE)('Extract with the 7-Zip add-on', () => {
  const tree: TreeEntry[] = [
    { name: 'docs/' },
    { name: 'docs/readme.txt', text: 'read me first\n'.repeat(200), date: when },
    { name: 'docs/données été 文件.txt', text: 'accents and 文件', date: when },
    { name: 'empty.txt', text: '', date: when },
  ];
  let source = '';
  let tar = '';

  beforeAll(async () => {
    source = await fresh('source');
    await writeTree(source, tree);
    tar = join(await fresh('tar'), 'bundle.tar');
    const made = await exec(sevenZip, ['a', '-ttar', '-y', '-bd', '-sccUTF-8', '--', tar, '.'], {
      cwd: source,
    });
    expect(made.code).toBe(0);
  });

  /** Packs the tar with 7-Zip into another format. */
  async function pack(type: string, name: string): Promise<string> {
    const archive = join(await fresh(type), name);
    const made = await exec(sevenZip, ['a', `-t${type}`, '-y', '-bd', '--', archive, tar]);
    expect(made.code, made.stderr).toBe(0);
    return archive;
  }

  async function expectUnpacked(input: string, expected = tree): Promise<void> {
    const { outcome, outputPath } = await extract(input);
    expect(outcome, input).toMatchObject({ status: 'done', detail: '3 files.' });
    expectTree(await readTree(outputPath), expected);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  }

  it('unpacks a 7z archive', async () => {
    const archive = join(await fresh('7z'), 'files.7z');
    await make7z(sevenZip, archive, source);
    await expectUnpacked(archive);
  });

  it('unpacks a RAR archive', async () => {
    const archive = join(await fresh('rar'), 'files.rar');
    await makeRar(archive, tree);
    await expectUnpacked(archive);
  });

  it('unpacks a tar archive', async () => {
    await expectUnpacked(tar);
  });

  it.each([
    ['gzip', 'bundle.tar.gz'],
    ['gzip', 'bundle.tgz'],
    ['bzip2', 'bundle.tar.bz2'],
    ['bzip2', 'bundle.tbz2'],
    ['xz', 'bundle.tar.xz'],
    ['xz', 'bundle.txz'],
  ])('unpacks a tar compressed with %s (%s) in one go', async (type, name) => {
    await expectUnpacked(await pack(type, name));
  });

  it('unpacks a tar compressed with Zstandard', async () => {
    const archive = join(await fresh('zst'), 'bundle.tar.zst');
    await writeFile(archive, zstdCompressSync(await readFile(tar)));
    await expectUnpacked(archive);
  });

  it('unpacks one compressed file that is not a tar', async () => {
    const root = await fresh('gz');
    const archive = join(root, 'notes.txt.gz');
    await writeFile(archive, gzipSync(Buffer.from('just one file')));
    const { outcome, outputPath } = await extract(archive);
    expect(outcome).toMatchObject({ status: 'done', detail: '1 file.' });
    expect(await readdir(outputPath)).toEqual(['notes.txt']);
    expect(await readFile(join(outputPath, 'notes.txt'), 'utf8')).toBe('just one file');
  });

  it('unpacks an LZMA stream, which names no file inside', async () => {
    const root = await fresh('lzma');
    const archive = join(root, 'note.txt.lzma');
    // "lzma alone body", packed by Python's lzma module (FORMAT_ALONE).
    await writeFile(
      archive,
      Buffer.from('XQAAgAD//////////wA2HondfUkUk7ySt0gLZj0I0qzG///DnQAA', 'base64'),
    );
    const { outcome, outputPath } = await extract(archive);
    expect(outcome).toMatchObject({ status: 'done', detail: '1 file.' });
    expect(await readdir(outputPath)).toEqual(['note.txt']);
    expect(await readFile(join(outputPath, 'note.txt'), 'utf8')).toBe('lzma alone body');
  });

  it('unpacks a cpio archive', async () => {
    const archive = join(await fresh('cpio'), 'bundle.cpio');
    const entry = (name: string, data: Buffer, ino: number): Buffer => {
      const named = Buffer.from(`${name}\0`);
      const fields = [ino, 0o100644, 0, 0, 1, 1700000000, data.length, 0, 0, 0, 0, named.length, 0];
      const header = Buffer.from(
        `070701${fields.map((v) => v.toString(16).padStart(8, '0')).join('')}`,
      );
      const pad = (length: number): Buffer => Buffer.alloc((4 - (length % 4)) % 4);
      return Buffer.concat([
        header,
        named,
        pad(header.length + named.length),
        data,
        pad(data.length),
      ]);
    };
    await writeFile(
      archive,
      Buffer.concat([
        entry('dir/in cpio.txt', Buffer.from('cpio body'), 1),
        entry('TRAILER!!!', Buffer.alloc(0), 0),
        Buffer.alloc(512),
      ]),
    );
    const { outcome, outputPath } = await extract(archive);
    expect(outcome).toMatchObject({ status: 'done', detail: '1 file.' });
    expect(await readFile(join(outputPath, 'dir', 'in cpio.txt'), 'utf8')).toBe('cpio body');
  });

  it('stops an archive that unpacks to more than it says, and keeps nothing', async () => {
    // A tar cannot lie about its sizes, so the listing is made to: every size
    // it gives is cut to one byte on the way in.
    const root = await fresh('7z-lie');
    await writeFile(join(root, 'big.bin'), Buffer.alloc(24 * 1024 * 1024, 0x61));
    const archive = join(await fresh('7z-lie-archive'), 'big.7z');
    await make7z(sevenZip, archive, root);
    const { outcome, outputPath } = await extract(archive, {
      wrap: (ctx) => ({
        ...ctx,
        exec: (file, args, options) =>
          ctx.exec(file, args, {
            ...options,
            onStdout:
              args[0] === 'l'
                ? (chunk) =>
                    options?.onStdout?.(
                      Buffer.from(chunk.toString('utf8').replace(/^Size = \d+/gm, 'Size = 1')),
                    )
                : options?.onStdout,
          }),
      }),
    });
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: SIZE_LIE });
    expectNothingWritten(outputPath);
  });

  it('unpacks a ZIP packed with a method only 7-Zip opens', async () => {
    const archive = join(await fresh('bzip2-zip'), 'bzip2.zip');
    const made = await exec(
      sevenZip,
      ['a', '-tzip', '-mm=BZip2', '-y', '-bd', '-sccUTF-8', '--', archive, '.'],
      {
        cwd: source,
      },
    );
    expect(made.code).toBe(0);
    await expectUnpacked(archive);
  });

  it.skipIf(process.platform !== 'win32')('unpacks a Windows cabinet', async () => {
    const root = await fresh('cab');
    const file = join(root, 'inside.txt');
    await writeFile(file, 'in a cabinet');
    const cab = join(root, 'packed.cab');
    const made = await exec('makecab', [file, cab]);
    if (made.code !== 0) return; // makecab is part of Windows, but may be missing
    const { outcome, outputPath } = await extract(cab);
    expect(outcome).toMatchObject({ status: 'done', detail: '1 file.' });
    expect(await readFile(join(outputPath, 'inside.txt'), 'utf8')).toBe('in a cabinet');
  });

  /**
   * What 7-Zip is run with: its arguments, and what it is told on standard
   * input. A password must only ever be in the second.
   */
  function recording(runs: { args: string[]; stdin: string }[]) {
    return (ctx: JobContext): JobContext => ({
      ...ctx,
      exec: (file, args, options) => {
        runs.push({ args: [...args], stdin: String(options?.stdin ?? '') });
        return ctx.exec(file, args, options);
      },
    });
  }

  /** Asks without a password, with a wrong one, then with the right one among others. */
  async function expectOpenedWith(archive: string, password: string): Promise<void> {
    const none = await extract(archive);
    expect(none.outcome).toEqual(NEEDS_PASSWORD);
    expectNothingWritten(none.outputPath);

    const wrong = await extract(archive, { secrets: [`${password}x`] });
    expect(wrong.outcome).toEqual(WRONG_PASSWORD);
    expectNothingWritten(wrong.outputPath);

    const runs: { args: string[]; stdin: string }[] = [];
    const { outcome, outputPath } = await extract(archive, {
      secrets: ['not it', password, 'never reached'],
      wrap: recording(runs),
    });
    expect(outcome, archive).toMatchObject({ status: 'done', detail: '3 files.' });
    expectTree(await readTree(outputPath), tree);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
    expectNoPassword(outcome, 'not it', password, 'never reached');
    for (const run of runs) {
      expect(run.args.join(' ')).not.toContain('not it');
      expect(run.args.join(' ')).not.toContain(password.trim());
      expect(run.args.some((arg) => arg.startsWith('-p'))).toBe(false);
    }
    expect(runs.map((run) => run.stdin)).toContain(`${password}\n`);
    expect(runs.map((run) => run.stdin)).not.toContain('never reached\n');
  }

  it.each([
    ['its contents', false],
    ['its names too', true],
  ])('unpacks a 7z archive with a password on %s', async (_, hideNames) => {
    const archive = join(await fresh('7z-locked'), 'locked.7z');
    await make7z(sevenZip, archive, source, { password: 'pw-123', hideNames });
    await expectOpenedWith(archive, 'pw-123');
  });

  it.each([
    ['its contents', false],
    ['its names too', true],
  ])('unpacks a RAR archive with a password on %s', async (_, hideNames) => {
    const archive = join(await fresh('rar-locked'), 'locked.rar');
    await makeRar(archive, tree, { password: 'pw-123', hideNames });
    await expectOpenedWith(archive, 'pw-123');
  });

  it('takes a password with spaces and letters of any language exactly as typed', async () => {
    const password = '  mot de passe été 密码 ✓  ';
    const archive = join(await fresh('7z-unicode'), 'locked.7z');
    await make7z(sevenZip, archive, source, { password, hideNames: true });
    const trimmed = await extract(archive, { secrets: [password.trim()] });
    expect(trimmed.outcome).toEqual(WRONG_PASSWORD);
    expectNothingWritten(trimmed.outputPath);
    await expectOpenedWith(archive, password);
  });

  it('skips a password that cannot be sent on one line, and tries the next', async () => {
    const archive = join(await fresh('7z-zero'), 'locked.7z');
    await make7z(sevenZip, archive, source, { password: 'pw-123', hideNames: true });
    const runs: { args: string[]; stdin: string }[] = [];
    const { outcome } = await extract(archive, {
      secrets: ['pw-123\0with a zero', 'pw-123'],
      wrap: recording(runs),
    });
    expect(outcome).toMatchObject({ status: 'done', detail: '3 files.' });
    expect(runs.some((run) => run.stdin.includes('\0'))).toBe(false);
  });

  it('refuses a protected RAR holding a link, once its names can be read', async () => {
    const archive = join(await fresh('rar-locked-link'), 'links.rar');
    await makeRar(
      archive,
      [
        { name: 'ok.txt', text: 'ok' },
        { name: 'shortcut', linkTo: '../../outside.txt' },
      ],
      { password: 'pw-123', hideNames: true },
    );
    const { outcome, outputPath } = await extract(archive, { secrets: ['pw-123'] });
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: LINKS });
    expectNothingWritten(outputPath);
  });

  it('stops a protected archive that unpacks to more than it says', async () => {
    const root = await fresh('7z-locked-lie');
    await writeFile(join(root, 'big.bin'), Buffer.alloc(4 * 1024 * 1024, 0x61));
    const archive = join(await fresh('7z-locked-lie-archive'), 'big.7z');
    await make7z(sevenZip, archive, root, { password: 'pw-123', hideNames: true });
    const { outcome, outputPath } = await extract(archive, {
      secrets: ['pw-123'],
      wrap: (ctx) => ({
        ...ctx,
        exec: (file, args, options) =>
          ctx.exec(file, args, {
            ...options,
            onStdout:
              args[0] === 'l'
                ? (chunk) =>
                    options?.onStdout?.(
                      Buffer.from(chunk.toString('utf8').replace(/^Size = \d+/gm, 'Size = 1')),
                    )
                : options?.onStdout,
          }),
      }),
    });
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: SIZE_LIE });
    expectNothingWritten(outputPath);
  });

  it('unpacks a protected ZIP packed with a method only 7-Zip opens', async () => {
    const archive = join(await fresh('zip-7z-aes'), 'locked.zip');
    const made = await exec(
      sevenZip,
      [
        'a',
        '-tzip',
        '-mem=AES256',
        '-mm=BZip2',
        '-p',
        '-y',
        '-bd',
        '-sccUTF-8',
        '--',
        archive,
        '.',
      ],
      { cwd: source, stdin: 'pw-123\n' },
    );
    expect(made.code, made.stderr).toBe(0);
    await expectOpenedWith(archive, 'pw-123');
  });

  it.each([['../evil.txt'], ['/abs-evil.txt'], ['a/../../evil.txt']])(
    'refuses a tar holding "%s", which 7-Zip would quietly put somewhere else',
    async (name) => {
      const root = await fresh('tar-escape');
      const archive = join(root, 'harmful.tar');
      await writeFile(
        archive,
        rawTar([
          { name: 'ok.txt', text: 'ok' },
          { name, text: 'evil' },
        ]),
      );
      const { outcome, outputPath } = await extract(archive);
      expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: ESCAPES });
      expectNothingWritten(outputPath);
      expect(existsSync(join(root, 'evil.txt'))).toBe(false);
    },
  );

  it.each([['../../outside.txt'], ['ok.txt']])('refuses a tar holding a link to %s', async (to) => {
    const archive = join(await fresh('tar-link'), 'links.tar');
    await writeFile(
      archive,
      rawTar([
        { name: 'ok.txt', text: 'ok' },
        { name: 'shortcut', linkTo: to },
      ]),
    );
    const { outcome, outputPath } = await extract(archive);
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: LINKS });
    expectNothingWritten(outputPath);
  });

  it('refuses a RAR holding a link', async () => {
    const archive = join(await fresh('rar-link'), 'links.rar');
    await makeRar(archive, [
      { name: 'ok.txt', text: 'ok' },
      { name: 'shortcut', linkTo: '../../outside.txt' },
    ]);
    const { outcome, outputPath } = await extract(archive);
    expect(outcome).toEqual({ status: 'failed', code: 'unsafe', detail: LINKS });
    expectNothingWritten(outputPath);
  });

  it.skipIf(process.platform !== 'win32')(
    'keeps both of two names that differ only in case',
    async () => {
      const archive = join(await fresh('tar-case'), 'case.tar');
      await writeFile(
        archive,
        rawTar([
          { name: 'Read.txt', text: 'first' },
          { name: 'read.txt', text: 'second' },
          { name: 'a:b.txt', text: 'colon' },
        ]),
      );
      const { outcome, outputPath } = await extract(archive);
      expect(outcome).toMatchObject({
        status: 'done',
        detail:
          '3 files. Some names held characters Windows cannot use; they became “_”. Some names were taken twice and were numbered.',
      });
      const names = (await readdir(outputPath)).sort();
      expect(names).toHaveLength(3);
      expect(names).toContain('Read.txt');
      expect(names).toContain('a_b.txt');
    },
  );

  it('says a damaged file is damaged', async () => {
    const archive = join(await fresh('7z-damaged'), 'broken.7z');
    await writeFile(archive, 'not an archive of any kind');
    const { outcome, outputPath } = await extract(archive);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really an archive.',
    });
    expectNothingWritten(outputPath);
  });

  it('refuses before writing when the files would not fit on the disk', async () => {
    const { outcome, outputPath } = await extract(tar, { freeBytes: 100 });
    expect(outcome).toMatchObject({ status: 'failed', code: 'write-error' });
    expect('detail' in outcome && outcome.detail).toMatch(
      /^Needs .+ of free space, but the disk has 100 B\.$/,
    );
    expectNothingWritten(outputPath);
  });

  it('stops when cancelled and leaves nothing behind', async () => {
    const root = await fresh('7z-cancel');
    const big = join(root, 'big');
    await mkdir(big);
    for (let i = 0; i < 6; i += 1) {
      await writeFile(
        join(big, `f${i}.bin`),
        Buffer.from(Array.from({ length: 4 * 1024 * 1024 }, (_, j) => (j * (i + 3)) % 251)),
      );
    }
    const archive = join(root, 'big.7z');
    await make7z(sevenZip, archive, big);
    const controller = new AbortController();
    const { outcome, outputPath } = await extract(archive, {
      signal: controller.signal,
      wrap: (ctx) => ({
        ...ctx,
        exec: (file, args, options) => {
          // Stop as soon as the unpacking itself starts.
          if (args[0] === 'x') setTimeout(() => controller.abort(), 50);
          return ctx.exec(file, args, options);
        },
      }),
    });
    expect(outcome).toEqual({ status: 'failed', code: 'cancelled', detail: 'Cancelled' });
    // The main process removes the half-done folder of a stopped task; this
    // one removes it itself too.
    expect(existsSync(outputPath)).toBe(false);
  });
});
