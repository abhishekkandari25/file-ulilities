import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import officeCrypto from 'officecrypto-tool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import type { JobContext } from '../src/engine/context';
import { exec } from '../src/engine/lib/exec';
import { openPdf } from '../src/engine/lib/pdfium';
import { convertOfficeFile, convertOfficeFileWith } from '../src/engine/processors/office-to-pdf';
import { fileUrl } from '../src/engine/processors/office-to-pdf/profile';
import { buildProfile } from '../src/engine/processors/office-to-pdf/template';
import {
  linkedPresentation,
  linkedRtf,
  linkedTextDocument,
  linkedWordDocument,
  macroDocument,
  NO_SOFFICE,
  SOFFICE,
  textDocument,
  wordDocument,
} from './helpers/office';

// Office → PDF against the real LibreOffice: page counts, and what the
// private profile is there to prove: no macro runs, nothing is fetched.

const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'office');

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-office-test-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

interface Watched extends JobContext {
  /** Every program started, and whether each is still running. */
  children: { pid: number; running: boolean; args: readonly string[] }[];
}

/** The context a processor gets in the app: real child processes, each one recorded. */
function watchedContext(soffice: string | null, signal = new AbortController().signal): Watched {
  const children: Watched['children'] = [];
  return {
    signal,
    children,
    progress: () => undefined,
    secrets: [],
    binary: () => null,
    addon: (id) => (id === 'libreoffice' && soffice ? { soffice } : null),
    data: () => null,
    exec: (file, args, options) =>
      exec(file, args, {
        ...options,
        signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
        onChild: (pid, running) => {
          const known = children.find((child) => child.pid === pid);
          if (known) known.running = running;
          else children.push({ pid, running, args });
        },
      }),
  };
}

const task = (inputPath: string, outputPath: string): SingleTask => ({
  kind: 'single',
  taskId: `t-${Math.random()}`,
  jobId: `j-${Math.random()}`,
  toolId: 'office-to-pdf',
  inputPath,
  outputPath,
  options: {},
});

async function save(name: string, bytes: Uint8Array | string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, bytes);
  return path;
}

async function convert(input: string, ctx = watchedContext(SOFFICE)): Promise<Outcome> {
  return convertOfficeFile(task(input, `${input}.pdf`), ctx);
}

async function pagesOf(pdf: string): Promise<number> {
  const opened = await openPdf(pdf, { maxBytes: 1e9 });
  if (opened.kind !== 'ok') throw new Error(`not a PDF: ${opened.kind}`);
  try {
    return opened.doc.pageCount;
  } finally {
    opened.doc.close();
  }
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The private folders conversions work in, left in the temporary folder. */
const leftovers = async (): Promise<string[]> =>
  (await readdir(tmpdir())).filter(
    (name) => name.startsWith('fu-office-') && !name.includes('test'),
  );

describe.skipIf(!SOFFICE)(
  `Office → PDF with the real LibreOffice${SOFFICE ? '' : ` (${NO_SOFFICE})`}`,
  () => {
    it('turns a Word document, a PowerPoint deck and an OpenDocument text into PDFs, page for page', async () => {
      const before = await leftovers();
      const docx = await save(
        'three-pages.docx',
        await readFile(join(FIXTURES, 'three-pages.docx')),
      );
      const pptx = await save(
        'three-slides.pptx',
        await readFile(join(FIXTURES, 'three-slides.pptx')),
      );
      const odt = await save('five-pages.odt', await textDocument(5));
      const rtf = await save('note.rtf', '{\\rtf1\\ansi Hello.\\par}');
      const results = [];
      for (const input of [docx, pptx, odt, rtf]) results.push(await convert(input));
      expect(results).toEqual([
        { status: 'done', outputBytes: expect.any(Number), detail: '3 pages.' },
        { status: 'done', outputBytes: expect.any(Number), detail: '3 pages.' },
        { status: 'done', outputBytes: expect.any(Number), detail: '5 pages.' },
        { status: 'done', outputBytes: expect.any(Number), detail: '1 page.' },
      ]);
      expect(await pagesOf(`${docx}.pdf`)).toBe(3);
      expect(await pagesOf(`${pptx}.pdf`)).toBe(3);
      expect(await pagesOf(`${odt}.pdf`)).toBe(5);
      // Nothing left beside the output, and no private folder left behind.
      expect((await readdir(dir)).filter((name) => name.endsWith('.partial'))).toEqual([]);
      expect(await leftovers()).toEqual(before);
    }, 120_000);

    it('never runs a macro: not when converting, and not even when its profile opens the document', async () => {
      // The control: the same document, opened (not converted) by LibreOffice
      // with macros allowed, does run its macro. So the document works.
      const control = join(dir, 'macro-control-ran.txt');
      const controlDoc = await save('macro-control.odt', await macroDocument(control));
      const lowProfile = join(dir, 'low-profile');
      await mkdir(join(lowProfile, 'user'), { recursive: true });
      await writeFile(
        join(lowProfile, 'user', 'registrymodifications.xcu'),
        '<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
          '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>0</value></prop></item>' +
          '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>false</value></prop></item>' +
          '</oor:items>',
      );
      // Beside the whole test run LibreOffice is several times slower than on
      // its own, so the control may take a while; it ends once the macro has run.
      const ranAfter = await openFor(lowProfile, controlDoc, control, 120_000);
      expect(ranAfter).not.toBeNull();

      // The conversion: the marker never appears.
      const marker = join(dir, 'macro-ran.txt');
      const doc = await save('macro.odt', await macroDocument(marker));
      expect(await convert(doc)).toMatchObject({ status: 'done' });
      expect(existsSync(marker)).toBe(false);

      // And the private profile's own settings stop it even where a conversion
      // would not: the document opened, not converted, in a profile made as
      // conversions' profiles are.
      const safe = join(dir, 'safe-profile');
      await mkdir(safe);
      await buildProfile(safe, (args) => exec(SOFFICE!, args));
      const opened = join(dir, 'macro-opened-ran.txt');
      const openedDoc = await save('macro-opened.odt', await macroDocument(opened));
      // Given twice as long as the macro took where it was allowed, and at least 30 s.
      const wait = Math.max(30_000, 2 * ranAfter!);
      expect(await openFor(join(safe, 'profile'), openedDoc, opened, wait)).toBeNull();
    }, 420_000);

    it('fetches nothing: no request reaches a server that every link in the documents points at', async () => {
      const hits: string[] = [];
      const server = await listen((url) => hits.push(url));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        const odt = await save('linked.odt', await linkedTextDocument(base));
        // The control: LibreOffice as it comes, with a profile of its own, does
        // reach the server for this document.
        const plain = join(dir, 'plain-profile');
        await runPlain(plain, odt, join(dir, 'plain-out'));
        expect(hits.length).toBeGreaterThan(0);
        hits.length = 0;

        const docx = await save('linked.docx', await linkedWordDocument(base));
        const odp = await save('linked.odp', await linkedPresentation(base));
        const rtf = await save('linked.rtf', linkedRtf(base));
        for (const input of [odt, docx, odp, rtf]) {
          expect(await convert(input)).toMatchObject({ status: 'done' });
        }
        expect(hits).toEqual([]);
      } finally {
        server.close();
      }
    }, 180_000);

    it('converts a file Office encrypted with its own password, which Office never asks for', async () => {
      const plain = await readFile(join(FIXTURES, 'three-pages.docx'));
      const input = await save(
        'read-only.docx',
        officeCrypto.encrypt(plain, { password: 'VelvetSweatshop' }) as Buffer,
      );
      expect(await convert(input)).toMatchObject({ status: 'done', detail: '3 pages.' });
    }, 120_000);

    it('says plainly when LibreOffice cannot read a file, and writes nothing', async () => {
      const input = await save(
        'broken.docx',
        await wordDocument({ body: '<w:p><w:r><w:t>broken' }),
      );
      expect(await convert(input)).toEqual({
        status: 'failed',
        code: 'read-error',
        detail:
          'LibreOffice could not read this file. It may be damaged, or not really a Word, PowerPoint or OpenDocument file.',
      });
      expect(existsSync(`${input}.pdf`)).toBe(false);
    }, 120_000);

    it('stops LibreOffice at once when cancelled, and leaves nothing behind', async () => {
      const before = await leftovers();
      // Long enough to be still converting when cancelled.
      const input = await save('long.odt', await textDocument(400, ' '.padEnd(2000, 'words ')));
      const controller = new AbortController();
      const ctx = watchedContext(SOFFICE, controller.signal);
      const running = convert(input, ctx);
      // The conversion itself, not the first start that sets a profile up.
      const converting = await until(() =>
        ctx.children.find(
          (child) => child.running && child.args.some((arg) => arg.endsWith('document.odt')),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const asked = Date.now();
      controller.abort();
      await expect(running).rejects.toThrow('Aborted');
      expect(Date.now() - asked).toBeLessThan(5000);
      expect(isRunning(converting.pid)).toBe(false);
      expect(existsSync(`${input}.pdf`)).toBe(false);
      expect(await leftovers()).toEqual(before);
    }, 120_000);

    it('stops LibreOffice when a file takes too long, and says so', async () => {
      const input = await save('slow.odt', await textDocument(400, ' '.padEnd(2000, 'words ')));
      const ctx = watchedContext(SOFFICE);
      const outcome = await convertOfficeFileWith(task(input, `${input}.pdf`), ctx, {
        timeoutMs: 1500,
      });
      expect(outcome).toMatchObject({ status: 'failed', code: 'error' });
      expect((outcome as { detail: string }).detail).toMatch(/^LibreOffice took longer than/);
      expect(ctx.children.every((child) => !isRunning(child.pid))).toBe(true);
      expect(existsSync(`${input}.pdf`)).toBe(false);
    }, 120_000);
  },
);

/**
 * Opens a document (not converting it) and waits up to `ms` for `marker`: how
 * long it took to appear, or null if it did not. A new profile's first start
 * sets it up and asks to be started again, which it is.
 */
async function openFor(
  profile: string,
  document: string,
  marker: string,
  ms: number,
): Promise<number | null> {
  const args = [
    `-env:UserInstallation=${fileUrl(profile)}`,
    '--headless',
    '--norestore',
    '--nolockcheck',
    document,
  ];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    let exitCode: number | null | undefined;
    const started = Date.now();
    const open = exec(SOFFICE!, args, { signal: controller.signal }).then(
      (result) => {
        exitCode = result.code;
      },
      () => undefined,
    );
    const appeared = await until(
      () => existsSync(marker) || exitCode !== undefined || undefined,
      ms,
    ).then(
      () => existsSync(marker),
      () => false,
    );
    const took = Date.now() - started;
    controller.abort();
    await open;
    if (appeared) return took;
    if (exitCode !== 81) return null;
  }
  return null;
}

/** Converts with a new profile and LibreOffice's own settings. */
async function runPlain(profile: string, input: string, outDir: string): Promise<void> {
  const args = [
    `-env:UserInstallation=${fileUrl(profile)}`,
    '--headless',
    '--norestore',
    '--convert-to',
    'pdf',
    '--outdir',
    outDir,
    input,
  ];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await exec(SOFFICE!, args, { signal: AbortSignal.timeout(120_000) });
    if (result.code !== 81) return;
  }
}

/** A web server that answers every request with "not found", reporting each. */
async function listen(onRequest: (url: string) => void): Promise<Server> {
  const server = createServer((request, response) => {
    onRequest(`${request.method} ${request.url}`);
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

/** Waits for `check` to return something, up to `ms`. */
async function until<T>(check: () => T | undefined | false, ms = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - started > ms) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
