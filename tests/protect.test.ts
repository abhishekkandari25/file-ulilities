import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import officeCrypto from 'officecrypto-tool';
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import type { ZipEncryption } from '@shared/tools/protect';
import { runTask } from '../src/engine/run-task';
import { exec } from '../src/engine/lib/exec';
import { testContext, type TestContext } from './helpers/context';
import {
  isEncrypted,
  makePdf,
  pageCount,
  protectPdf as lockPdf,
  qpdf,
  signedPdf,
} from './helpers/pdf';
import { installSevenZip, SEVEN_ZIP_FILE } from './helpers/seven-zip';
import { makeZip, officePackage, type ZipFixtureEntry } from './helpers/zip';

// The real protect processor on real files, each protected copy then opened
// by the same engines a reader would use, and by the app's own Unlock.

const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'office');

let dir: string;
let plainPdf: string;
let sevenZip: string | null = null;
let count = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-protect-'));
  plainPdf = join(dir, 'plain.pdf');
  await makePdf(plainPdf, 3);
  if (SEVEN_ZIP_FILE) sevenZip = await installSevenZip(join(dir, '7-zip'));
}, 60_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function outputFor(inputPath: string): string {
  count += 1;
  return join(dir, 'output', `${count}${inputPath.slice(inputPath.lastIndexOf('.'))}`);
}

async function protect(
  inputPath: string,
  secrets: string[],
  options: { zipEncryption?: ZipEncryption; signal?: AbortSignal; ctx?: TestContext } = {},
): Promise<{ outcome: Outcome; outputPath: string }> {
  const outputPath = outputFor(inputPath);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'protect',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: options.zipEncryption ? { zipEncryption: options.zipEncryption } : {},
  };
  const ctx = options.ctx ?? testContext({ secrets, signal: options.signal });
  return { outcome: await runTask(task, ctx), outputPath };
}

async function unlock(
  inputPath: string,
  password: string,
): Promise<{ outcome: Outcome; outputPath: string }> {
  const outputPath = outputFor(inputPath);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'unlock',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: {},
  };
  return { outcome: await runTask(task, testContext({ secrets: [password] })), outputPath };
}

/** Copies a fixture under a new name, so each test has a file of its own. */
async function fixture(name: string, as = name): Promise<string> {
  count += 1;
  const path = join(dir, `${count}-${as}`);
  await copyFile(join(FIXTURES, name), path);
  return path;
}

async function file(name: string, content: Uint8Array | string): Promise<string> {
  count += 1;
  const path = join(dir, `${count}-${name}`);
  await writeFile(path, content);
  return path;
}

// ── PDF ──────────────────────────────────────────────────────────────────────

/**
 * Whether qpdf opens the PDF with this password. The password goes in a
 * file, as the app hands it over, so any character reaches qpdf unchanged.
 */
async function pdfOpensWith(path: string, password: string): Promise<boolean> {
  count += 1;
  const passwordFile = join(dir, `pw-${count}.txt`);
  await writeFile(passwordFile, password);
  try {
    // 3: the password given opens it. 0: it does not.
    return (await qpdf('--requires-password', `--password-file=${passwordFile}`, path)).code === 3;
  } finally {
    await rm(passwordFile, { force: true });
  }
}

async function pdfNeedsPassword(path: string): Promise<boolean> {
  return (await qpdf('--requires-password', path)).code === 0;
}

describe('protecting a PDF', () => {
  it('writes a copy that needs the password to open, and leaves the original as it was', async () => {
    const before = await readFile(plainPdf);
    const { outcome, outputPath } = await protect(plainPdf, ['open sesame']);

    expect(outcome).toEqual({ status: 'done', outputBytes: (await readFile(outputPath)).length });
    expect(await pdfNeedsPassword(outputPath)).toBe(true);
    expect(await pdfOpensWith(outputPath, 'open sesame')).toBe(true);
    expect(await pdfOpensWith(outputPath, 'open  sesame')).toBe(false);
    expect(await pdfOpensWith(outputPath, 'Open sesame')).toBe(false);
    expect(Buffer.compare(before, await readFile(plainPdf))).toBe(0);
    expect(await isEncrypted(plainPdf)).toBe(false);
  });

  it('uses AES-256 and limits nothing once the file is open', async () => {
    const { outputPath } = await protect(plainPdf, ['pw']);
    const shown = await qpdf('--show-encryption', '--password=pw', outputPath);
    expect(shown.stdout).toMatch(/R = 6/);
    expect(shown.stdout).toMatch(/P = -4\b/);
    expect(shown.stdout).toMatch(/stream encryption method: AESv3/);
  });

  it('keeps every page, which the app’s own Unlock gets back with the password', async () => {
    const { outputPath } = await protect(plainPdf, ['round trip']);
    const back = await unlock(outputPath, 'round trip');
    expect(back.outcome.status).toBe('done');
    expect(await isEncrypted(back.outputPath)).toBe(false);
    expect(await pageCount(back.outputPath)).toBe(3);
  });

  it.each([
    ['spaces inside and at the end', 'two words and more '],
    ['quotes', `it's "quoted"`],
    ['a leading at-sign', '@home'],
    ['a leading hyphen', '--user-password=x'],
    ['shell characters', '%PATH% $HOME & | > < ^ `'],
    ['an equals sign and a hash', 'a=b#c'],
    ['a tab', 'tab\there'],
    ['accented letters', 'pässwörd'],
    ['Chinese', '密码一二三'],
    ['an emoji', 'key🔑'],
    ['127 characters', 'x'.repeat(127)],
  ])('takes a password with %s exactly as typed', async (_what, password) => {
    const { outcome, outputPath } = await protect(plainPdf, [password]);
    expect(outcome.status).toBe('done');
    expect(await pdfOpensWith(outputPath, password)).toBe(true);
    expect(await pdfOpensWith(outputPath, password.slice(0, -1))).toBe(false);
  });

  it('never puts the password on a command line', async () => {
    const password = 'not-on-the-command-line';
    const base = testContext({ secrets: [password] });
    const commandLines: string[][] = [];
    const ctx: TestContext = {
      ...base,
      exec: (program, args, options) => {
        commandLines.push([program, ...args]);
        return base.exec(program, args, options);
      },
    };
    const { outcome } = await protect(plainPdf, [], { ctx });
    expect(outcome.status).toBe('done');
    expect(commandLines.length).toBeGreaterThan(0);
    for (const line of commandLines) expect(line.join(' ')).not.toContain(password);
    expect(JSON.stringify(outcome)).not.toContain(password);
  });

  it('skips a PDF that already needs a password, writing nothing', async () => {
    const locked = join(dir, 'locked.pdf');
    await lockPdf(plainPdf, locked, { user: 'theirs', owner: 'owner' });
    const { outcome, outputPath } = await protect(locked, ['mine']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'password-protected' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('skips a PDF whose printing or copying is already limited', async () => {
    const restricted = join(dir, 'restricted.pdf');
    await lockPdf(plainPdf, restricted, { user: '', owner: 'owner', restrict: true });
    const { outcome, outputPath } = await protect(restricted, ['mine']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'restricted' });
    expect(outcome.status === 'skipped' && outcome.detail).toMatch(/Unlock first/);
    expect(existsSync(outputPath)).toBe(false);
  });

  it('protects a signed PDF, saying its signature no longer holds', async () => {
    const signed = join(dir, 'signed.pdf');
    await signedPdf(signed, true);
    const { outcome, outputPath } = await protect(signed, ['pw']);
    expect(outcome).toMatchObject({
      status: 'done',
      warning: true,
      detail: 'The signature is not valid in this copy.',
    });
    expect(await pdfOpensWith(outputPath, 'pw')).toBe(true);
  });

  it('reports a file that is not a PDF', async () => {
    const fake = await file('fake.pdf', 'this is not a pdf at all');
    const { outcome, outputPath } = await protect(fake, ['pw']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('says so when the PDF engine is not installed', async () => {
    const ctx = { ...testContext({ secrets: ['pw'] }), binary: () => null };
    const { outcome } = await protect(plainPdf, [], { ctx });
    expect(outcome).toMatchObject({ status: 'failed', code: 'engine-missing' });
  });
});

// ── Word, Excel, PowerPoint ─────────────────────────────────────────────────

describe('protecting an Office file', () => {
  it.each([
    ['a Word document', 'plain.docx'],
    ['an Excel workbook with a locked sheet', 'sheet.xlsx'],
  ])('encrypts %s made by a real office suite', async (_what, name) => {
    const input = await fixture(name);
    const before = await readFile(input);
    const { outcome, outputPath } = await protect(input, ['Open-Pw_1 ż']);

    expect(outcome).toEqual({ status: 'done', outputBytes: (await readFile(outputPath)).length });
    const locked = await readFile(outputPath);
    expect(officeCrypto.isEncrypted(locked)).toBe(true);
    expect(Buffer.from(await officeCrypto.decrypt(locked, { password: 'Open-Pw_1 ż' }))).toEqual(
      before,
    );
    await expect(officeCrypto.decrypt(locked, { password: 'Open-Pw_1 z' })).rejects.toThrow();
    expect(Buffer.compare(before, await readFile(input))).toBe(0);
  });

  it('encrypts a PowerPoint file, which the app’s own Unlock opens again', async () => {
    const input = await file('slides.pptx', await officePackage('Slide text'));
    const { outcome, outputPath } = await protect(input, ['密码 🔑']);
    expect(outcome.status).toBe('done');
    const back = await unlock(outputPath, '密码 🔑');
    expect(back.outcome.status).toBe('done');
    expect(await readFile(back.outputPath)).toEqual(await readFile(input));
  });

  it('takes a 127-character password', async () => {
    const input = await fixture('plain.docx');
    const password = 'y'.repeat(127);
    const { outputPath } = await protect(input, [password]);
    const locked = await readFile(outputPath);
    expect(Buffer.from(await officeCrypto.decrypt(locked, { password }))).toEqual(
      await readFile(input),
    );
  });

  it.each(['open.docx', 'open.xlsx'])('skips %s, which already has a password', async (name) => {
    const input = await fixture(name);
    const { outcome, outputPath } = await protect(input, ['mine']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'password-protected' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('skips an old-format file that already has a password', async () => {
    const { outcome } = await protect(await fixture('open.doc'), ['mine']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'password-protected' });
  });

  it('explains that an old-format file must be saved in the current format first', async () => {
    const { outcome, outputPath } = await protect(await fixture('sheet.xls'), ['mine']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'unsupported' });
    expect(outcome.status === 'skipped' && outcome.detail).toMatch(/\.docx, \.xlsx or \.pptx/);
    expect(existsSync(outputPath)).toBe(false);
  });

  it('protects a current-format file that Office had only locked with its own password', async () => {
    // Excel encrypts some workbooks with a built-in password and opens them
    // for anyone; such a file has no password of its own yet.
    const plain = Buffer.from(await officePackage('Wrapped by Office'));
    const input = await file(
      'wrapped.xlsx',
      officeCrypto.encrypt(plain, { password: 'VelvetSweatshop' }),
    );
    const { outcome, outputPath } = await protect(input, ['mine now']);
    expect(outcome.status).toBe('done');
    const locked = await readFile(outputPath);
    expect(Buffer.from(await officeCrypto.decrypt(locked, { password: 'mine now' }))).toEqual(
      plain,
    );
    await expect(officeCrypto.decrypt(locked, { password: 'VelvetSweatshop' })).rejects.toThrow();
  });

  it('goes by what the file is, not by its name', async () => {
    // An old-format workbook renamed .xlsx is still an old-format workbook.
    const { outcome } = await protect(await fixture('sheet.xls', 'renamed.xlsx'), ['mine']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'unsupported' });
  });

  it('reports a file that is not an Office document', async () => {
    const fake = await file('fake.docx', 'plain text, not a document');
    const { outcome, outputPath } = await protect(fake, ['pw']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expect(existsSync(outputPath)).toBe(false);
  });
});

// ── ZIP ──────────────────────────────────────────────────────────────────────

const ENTRIES: ZipFixtureEntry[] = [
  { name: 'docs/', date: new Date(2021, 4, 6, 7, 8, 10) },
  { name: 'docs/notes.txt', text: 'Some notes '.repeat(200), comment: 'the notes' },
  { name: 'docs/photo.jpg', text: 'already compressed', stored: true },
  { name: 'relevés été/文件.txt', text: 'unicode name' },
  { name: 'empty.txt', text: '' },
];

interface Opened {
  name: string;
  directory: boolean;
  encrypted: boolean;
  zipCrypto: boolean;
  stored: boolean;
  comment: string;
  date: Date;
  text?: string;
}

/** Reads a protected archive back with the password, as any unzip program would. */
async function openZip(
  path: string,
  password: string,
): Promise<{ comment: string; entries: Opened[] }> {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(await readFile(path))));
  const entries: Opened[] = [];
  for (const entry of await reader.getEntries()) {
    entries.push({
      name: entry.filename,
      directory: entry.directory,
      encrypted: entry.encrypted,
      zipCrypto: entry.zipCrypto,
      stored: entry.compressionMethod === 0,
      comment: entry.comment,
      date: entry.lastModDate,
      text: entry.directory ? undefined : await entry.getData(new TextWriter(), { password }),
    });
  }
  const comment = new TextDecoder().decode(reader.comment);
  await reader.close();
  return { comment, entries };
}

/** Space to tilde: every character a ZIP password may hold. */
const EVERY_ASCII = Array.from({ length: 0x7e - 0x20 + 1 }, (_, i) =>
  String.fromCharCode(0x20 + i),
).join('');

/**
 * 7-Zip's own test of the archive with this password: true when every file
 * checks out. The password is typed in on its standard input, as a person
 * would, so no command-line quoting can change it.
 */
async function sevenZipOpens(path: string, password: string): Promise<boolean> {
  const result = await exec(sevenZip!, ['t', '-y', path], { stdin: `${password}\n` });
  return result.code === 0;
}

describe('protecting a ZIP archive', () => {
  let input: string;

  beforeAll(async () => {
    input = join(dir, 'archive.zip');
    await makeZip(input, ENTRIES, 'archive comment');
  });

  it('encrypts every file with AES-256 by default, keeping names, dates and comments', async () => {
    const before = await readFile(input);
    const { outcome, outputPath } = await protect(input, ['zip pass']);
    expect(outcome).toEqual({ status: 'done', outputBytes: (await readFile(outputPath)).length });

    const opened = await openZip(outputPath, 'zip pass');
    expect(opened.comment).toBe('archive comment');
    expect(opened.entries.map((entry) => entry.name)).toEqual(ENTRIES.map((entry) => entry.name));
    for (const [index, entry] of opened.entries.entries()) {
      const original = ENTRIES[index]!;
      expect(entry.text).toBe(original.text);
      if (original.comment) expect(entry.comment).toBe(original.comment);
      if (original.stored) expect(entry.stored).toBe(true);
      if (original.text) expect(entry).toMatchObject({ encrypted: true, zipCrypto: false });
    }
    expect(opened.entries[0]!.date).toEqual(ENTRIES[0]!.date);
    expect(Buffer.compare(before, await readFile(input))).toBe(0);
  });

  it('refuses to give up a file without the right password', async () => {
    const { outputPath } = await protect(input, ['zip pass']);
    await expect(openZip(outputPath, 'zip pas')).rejects.toThrow();
    await expect(openZip(outputPath, '')).rejects.toThrow();
  });

  it('uses the old, weak scheme when asked, so the archive opens anywhere', async () => {
    const { outcome, outputPath } = await protect(input, ['zip pass'], {
      zipEncryption: 'zipcrypto',
    });
    expect(outcome.status).toBe('done');
    const opened = await openZip(outputPath, 'zip pass');
    for (const entry of opened.entries.filter((e) => e.text)) {
      expect(entry).toMatchObject({ encrypted: true, zipCrypto: true });
    }
  });

  it('is opened again by the app’s own Unlock', async () => {
    const { outputPath } = await protect(input, ['back again']);
    const back = await unlock(outputPath, 'back again');
    expect(back.outcome.status).toBe('done');
    const opened = await openZip(back.outputPath, '');
    expect(opened.entries.every((entry) => !entry.encrypted)).toBe(true);
    expect(opened.entries.map((entry) => entry.text)).toEqual(ENTRIES.map((entry) => entry.text));
  });

  it('reports its progress, ending at the end', async () => {
    const ctx = testContext({ secrets: ['pw'] });
    await protect(input, [], { ctx });
    expect(ctx.values.length).toBeGreaterThan(0);
    expect(ctx.values.every((value) => value >= 0 && value <= 1)).toBe(true);
    expect(ctx.values).toEqual([...ctx.values].sort((a, b) => a - b));
    expect(ctx.values.at(-1)).toBe(1);
  });

  it('skips an archive that already has a password', async () => {
    const locked = await file('locked.zip', new Uint8Array());
    await makeZip(locked, [{ name: 'a.txt', text: 'secret', password: 'theirs' }]);
    const { outcome, outputPath } = await protect(locked, ['mine']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'password-protected' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('skips an archive that holds only folders', async () => {
    const folders = await file('folders.zip', new Uint8Array());
    await makeZip(folders, [{ name: 'one/' }, { name: 'one/two/' }]);
    const { outcome, outputPath } = await protect(folders, ['pw']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'unsupported' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('reports a file that is not a ZIP archive', async () => {
    const fake = await file('fake.zip', 'not an archive');
    const { outcome, outputPath } = await protect(fake, ['pw']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it.each(['aes-256', 'zipcrypto'] as const)(
    'refuses a password other programs would read differently (%s)',
    async (zipEncryption) => {
      // 7-Zip will not write such a password, and does not open zip.js's.
      for (const password of ['pässwörd', '密码', 'key🔑']) {
        const { outcome, outputPath } = await protect(input, [password], { zipEncryption });
        expect(outcome).toMatchObject({ status: 'failed', code: 'error' });
        expect(outcome.status === 'failed' && outcome.detail).toMatch(/English letters/);
        expect(existsSync(outputPath)).toBe(false);
      }
    },
  );

  describe.skipIf(!SEVEN_ZIP_FILE)('opened by 7-Zip', () => {
    it.each([
      ['AES-256', 'aes-256', 'zip pass'],
      ['AES-256, a password of every keyboard character', 'aes-256', EVERY_ASCII],
      ['ZipCrypto', 'zipcrypto', 'zip pass'],
      ['ZipCrypto, a password of every keyboard character', 'zipcrypto', EVERY_ASCII],
    ] as const)('%s', async (_what, zipEncryption, password) => {
      const { outcome, outputPath } = await protect(input, [password], { zipEncryption });
      expect(outcome.status).toBe('done');
      expect(await sevenZipOpens(outputPath, password)).toBe(true);
      expect(await sevenZipOpens(outputPath, `${password}x`)).toBe(false);
    });
  });
});

// ── Every kind of file ──────────────────────────────────────────────────────

describe('the password', () => {
  it('is asked for when none was given, and nothing is written', async () => {
    const { outcome, outputPath } = await protect(plainPdf, []);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'password-needed',
      detail: 'Type a password above, and again to confirm it.',
    });
    expect(existsSync(outputPath)).toBe(false);
  });

  it.each(['.pdf', '.docx', '.zip'])(
    'is refused when too long to be kept whole (%s)',
    async (ext) => {
      const input =
        ext === '.pdf'
          ? plainPdf
          : ext === '.docx'
            ? await fixture('plain.docx')
            : join(dir, 'archive.zip');
      const { outcome, outputPath } = await protect(input, ['z'.repeat(128)]);
      expect(outcome).toMatchObject({ status: 'failed', code: 'error' });
      expect(outcome.status === 'failed' && outcome.detail).toMatch(/too long/);
      expect(existsSync(outputPath)).toBe(false);
    },
  );

  it('counts the bytes of accented and non-Latin letters against the limit', async () => {
    // 43 Chinese characters are 129 bytes.
    const { outcome } = await protect(plainPdf, ['密'.repeat(43)]);
    expect(outcome).toMatchObject({ status: 'failed', code: 'error' });
  });
});

describe('cancelling', () => {
  it.each(['pdf', 'docx', 'zip'])(
    'stops a .%s without leaving an output or a partial file',
    async (ext) => {
      const input =
        ext === 'pdf'
          ? plainPdf
          : ext === 'docx'
            ? await fixture('plain.docx')
            : join(dir, 'archive.zip');
      const controller = new AbortController();
      controller.abort();
      const { outcome, outputPath } = await protect(input, ['pw'], { signal: controller.signal });
      expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
      expect(existsSync(outputPath)).toBe(false);
    },
  );

  it('leaves no partial files behind after the whole suite', async () => {
    const out = join(dir, 'output');
    const leftovers = existsSync(out)
      ? (await readdir(out)).filter((name) => name.endsWith('.partial'))
      : [];
    expect(leftovers).toEqual([]);
  });
});
