import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import officeCrypto from 'officecrypto-tool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import { listZip, makeZip, officePackage, type ZipFixtureEntry } from './helpers/zip';

// The real unlock processor on Office documents and ZIP archives protected here.

let dir: string;
let count = 0;
let plainPackage: Buffer;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-unlock-oz-'));
  plainPackage = Buffer.from(await officePackage());
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function unlock(
  inputPath: string,
  secrets: string[],
  options: { copyUnprotected?: boolean; signal?: AbortSignal } = {},
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const outputPath = join(dir, 'output', `${count}${inputPath.slice(inputPath.lastIndexOf('.'))}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'unlock',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: { copyUnprotected: options.copyUnprotected ?? false },
  };
  const outcome = await runTask(task, testContext({ secrets, signal: options.signal }));
  return { outcome, outputPath };
}

async function officeFile(
  name: string,
  password: string | null,
  type?: 'standard',
): Promise<string> {
  const path = join(dir, name);
  const content =
    password === null
      ? plainPackage
      : officeCrypto.encrypt(plainPackage, type ? { password, type } : { password });
  await writeFile(path, content);
  return path;
}

describe('Office documents', () => {
  it('unlocks a document, giving back exactly the package that was protected', async () => {
    const input = await officeFile('report.docx', 'open sesame');
    const before = await readFile(input);
    const { outcome, outputPath } = await unlock(input, ['open sesame']);

    expect(outcome).toMatchObject({ status: 'done' });
    expect(outcome.status === 'done' && outcome.detail).toBeFalsy();
    expect(Buffer.compare(await readFile(outputPath), plainPackage)).toBe(0);
    expect(officeCrypto.isEncrypted(await readFile(outputPath))).toBe(false);
    // The original is untouched and still protected.
    expect(Buffer.compare(before, await readFile(input))).toBe(0);
  });

  it('handles the older "standard" protection too', async () => {
    const input = await officeFile('standard.xlsx', 'pw', 'standard');
    const { outcome, outputPath } = await unlock(input, ['pw']);
    expect(outcome.status).toBe('done');
    expect(Buffer.compare(await readFile(outputPath), plainPackage)).toBe(0);
  });

  it.each([
    ['spaces', 'two words here'],
    ['accented letters', 'pässwörd'],
    ['Chinese', '密码一二三'],
    ['quotes and symbols', `it's "x" & <y> %z%`],
  ])('accepts a password with %s', async (_what, password) => {
    const input = await officeFile(`awkward-${count}.pptx`, password);
    expect((await unlock(input, [password])).outcome.status).toBe('done');
  });

  it('tries several passwords in order', async () => {
    const input = await officeFile('several.docx', 'third');
    expect((await unlock(input, ['first', 'second', 'third'])).outcome.status).toBe('done');
  });

  it('reports a wrong password and writes nothing', async () => {
    const input = await officeFile('wrong.docx', 'right');
    const { outcome, outputPath } = await unlock(input, ['nope', 'nor this']);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'wrong-password',
      detail: 'None of your 2 passwords opened this file.',
    });
    expect(existsSync(outputPath)).toBe(false);
    expect(JSON.stringify(outcome)).not.toContain('nope');
  });

  it('asks for a password when none was given', async () => {
    const input = await officeFile('needs.docx', 'right');
    expect((await unlock(input, [])).outcome).toMatchObject({ code: 'password-needed' });
  });

  it('opens a workbook that Excel itself opens without asking', async () => {
    // Structure-protected and read-only-recommended workbooks are encrypted
    // with a fixed, published password that Excel applies silently.
    const input = await officeFile('structure.xlsx', 'VelvetSweatshop');
    const { outcome, outputPath } = await unlock(input, []);
    expect(outcome).toMatchObject({ status: 'done', code: 'unlocked-without-password' });
    expect(Buffer.compare(await readFile(outputPath), plainPackage)).toBe(0);
    // Nothing inside this package protects anything, so it is written back
    // untouched and the row claims nothing more than that.
    expect(outcome.detail).toBe('Needed no password.');
  });

  it('skips a document that is not protected, or copies it when asked to', async () => {
    const input = await officeFile('plain.docx', null);
    const skipped = await unlock(input, ['whatever']);
    expect(skipped.outcome).toMatchObject({ status: 'skipped', code: 'not-protected' });
    expect(existsSync(skipped.outputPath)).toBe(false);

    const copied = await unlock(input, [], { copyUnprotected: true });
    expect(copied.outcome).toMatchObject({ status: 'done', code: 'not-protected' });
    expect(Buffer.compare(await readFile(copied.outputPath), plainPackage)).toBe(0);
  });

  it.each(['fake.docx', 'fake.doc', 'fake.xls'])(
    'reports %s when it is not an Office file at all',
    async (name) => {
      const input = join(dir, name);
      await writeFile(input, 'this is not an office document, just some text '.repeat(40));
      const { outcome, outputPath } = await unlock(input, ['pw']);
      expect(['failed', 'skipped']).toContain(outcome.status);
      expect(existsSync(outputPath)).toBe(false);
    },
  );

  it('reports a protected document that has been cut short', async () => {
    const input = await officeFile('cut.docx', 'pw');
    await writeFile(input, (await readFile(input)).subarray(0, 2000));
    const { outcome, outputPath } = await unlock(input, ['pw']);
    expect(outcome.status).toBe('failed');
    expect(existsSync(outputPath)).toBe(false);
  });
});

describe('ZIP archives', () => {
  const when = new Date(2021, 4, 17, 10, 30, 0);
  const contents: ZipFixtureEntry[] = [
    { name: 'docs/', date: when },
    { name: 'docs/readme.txt', text: 'read me first\n'.repeat(200), comment: 'a note', date: when },
    { name: 'docs/données été.txt', text: 'accents and 文件', date: when },
    { name: 'already-packed.bin', text: 'kept as stored', stored: true, date: when },
    { name: 'empty.txt', text: '', date: when },
  ];
  const protect = (password: string, zipCrypto = false): ZipFixtureEntry[] =>
    contents.map((entry) => (entry.text === undefined ? entry : { ...entry, password, zipCrypto }));

  async function expectSameContents(path: string): Promise<void> {
    const listing = await listZip(path);
    expect(listing.entries.map((e) => e.name)).toEqual(contents.map((e) => e.name));
    expect(listing.entries.every((e) => !e.encrypted)).toBe(true);
    for (const [index, entry] of listing.entries.entries()) {
      expect(entry.text).toBe(contents[index]!.text);
      expect(entry.directory).toBe(contents[index]!.text === undefined);
      // ZIP stores times to two seconds.
      expect(Math.abs(entry.date.getTime() - when.getTime())).toBeLessThanOrEqual(2000);
    }
    expect(listing.entries[1]!.comment).toBe('a note');
    expect(listing.entries[3]!.stored).toBe(true);
    expect(listing.comment).toBe('archive note');
  }

  it.each([
    ['AES', false],
    ['the old ZIP scheme', true],
  ])('rewrites an archive protected with %s as one with no password', async (_scheme, legacy) => {
    const input = join(dir, `locked-${legacy ? 'legacy' : 'aes'}.zip`);
    await makeZip(input, protect('zip pass', legacy), 'archive note');
    const before = await readFile(input);
    const { outcome, outputPath } = await unlock(input, ['zip pass']);

    expect(outcome).toMatchObject({ status: 'done' });
    await expectSameContents(outputPath);
    expect(Buffer.compare(before, await readFile(input))).toBe(0);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it('copes with an archive where only some files are protected', async () => {
    const input = join(dir, 'mixed.zip');
    const mixed = contents.map((entry, index) =>
      entry.text !== undefined && index % 2 === 1 ? { ...entry, password: 'pw' } : entry,
    );
    await makeZip(input, mixed, 'archive note');
    const { outcome, outputPath } = await unlock(input, ['pw']);
    expect(outcome.status).toBe('done');
    await expectSameContents(outputPath);
  });

  it('uses a different password for each file when that is what it takes', async () => {
    const input = join(dir, 'two-passwords.zip');
    await makeZip(input, [
      { name: 'a.txt', text: 'first file', password: 'alpha' },
      { name: 'b.txt', text: 'second file', password: 'beta', zipCrypto: true },
    ]);
    const { outcome, outputPath } = await unlock(input, ['beta', 'alpha']);
    expect(outcome.status).toBe('done');
    expect((await listZip(outputPath)).entries.map((e) => e.text)).toEqual([
      'first file',
      'second file',
    ]);
  });

  it('writes nothing at all if any file inside stays locked', async () => {
    const input = join(dir, 'half.zip');
    await makeZip(input, [
      { name: 'a.txt', text: 'first file', password: 'alpha' },
      { name: 'b.txt', text: 'second file', password: 'beta' },
    ]);
    const { outcome, outputPath } = await unlock(input, ['alpha']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'wrong-password' });
    expect(existsSync(outputPath)).toBe(false);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it.each([false, true])('reports a wrong password (old scheme: %s)', async (legacy) => {
    const input = join(dir, `wrong-${legacy}.zip`);
    await makeZip(input, protect('right', legacy));
    // Many wrong guesses: with the old scheme about one in 256 passes the
    // format's quick check and has to be caught by the checksum instead.
    const wrong = Array.from({ length: 20 }, (_, i) => `wrong-${i}`);
    const { outcome, outputPath } = await unlock(input, wrong);
    expect(outcome).toMatchObject({ status: 'failed', code: 'wrong-password' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('asks for a password when none was given', async () => {
    const input = join(dir, 'needs.zip');
    await makeZip(input, protect('right'));
    expect((await unlock(input, [])).outcome).toMatchObject({ code: 'password-needed' });
  });

  it('skips an archive with no password', async () => {
    const input = join(dir, 'open.zip');
    await makeZip(input, contents);
    const { outcome, outputPath } = await unlock(input, ['pw']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'not-protected' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('reports a file that is not a ZIP archive', async () => {
    const input = join(dir, 'fake.zip');
    await writeFile(input, 'not a zip archive '.repeat(100));
    const { outcome } = await unlock(input, ['pw']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
  });

  it('reports progress on a larger archive and finishes at the end', async () => {
    const input = join(dir, 'big.zip');
    const big = Array.from({ length: 12 }, (_, i) => ({
      name: `part-${i}.txt`,
      text: `${i} `.repeat(60_000),
      password: 'pw',
    }));
    await makeZip(input, big);
    count += 1;
    const outputPath = join(dir, 'output', `${count}.zip`);
    const ctx = testContext({ secrets: ['pw'] });
    const outcome = await runTask(
      {
        kind: 'single',
        taskId: `t${count}`,
        toolId: 'unlock',
        jobId: `j${count}`,
        inputPath: input,
        outputPath,
        options: {},
      },
      ctx,
    );
    expect(outcome.status).toBe('done');
    expect(ctx.values.length).toBeGreaterThan(3);
    expect([...ctx.values].sort((a, b) => a - b)).toEqual(ctx.values);
    expect((await listZip(outputPath)).entries).toHaveLength(12);
  });
});

describe('cancelling and tidiness', () => {
  it('stops when cancelled, whatever the kind of file', async () => {
    const controller = new AbortController();
    controller.abort();
    const doc = await officeFile('cancel.docx', 'pw');
    const archive = join(dir, 'cancel.zip');
    await makeZip(archive, [{ name: 'a.txt', text: 'x', password: 'pw' }]);
    for (const input of [doc, archive]) {
      const { outcome, outputPath } = await unlock(input, ['pw'], { signal: controller.signal });
      expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
      expect(existsSync(outputPath)).toBe(false);
    }
  });

  it('leaves no partial files behind after the whole suite', async () => {
    const out = join(dir, 'output');
    const leftovers = existsSync(out)
      ? (await readdir(out)).filter((name) => name.endsWith('.partial'))
      : [];
    expect(leftovers).toEqual([]);
  });
});
