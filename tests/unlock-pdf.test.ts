import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import { isEncrypted, makePdf, pageCount, protectPdf, type Protection } from './helpers/pdf';

// The real unlock processor driving the real bundled qpdf, on PDFs protected
// here with every scheme still found in the wild.

let dir: string;
let plain: string;
let count = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-unlock-pdf-'));
  plain = join(dir, 'plain.pdf');
  await makePdf(plain, 3);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function protectedPdf(protection: Protection, name?: string): Promise<string> {
  count += 1;
  const out = join(dir, name ?? `protected-${count}.pdf`);
  await protectPdf(plain, out, protection);
  return out;
}

async function unlock(
  inputPath: string,
  secrets: string[],
  signal?: AbortSignal,
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const outputPath = join(dir, 'output', `${count}.pdf`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'unlock',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: {},
  };
  return { outcome: await runTask(task, testContext({ secrets, signal })), outputPath };
}

describe('unlocking a PDF with its password', () => {
  it('writes an unprotected copy and leaves the original protected', async () => {
    const input = await protectedPdf({ user: 'open sesame', owner: 'owner' });
    const before = await readFile(input);
    const { outcome, outputPath } = await unlock(input, ['open sesame']);

    expect(outcome).toMatchObject({ status: 'done' });
    expect(outcome.status === 'done' && outcome.detail).toBeFalsy();
    expect(await isEncrypted(outputPath)).toBe(false);
    expect(await pageCount(outputPath)).toBe(3);
    expect(outcome.status === 'done' && outcome.outputBytes).toBe(
      (await readFile(outputPath)).length,
    );
    // The original is untouched and still protected.
    expect(Buffer.compare(before, await readFile(input))).toBe(0);
    expect(await isEncrypted(input)).toBe(true);
  });

  it('accepts the owner password as well as the user password', async () => {
    const input = await protectedPdf({ user: 'reader', owner: 'boss' });
    const { outcome, outputPath } = await unlock(input, ['boss']);
    expect(outcome.status).toBe('done');
    expect(await isEncrypted(outputPath)).toBe(false);
  });

  it.each(['rc4-40', 'rc4-128', 'aes-128', 'aes-256'] as const)(
    'handles %s protection',
    async (scheme) => {
      const input = await protectedPdf({ user: 'pw', owner: 'owner', scheme });
      const { outcome, outputPath } = await unlock(input, ['pw']);
      expect(outcome.status).toBe('done');
      expect(await isEncrypted(outputPath)).toBe(false);
      expect(await pageCount(outputPath)).toBe(3);
    },
  );

  it.each([
    ['spaces inside', 'two words and more'],
    ['quotes', `it's "quoted"`],
    ['a leading at-sign', '@home'],
    ['a leading hyphen', '-dash-first'],
    ['shell characters', '%PATH% $HOME & | > < ^ `'],
    ['accented letters', 'pässwörd'],
    ['Chinese', '密码一二三'],
    ['an emoji', 'key🔑'],
    ['100 characters', 'x'.repeat(100)],
  ])('accepts a password with %s', async (_what, password) => {
    const input = await protectedPdf({ user: password, owner: 'owner' });
    const { outcome, outputPath } = await unlock(input, [password]);
    expect(outcome.status).toBe('done');
    expect(await isEncrypted(outputPath)).toBe(false);
  });

  it('works on a file whose path has spaces and non-English characters', async () => {
    const folder = join(dir, 'relevés été 文件');
    await mkdir(folder, { recursive: true });
    const input = await protectedPdf(
      { user: 'pw', owner: 'owner' },
      join('relevés été 文件', 'août 2024.pdf'),
    );
    const { outcome, outputPath } = await unlock(input, ['pw']);
    expect(outcome.status).toBe('done');
    expect(existsSync(outputPath)).toBe(true);
  });
});

describe('several passwords', () => {
  it('tries them in order until one works', async () => {
    const input = await protectedPdf({ user: 'third', owner: 'owner' });
    const { outcome, outputPath } = await unlock(input, ['first', 'second', 'third', 'fourth']);
    expect(outcome.status).toBe('done');
    expect(await isEncrypted(outputPath)).toBe(false);
  });

  it('ignores a line break picked up by a paste', async () => {
    const input = await protectedPdf({ user: 'pasted', owner: 'owner' });
    expect((await unlock(input, ['pasted\n'])).outcome.status).toBe('done');
  });

  it('does not quietly try a password without its spaces', async () => {
    // A space can be part of a password; the app flags it instead of guessing.
    const input = await protectedPdf({ user: 'pasted', owner: 'owner' });
    expect((await unlock(input, ['  pasted '])).outcome).toMatchObject({ code: 'wrong-password' });
  });

  it('still honours a password that really does end in a space', async () => {
    const input = await protectedPdf({ user: 'ends with space ', owner: 'owner' });
    expect((await unlock(input, ['ends with space '])).outcome.status).toBe('done');
  });
});

describe('when the password is wrong or missing', () => {
  it('says the password did not work, and writes nothing', async () => {
    const input = await protectedPdf({ user: 'right', owner: 'owner' });
    const { outcome, outputPath } = await unlock(input, ['wrong']);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'wrong-password',
      detail: 'The password did not open this file.',
    });
    expect(existsSync(outputPath)).toBe(false);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it('counts each different password once', async () => {
    const input = await protectedPdf({ user: 'right', owner: 'owner' });
    const { outcome } = await unlock(input, ['wrong one ', 'wrong two', 'wrong three\n']);
    expect(outcome).toMatchObject({
      code: 'wrong-password',
      detail: 'None of your 3 passwords opened this file.',
    });
  });

  it('asks for a password when none was given', async () => {
    const input = await protectedPdf({ user: 'right', owner: 'owner' });
    const { outcome } = await unlock(input, []);
    expect(outcome).toMatchObject({ status: 'failed', code: 'password-needed' });
    expect(outcome.status === 'failed' && outcome.detail).toMatch(/Type its password above/);
  });

  it('never puts a password in what it reports', async () => {
    const input = await protectedPdf({ user: 'right', owner: 'owner' });
    const secrets = ['hunter2-secret', 'another-secret-value'];
    const { outcome } = await unlock(input, secrets);
    for (const secret of secrets) expect(JSON.stringify(outcome)).not.toContain(secret);
  });
});

describe('files that need no password', () => {
  it('removes restrictions from a PDF that opens for anyone', async () => {
    const input = await protectedPdf({ user: '', owner: 'only the owner knows', restrict: true });
    const { outcome, outputPath } = await unlock(input, []);
    expect(outcome).toMatchObject({ status: 'done', code: 'unlocked-without-password' });
    expect(outcome.status === 'done' && outcome.detail).toMatch(/Needed no password/);
    expect(await isEncrypted(outputPath)).toBe(false);
  });

  it('does the same when unrelated passwords happen to be loaded', async () => {
    const input = await protectedPdf({ user: '', owner: 'owner', restrict: true });
    const { outcome } = await unlock(input, ['for-another-file']);
    expect(outcome).toMatchObject({ status: 'done', code: 'unlocked-without-password' });
  });

  it('skips a PDF that is not protected at all, writing nothing', async () => {
    const { outcome, outputPath } = await unlock(plain, ['whatever']);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'not-protected' });
    expect(existsSync(outputPath)).toBe(false);
  });
});

describe('files that cannot be read', () => {
  it('reports a file that is not a PDF', async () => {
    const fake = join(dir, 'fake.pdf');
    await writeFile(fake, 'this is not a pdf at all');
    const { outcome, outputPath } = await unlock(fake, ['pw']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expect(outcome.status === 'failed' && outcome.detail).toMatch(/damaged|not really a PDF/);
    expect(existsSync(outputPath)).toBe(false);
  });

  it('reports a truncated PDF', async () => {
    const input = await protectedPdf({ user: 'pw', owner: 'owner' });
    const cut = join(dir, 'cut.pdf');
    await writeFile(cut, (await readFile(input)).subarray(0, 300));
    const { outcome } = await unlock(cut, ['pw']);
    expect(outcome.status).toBe('failed');
  });

  it('reports a file that has vanished', async () => {
    const { outcome } = await unlock(join(dir, 'gone.pdf'), ['pw']);
    expect(outcome.status).toBe('failed');
  });

  it('says so when the PDF engine is not installed', async () => {
    const input = await protectedPdf({ user: 'pw', owner: 'owner' });
    count += 1;
    const task: SingleTask = {
      kind: 'single',
      taskId: `t${count}`,
      toolId: 'unlock',
      jobId: `j${count}`,
      inputPath: input,
      outputPath: join(dir, 'output', `${count}.pdf`),
      options: {},
    };
    const outcome = await runTask(task, {
      ...testContext({ secrets: ['pw'] }),
      binary: () => null,
    });
    expect(outcome).toMatchObject({ status: 'failed', code: 'engine-missing' });
  });
});

describe('cancelling', () => {
  it('stops without leaving an output or a partial file', async () => {
    const input = await protectedPdf({ user: 'pw', owner: 'owner' });
    const controller = new AbortController();
    controller.abort();
    const { outcome, outputPath } = await unlock(input, ['pw'], controller.signal);
    expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('leaves no partial files behind after the whole suite', async () => {
    const out = join(dir, 'output');
    const leftovers = existsSync(out)
      ? (await readdir(out)).filter((name) => name.endsWith('.partial'))
      : [];
    expect(leftovers).toEqual([]);
  });
});
