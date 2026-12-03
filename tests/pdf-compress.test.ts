import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from '@cantoo/pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import type { PdfCompressLevel } from '@shared/tools/pdf-compress';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import { isEncrypted, pageCount, protectPdf, qpdf } from './helpers/pdf';

// The real PDF Compress processor driving the real bundled qpdf.

const LINE = 'The quick brown fox jumps over the lazy dog. Pack my box with five dozen jugs. ';

let dir: string;
let loose: string; // text-heavy and saved inefficiently: plenty for a lossless re-pack to gain
let count = 0;

/** A text PDF saved the way a careless producer would: no object streams. */
async function textPdf(path: string, pages: number): Promise<void> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < pages; p += 1) {
    const page = doc.addPage([595, 842]);
    for (let l = 0; l < 50; l += 1) {
      page.drawText(`${p}.${l} ${LINE}`.slice(0, 92), { x: 40, y: 800 - l * 15, size: 9, font });
    }
  }
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

/** A PDF whose form holds a filled-in signature field (it need not validate). */
async function signedPdf(path: string, signed: boolean): Promise<void> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  const { context } = doc;
  const field = context.obj({
    FT: 'Sig',
    T: PDFString.of('Signature1'),
    Type: 'Annot',
    Subtype: 'Widget',
    Rect: [20, 20, 180, 60],
    P: page.ref,
  });
  if (signed) {
    field.set(
      PDFName.of('V'),
      context.obj({
        Type: 'Sig',
        Filter: 'Adobe.PPKLite',
        SubFilter: 'adbe.pkcs7.detached',
        ByteRange: [0, 100, 200, 300],
        Contents: PDFHexString.of('00'.repeat(64)),
      }),
    );
  }
  const fieldRef = context.register(field);
  page.node.set(PDFName.of('Annots'), context.obj([fieldRef]));
  doc.catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [fieldRef], SigFlags: 3 }));
  await writeFile(path, await doc.save({ useObjectStreams: false }));
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-pdf-compress-'));
  loose = join(dir, 'loose.pdf');
  await textPdf(loose, 30);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function compress(
  inputPath: string,
  level: PdfCompressLevel,
  signal?: AbortSignal,
): Promise<{ outcome: Outcome; outputPath: string }> {
  count += 1;
  const outputPath = join(dir, 'output', `${count}.pdf`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'pdf-compress',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: { level },
  };
  return { outcome: await runTask(task, testContext({ signal })), outputPath };
}

describe('Light: a lossless re-pack', () => {
  it('makes an inefficiently saved PDF much smaller without touching the original', async () => {
    const before = await readFile(loose);
    const { outcome, outputPath } = await compress(loose, 'light');
    expect(outcome.status).toBe('done');

    const after = (await stat(outputPath)).size;
    expect(outcome.status === 'done' && outcome.outputBytes).toBe(after);
    expect(after).toBeLessThan(before.length * 0.7);
    expect(await pageCount(outputPath)).toBe(30);
    expect((await qpdf('--check', outputPath)).code).toBe(0);
    expect(Buffer.compare(before, await readFile(loose))).toBe(0);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it('keeps nothing when the result would not be smaller', async () => {
    // Its own output is already as tight as this level makes it.
    const first = await compress(loose, 'light');
    const { outcome, outputPath } = await compress(first.outputPath, 'light');
    expect(outcome).toMatchObject({ status: 'skipped', code: 'not-smaller' });
    expect(existsSync(outputPath)).toBe(false);
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it('keeps the restrictions of a PDF that opens without a password', async () => {
    const restricted = join(dir, 'restricted.pdf');
    await protectPdf(loose, restricted, { user: '', owner: 'owner', restrict: true });
    const { outcome, outputPath } = await compress(restricted, 'light');
    expect(outcome.status).toBe('done');
    expect(await isEncrypted(outputPath)).toBe(true);
    // Still opens for anyone, exactly as before.
    expect((await qpdf('--requires-password', outputPath)).code).toBe(3);
  });
});

describe('files it must not touch', () => {
  it('skips a password-protected PDF and points to Unlock', async () => {
    const locked = join(dir, 'locked.pdf');
    await protectPdf(loose, locked, { user: 'secret', owner: 'owner' });
    const { outcome, outputPath } = await compress(locked, 'light');
    expect(outcome).toMatchObject({ status: 'skipped', code: 'password-protected' });
    expect(outcome.status === 'skipped' && outcome.detail).toMatch(/Unlock it first/);
    expect(existsSync(outputPath)).toBe(false);
  });

  it('skips a digitally signed PDF, whose signature a rewrite would break', async () => {
    const signed = join(dir, 'signed.pdf');
    await signedPdf(signed, true);
    const { outcome, outputPath } = await compress(signed, 'light');
    expect(outcome).toMatchObject({ status: 'skipped', code: 'signed' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('does not mistake an empty signature box for a signature', async () => {
    const unsigned = join(dir, 'unsigned-form.pdf');
    await signedPdf(unsigned, false);
    const { outcome } = await compress(unsigned, 'light');
    expect(outcome.status === 'skipped' && outcome.code).not.toBe('signed');
  });

  it('reports a file that is not a PDF', async () => {
    const fake = join(dir, 'fake.pdf');
    await writeFile(fake, 'not a pdf');
    const { outcome, outputPath } = await compress(fake, 'light');
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('reports a truncated PDF', async () => {
    const cut = join(dir, 'cut.pdf');
    await writeFile(cut, (await readFile(loose)).subarray(0, 500));
    expect((await compress(cut, 'light')).outcome.status).toBe('failed');
  });
});

describe('engine and cancellation', () => {
  it('says so when the PDF engine is not installed', async () => {
    count += 1;
    const task: SingleTask = {
      kind: 'single',
      taskId: `t${count}`,
      toolId: 'pdf-compress',
      jobId: `j${count}`,
      inputPath: loose,
      outputPath: join(dir, 'output', `${count}.pdf`),
      options: { level: 'light' },
    };
    const outcome = await runTask(task, { ...testContext(), binary: () => null });
    expect(outcome).toMatchObject({ status: 'failed', code: 'engine-missing' });
  });

  it('rejects options that are not a known level', async () => {
    const { outcome } = await compress(loose, 'extreme' as PdfCompressLevel);
    expect(outcome.status).toBe('failed');
  });

  it('stops when cancelled, leaving nothing behind', async () => {
    const controller = new AbortController();
    controller.abort();
    const { outcome, outputPath } = await compress(loose, 'light', controller.signal);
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
