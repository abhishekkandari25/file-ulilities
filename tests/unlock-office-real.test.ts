import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configure, Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import officeCrypto from 'officecrypto-tool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';

// Files written by a real office suite (LibreOffice), not by the library this
// app decrypts with. The other Office tests protect their own fixtures, which
// proves the code agrees with itself; these prove it agrees with files people
// actually have. `fixtures/office/make-with-libreoffice.py` made them, and its
// `check` mode is how the unlocked copies were confirmed to open in
// LibreOffice with their content intact and their locks gone.

configure({ useWebWorkers: false });

const FIXTURES = join(__dirname, 'fixtures', 'office');
const PASSWORD = 'Open-Pw_1 ż';
const TEXT = 'Real file text 12345';

let dir: string;
let count = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-unlock-real-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function unlock(
  name: string,
  secrets: string[],
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const outputPath = join(dir, `${count}-${name}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'unlock',
    jobId: `j${count}`,
    inputPath: join(FIXTURES, name),
    outputPath,
    options: { copyUnprotected: false },
  };
  return { outcome: await runTask(task, testContext({ secrets })), outputPath };
}

/** Every part of a modern Office file, as text. */
async function parts(path: string): Promise<Map<string, string>> {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(await readFile(path))));
  const out = new Map<string, string>();
  for (const entry of await reader.getEntries()) {
    if (entry.directory) continue;
    out.set(
      entry.filename,
      Buffer.from(await entry.getData(new Uint8ArrayWriter())).toString('utf8'),
    );
  }
  await reader.close();
  return out;
}

const allText = (map: Map<string, string>): string => Array.from(map.values()).join('\n');

/** Old binary formats keep text as 8-bit or 16-bit characters; look for either. */
const holdsText = (bytes: Buffer): boolean =>
  bytes.includes(Buffer.from(TEXT, 'latin1')) || bytes.includes(Buffer.from(TEXT, 'utf16le'));

const sha = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');

describe('a password to open, set by LibreOffice', () => {
  it.each(['open.docx', 'open.xlsx', 'open.pptx'])(
    '%s: unlocked with its password',
    async (name) => {
      const before = await sha(join(FIXTURES, name));
      const { outcome, outputPath } = await unlock(name, [PASSWORD]);
      expect(outcome).toEqual({ status: 'done', outputBytes: expect.any(Number) });
      expect(officeCrypto.isEncrypted(await readFile(outputPath))).toBe(false);
      expect(allText(await parts(outputPath))).toContain(TEXT);
      expect(await sha(join(FIXTURES, name))).toBe(before);
    },
  );

  it.each(['open.doc', 'open.xls'])('%s (old format): unlocked with its password', async (name) => {
    const { outcome, outputPath } = await unlock(name, [PASSWORD]);
    expect(outcome).toEqual({ status: 'done', outputBytes: expect.any(Number) });
    const copy = await readFile(outputPath);
    expect(officeCrypto.isEncrypted(copy)).toBe(false);
    expect(holdsText(copy)).toBe(true);
    // The original really did hide it.
    expect(holdsText(await readFile(join(FIXTURES, name)))).toBe(false);
  });

  it.each(['open.docx', 'open.doc', 'open.xlsx', 'open.xls', 'open.pptx'])(
    '%s: stays locked with the wrong password, or none',
    async (name) => {
      const wrong = await unlock(name, ['not-the-password', PASSWORD.toLowerCase()]);
      expect(wrong.outcome).toMatchObject({ status: 'failed', code: 'wrong-password' });
      expect(existsSync(wrong.outputPath)).toBe(false);

      const none = await unlock(name, []);
      expect(none.outcome).toMatchObject({ status: 'failed', code: 'password-needed' });
      expect(existsSync(none.outputPath)).toBe(false);
    },
  );
});

describe('edit protection set by LibreOffice', () => {
  it('Word, editing restricted: removed, with no password', async () => {
    const original = await parts(join(FIXTURES, 'forms.docx'));
    expect(original.get('word/settings.xml')).toContain('documentProtection');

    const { outcome, outputPath } = await unlock('forms.docx', []);
    expect(outcome).toMatchObject({
      status: 'done',
      code: 'unlocked-without-password',
      detail: 'Needed no password. Edit protection removed.',
    });
    const copy = await parts(outputPath);
    expect(copy.get('word/settings.xml')).not.toContain('documentProtection');
    // Nothing else is different.
    expect(Array.from(copy.keys())).toEqual(Array.from(original.keys()));
    for (const [name, text] of original) {
      if (name !== 'word/settings.xml') expect(copy.get(name), name).toBe(text);
    }
  });

  it('Excel, sheet protected: removed, with no password', async () => {
    const original = await parts(join(FIXTURES, 'sheet.xlsx'));
    expect(allText(original)).toContain('sheetProtection');

    const { outcome, outputPath } = await unlock('sheet.xlsx', []);
    expect(outcome).toMatchObject({ status: 'done', code: 'unlocked-without-password' });
    const copy = await parts(outputPath);
    expect(allText(copy)).not.toContain('sheetProtection');
    // LibreOffice also writes a workbook-protection element with everything
    // switched off. It protects nothing, so it is left exactly as it was.
    expect(copy.get('xl/workbook.xml')).toContain('<workbookProtection lockWindows="false"/>');
    expect(copy.get('xl/workbook.xml')).toBe(original.get('xl/workbook.xml'));
    expect(allText(copy)).toContain(TEXT);
  });

  it.each(['forms-open.docx', 'sheet-open.xlsx'])(
    '%s: a password to open and edit protection, both removed',
    async (name) => {
      const { outcome, outputPath } = await unlock(name, [PASSWORD]);
      expect(outcome).toEqual({
        status: 'done',
        outputBytes: expect.any(Number),
        detail: 'Edit protection removed as well.',
      });
      const copy = allText(await parts(outputPath));
      expect(copy).not.toMatch(/documentProtection|sheetProtection/);
      expect(copy).toContain(TEXT);
    },
  );

  it('Excel old format, sheet protected: says it cannot be removed, and writes nothing', async () => {
    // Excel hides such a workbook behind a fixed, published password, so it
    // opens for anyone. The lock itself is inside the binary format.
    const { outcome, outputPath } = await unlock('sheet.xls', []);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'not-protected',
      detail: 'Opens without a password. Its edit protection cannot be removed.',
    });
    expect(existsSync(outputPath)).toBe(false);
  });
});

describe('a file that was never protected', () => {
  it('is left alone', async () => {
    const { outcome, outputPath } = await unlock('plain.docx', [PASSWORD]);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'not-protected' });
    expect(existsSync(outputPath)).toBe(false);
  });
});
