import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { unlockManifest } from '@shared/tools/unlock';
import type { JobContext } from '../src/engine/context';
import { runTask } from '../src/engine/run-task';
import { testContext, type TestContext } from './helpers/context';
import { makeRar, type RarFixtureEntry } from './helpers/rar';
import {
  byName,
  installSevenZip,
  make7z,
  read7z,
  SEVEN_ZIP_FILE,
  writeTree,
  type TreeEntry,
} from './helpers/seven-zip';
import { listZip } from './helpers/zip';

// The real unlock processor on 7z and RAR archives, through the real 7-Zip.
//
// 7-Zip is an add-on and not in the repository, so most of this needs the
// mirror file (see helpers/seven-zip.ts) and is skipped without it. The 7z
// archives are made with 7-Zip itself; the RAR ones are built by hand
// (helpers/rar.ts), since nothing here can write RAR.

const AS_ZIP = 'Saved as a ZIP archive, because only WinRAR itself can write RAR.';
const LINKS = 'Contains links to other files, which cannot be carried over into a copy.';

let dir: string;
let sevenZip = '';
let source: string;
let count = 0;

const when = new Date(2021, 4, 17, 10, 30, 0);
const contents: TreeEntry[] = byName([
  { name: 'docs/' },
  { name: 'docs/readme.txt', text: 'read me first\n'.repeat(200), date: when },
  { name: 'docs/données été 文件.txt', text: 'accents and 文件', date: when },
  { name: '.hidden', text: 'starts with a dot', date: when },
  { name: 'empty folder/' },
  { name: 'empty.txt', text: '', date: when },
]);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-unlock-archive-'));
  source = join(dir, 'source');
  await writeTree(source, contents);
  if (SEVEN_ZIP_FILE) sevenZip = await installSevenZip(join(dir, '7-zip'));
}, 60_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

interface Run {
  outcome: Outcome;
  outputPath: string;
  ctx: TestContext;
}

async function unlock(
  inputPath: string,
  secrets: string[],
  options: {
    copyUnprotected?: boolean;
    signal?: AbortSignal;
    withoutAddon?: boolean;
    /** Lets a test watch or change what the processor is given. */
    wrap?: (ctx: TestContext) => JobContext;
  } = {},
): Promise<Run> {
  count += 1;
  const taskOptions = { copyUnprotected: options.copyUnprotected ?? false };
  const ext = unlockManifest.outputExt(extname(inputPath), taskOptions);
  const outputPath = join(dir, 'output', `${count}${ext}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'unlock',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: taskOptions,
  };
  const ctx = testContext({
    secrets,
    signal: options.signal,
    addons: options.withoutAddon ? {} : { '7zip': { '7z': sevenZip } },
  });
  const outcome = await runTask(task, options.wrap ? options.wrap(ctx) : ctx);
  return { outcome, outputPath, ctx };
}

/** Nothing was written where the copy would go: not the copy, not the folder it is made in. */
function expectNothingWritten(outputPath: string): void {
  expect(existsSync(outputPath)).toBe(false);
  expect(existsSync(`${outputPath}.partial`)).toBe(false);
}

function expectSameAs(expected: readonly TreeEntry[], found: readonly TreeEntry[]): void {
  expect(found.map((entry) => entry.name)).toEqual(expected.map((entry) => entry.name));
  for (const [index, entry] of found.entries()) {
    const original = expected[index]!;
    expect(entry.text).toBe(original.text);
    // A ZIP archive keeps times to two seconds.
    if (original.date) {
      expect(Math.abs(entry.date!.getTime() - original.date.getTime())).toBeLessThanOrEqual(2000);
    }
  }
}

describe('without the add-on', () => {
  it.each(['archive.7z', 'archive.rar'])(
    'says that %s needs the add-on, and touches nothing',
    async (name) => {
      const input = join(dir, `no-addon-${name}`);
      await writeFile(input, 'whatever this is, it is never opened');
      const { outcome, outputPath } = await unlock(input, ['pw'], { withoutAddon: true });
      expect(outcome).toEqual({
        status: 'failed',
        code: 'addon-missing',
        detail: 'Needs the 7-Zip add-on. Install it on the Add-Ons page, then try again.',
      });
      expectNothingWritten(outputPath);
    },
  );

  it('plans the copy of a RAR as a ZIP, and of everything else as what it was', () => {
    expect(unlockManifest.outputExt('.rar', unlockManifest.defaults)).toBe('.zip');
    expect(unlockManifest.outputExt('.RAR', unlockManifest.defaults)).toBe('.zip');
    expect(unlockManifest.outputExt('.7z', unlockManifest.defaults)).toBe('.7z');
    expect(unlockManifest.outputExt('.zip', unlockManifest.defaults)).toBe('.zip');
    expect(unlockManifest.outputExt('.pdf', unlockManifest.defaults)).toBe('.pdf');
  });
});

describe.skipIf(!SEVEN_ZIP_FILE)('7z archives', () => {
  async function locked(name: string, password: string, hideNames = false): Promise<string> {
    const archive = join(dir, name);
    await make7z(sevenZip, archive, source, { password, hideNames });
    return archive;
  }

  async function expectUnlockedCopy(outputPath: string): Promise<void> {
    const copy = await read7z(sevenZip, outputPath, join(dir, 'read-back', String(count)));
    expect(copy.encrypted).toBe(false);
    expectSameAs(contents, copy.entries);
  }

  it.each([
    ['its files', false],
    ['its files and their names', true],
  ])('rewrites an archive that has %s encrypted as one with no password', async (_what, names) => {
    const input = await locked(`locked-${names}.7z`, 'open sesame', names);
    const before = await readFile(input);
    const { outcome, outputPath } = await unlock(input, ['open sesame']);

    expect(outcome).toMatchObject({ status: 'done' });
    expect(outcome.status === 'done' && outcome.detail).toBeFalsy();
    await expectUnlockedCopy(outputPath);
    // The original is untouched and still protected.
    expect(Buffer.compare(before, await readFile(input))).toBe(0);
    await expect(read7z(sevenZip, input, join(dir, 'still-locked', String(count)))).rejects.toThrow(
      /does not open without a password/,
    );
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it.each([
    ['spaces at both ends', '  two words here  '],
    ['accented letters', 'pässwörd'],
    ['Chinese', '密码一二三'],
    ['quotes and symbols', `it's "x" & <y> %z% \\ ^`],
    ['the look of a command-line switch', '-pnot-this -o/tmp --'],
  ])('accepts a password with %s', async (_what, password) => {
    const input = await locked(`awkward-${count}.7z`, password, true);
    const { outcome, outputPath } = await unlock(input, [password]);
    expect(outcome.status).toBe('done');
    await expectUnlockedCopy(outputPath);
  });

  it('tries several passwords in order', async () => {
    const input = await locked('several.7z', 'third');
    const { outcome, outputPath } = await unlock(input, ['first', 'second', 'third']);
    expect(outcome.status).toBe('done');
    await expectUnlockedCopy(outputPath);
  });

  it.each([false, true])(
    'reports a wrong password and writes nothing (names encrypted: %s)',
    async (names) => {
      const input = await locked(`wrong-${names}.7z`, 'right', names);
      const { outcome, outputPath } = await unlock(input, ['nope', 'nor this']);
      expect(outcome).toEqual({
        status: 'failed',
        code: 'wrong-password',
        detail: 'None of your 2 passwords opened this file.',
      });
      expectNothingWritten(outputPath);
      expect(JSON.stringify(outcome)).not.toContain('nope');
    },
  );

  it('asks for a password when none was given', async () => {
    const input = await locked('needs.7z', 'right', true);
    const { outcome, outputPath } = await unlock(input, []);
    expect(outcome).toMatchObject({ status: 'failed', code: 'password-needed' });
    expectNothingWritten(outputPath);
  });

  it('sets aside a password that cannot be typed at a prompt, rather than send half of it', async () => {
    const input = await locked('line-break.7z', 'right');
    const { outcome } = await unlock(input, ['right\nand more', 'ri\0ght']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'wrong-password' });
  });

  it('gives the password on standard input, never on the command line', async () => {
    const password = 'only-ever-on-stdin';
    const input = await locked('stdin.7z', password, true);
    const calls: Array<{ args: readonly string[]; stdin: string }> = [];
    const { outcome } = await unlock(input, ['a wrong one first', password], {
      wrap: (ctx) => ({
        ...ctx,
        exec: (file, args, execOptions) => {
          calls.push({ args, stdin: String(execOptions?.stdin ?? '') });
          return ctx.exec(file, args, execOptions);
        },
      }),
    });

    expect(outcome.status).toBe('done');
    const commandLines = calls.map((call) => call.args.join(' '));
    expect(commandLines.join('\n')).not.toContain(password);
    expect(commandLines.join('\n')).not.toContain('a wrong one first');
    expect(calls.map((call) => call.stdin)).toContain(`${password}\n`);
    // A file's name can never be read as a switch either: every path comes
    // after the mark that ends the switches.
    for (const call of calls) {
      expect(call.args).toContain('--');
      const switches = call.args.slice(0, call.args.indexOf('--'));
      expect(switches.some((arg) => arg.includes(dir))).toBe(false);
    }
  });

  it('skips an archive with no password, or copies it when asked to', async () => {
    const input = join(dir, 'open.7z');
    await make7z(sevenZip, input, source);
    const skipped = await unlock(input, ['whatever']);
    expect(skipped.outcome).toMatchObject({ status: 'skipped', code: 'not-protected' });
    expectNothingWritten(skipped.outputPath);

    const copied = await unlock(input, [], { copyUnprotected: true });
    expect(copied.outcome).toMatchObject({
      status: 'done',
      code: 'not-protected',
      detail: 'Was not locked. Copied as it is.',
    });
    expect(Buffer.compare(await readFile(copied.outputPath), await readFile(input))).toBe(0);
  });

  it('reports a file that is not a 7z archive', async () => {
    const input = join(dir, 'fake.7z');
    await writeFile(input, 'not an archive of any kind '.repeat(100));
    const { outcome, outputPath } = await unlock(input, ['pw']);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a 7z archive.',
    });
    expectNothingWritten(outputPath);
  });

  it('reports an archive that has been cut short', async () => {
    const input = await locked('cut.7z', 'pw');
    const whole = await readFile(input);
    await writeFile(input, whole.subarray(0, Math.floor(whole.length / 2)));
    const { outcome, outputPath } = await unlock(input, ['pw']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expectNothingWritten(outputPath);
  });

  describe('a larger archive', () => {
    let big: string;

    beforeAll(async () => {
      const from = join(dir, 'big-source');
      await mkdir(from);
      for (let index = 0; index < 12; index += 1) {
        await writeFile(join(from, `part-${index}.txt`), `${index} line of text\n`.repeat(250_000));
      }
      big = join(dir, 'big.7z');
      await make7z(sevenZip, big, from, { password: 'pw' });
    }, 60_000);

    it('reports progress that only moves forward, through unpacking and packing', async () => {
      const { outcome, outputPath, ctx } = await unlock(big, ['pw']);
      expect(outcome.status).toBe('done');
      expect(ctx.values.length).toBeGreaterThan(0);
      expect([...ctx.values].sort((a, b) => a - b)).toEqual(ctx.values);
      expect(ctx.values[0]).toBeGreaterThanOrEqual(0);
      // Packing is the second half, and the row is only full once the copy is in place.
      expect(ctx.values.at(-1)).toBeGreaterThanOrEqual(0.5);
      expect(ctx.values.at(-1)).toBeLessThan(1);
      const copy = await read7z(sevenZip, outputPath, join(dir, 'read-back', 'big'));
      expect(copy.entries).toHaveLength(12);
    });

    it('stops part-way when cancelled, and clears up after itself', async () => {
      const controller = new AbortController();
      const { outcome, outputPath } = await unlock(big, ['pw'], {
        signal: controller.signal,
        wrap: (ctx) => ({
          ...ctx,
          // The first sign of life from 7-Zip: it is unpacking by now.
          progress: () => controller.abort(),
        }),
      });
      expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
      expectNothingWritten(outputPath);
    });
  });

  it('does nothing at all when cancelled before it starts', async () => {
    const controller = new AbortController();
    controller.abort();
    const input = await locked('cancel.7z', 'pw');
    const { outcome, outputPath } = await unlock(input, ['pw'], { signal: controller.signal });
    expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
    expectNothingWritten(outputPath);
  });
});

describe.skipIf(!SEVEN_ZIP_FILE)('RAR archives', () => {
  const files: RarFixtureEntry[] = contents.map((entry) => ({ ...entry, date: when }));

  async function expectZipCopy(outputPath: string): Promise<void> {
    expect(extname(outputPath)).toBe('.zip');
    // Read with a different program from the one that wrote it, and no password.
    const listing = await listZip(outputPath);
    expect(listing.entries.every((entry) => !entry.encrypted)).toBe(true);
    expectSameAs(contents, byName(listing.entries));
  }

  it.each([
    ['its files', false],
    ['its files and their names', true],
  ])('writes an archive that has %s encrypted as a ZIP with no password', async (_what, names) => {
    const input = join(dir, `locked-${names}.rar`);
    await makeRar(input, files, { password: 'rar pässwörd 密码', hideNames: names });
    const before = await readFile(input);
    const { outcome, outputPath } = await unlock(input, ['not it', 'rar pässwörd 密码']);

    expect(outcome).toMatchObject({ status: 'done', detail: AS_ZIP });
    expect(outcome.status === 'done' && outcome.code).toBeFalsy();
    await expectZipCopy(outputPath);
    expect(Buffer.compare(before, await readFile(input))).toBe(0);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it.each([false, true])(
    'reports a wrong password and writes nothing (names encrypted: %s)',
    async (names) => {
      const input = join(dir, `wrong-${names}.rar`);
      await makeRar(input, files, { password: 'right', hideNames: names });
      const wrong = await unlock(input, ['nope']);
      expect(wrong.outcome).toEqual({
        status: 'failed',
        code: 'wrong-password',
        detail: 'The password did not open this file.',
      });
      expectNothingWritten(wrong.outputPath);

      const none = await unlock(input, []);
      expect(none.outcome).toMatchObject({ status: 'failed', code: 'password-needed' });
      expectNothingWritten(none.outputPath);
    },
  );

  it('skips an archive with no password, or writes it as a ZIP when asked to', async () => {
    const input = join(dir, 'open.rar');
    await makeRar(input, files);
    const skipped = await unlock(input, ['whatever']);
    expect(skipped.outcome).toMatchObject({ status: 'skipped', code: 'not-protected' });
    expectNothingWritten(skipped.outputPath);

    // It cannot be copied as it is: the copy was promised as a ZIP.
    const copied = await unlock(input, [], { copyUnprotected: true });
    expect(copied.outcome).toMatchObject({
      status: 'done',
      code: 'not-protected',
      detail: `Was not locked. ${AS_ZIP}`,
    });
    await expectZipCopy(copied.outputPath);
  });

  it('reports a file that is not a RAR archive', async () => {
    const input = join(dir, 'fake.rar');
    await writeFile(input, 'not an archive of any kind '.repeat(100));
    const { outcome, outputPath } = await unlock(input, ['pw']);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a RAR archive.',
    });
    expectNothingWritten(outputPath);
  });

  it('refuses an archive that holds a link, wherever the link leads', async () => {
    // Packing follows links. One left in place would put whatever it points at
    // on this computer into the copy.
    const outside = join(dir, 'outside.txt');
    await writeFile(outside, 'NOT-FROM-THE-ARCHIVE');
    for (const linkTo of ['real.txt', '../outside.txt', outside]) {
      const input = join(dir, `link-${count}.rar`);
      await makeRar(
        input,
        [
          { name: 'real.txt', text: 'really in the archive', date: when },
          { name: 'link.txt', linkTo, date: when },
        ],
        { password: 'pw' },
      );
      const { outcome, outputPath } = await unlock(input, ['pw']);
      expect(outcome).toEqual({ status: 'failed', code: 'unsupported', detail: LINKS });
      expectNothingWritten(outputPath);
    }
  });
});

describe('tidiness', () => {
  it('leaves nothing half-made behind after the whole suite', async () => {
    const out = join(dir, 'output');
    const leftovers = existsSync(out)
      ? (await readdir(out)).filter((name) => name.endsWith('.partial'))
      : [];
    expect(leftovers).toEqual([]);
  });
});
