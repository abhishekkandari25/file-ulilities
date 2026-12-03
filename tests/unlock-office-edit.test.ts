import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  configure,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';
import officeCrypto from 'officecrypto-tool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { stripProtection } from '../src/engine/processors/unlock/office-edit';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';

// Edit protection in modern Office files: a "password to modify", a protected
// sheet, a locked workbook, Word's "restrict editing". None of it is
// encryption, so none of it needs a password to remove.

configure({ useWebWorkers: false });

let dir: string;
let count = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-unlock-edit-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Part {
  name: string;
  data: string | Uint8Array;
  /** Keep uncompressed, as pictures inside Office files often are. */
  stored?: boolean;
}

const bytesOf = (data: string | Uint8Array): Uint8Array =>
  typeof data === 'string' ? new TextEncoder().encode(data) : data;

/** A package written the way an ordinary ZIP tool would, extras and all. */
async function pack(parts: Part[]): Promise<Buffer> {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  for (const part of parts) {
    await writer.add(part.name, new Uint8ArrayReader(bytesOf(part.data)), {
      level: part.stored ? 0 : 6,
    });
  }
  return Buffer.from(await writer.close());
}

interface Unpacked {
  names: string[];
  content: Map<string, Buffer>;
  /** Compressed bytes of each part, exactly as they sit in the file. */
  compressed: Map<string, Buffer>;
  stored: Map<string, boolean>;
  /** From each part's own header: is a trailing data descriptor used, and are there extra fields? */
  plainHeaders: boolean;
}

async function unpack(file: Uint8Array): Promise<Unpacked> {
  const reader = new ZipReader(new Uint8ArrayReader(file));
  const out: Unpacked = {
    names: [],
    content: new Map(),
    compressed: new Map(),
    stored: new Map(),
    plainHeaders: true,
  };
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  for (const entry of await reader.getEntries()) {
    if (entry.directory) continue;
    out.names.push(entry.filename);
    out.content.set(entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter())));
    out.compressed.set(
      entry.filename,
      Buffer.from(await entry.getData(new Uint8ArrayWriter(), { passThrough: true })),
    );
    out.stored.set(entry.filename, entry.compressionMethod === 0);
    const flags = view.getUint16(entry.offset + 6, true);
    const extraLength = view.getUint16(entry.offset + 28, true);
    if ((flags & 0x0008) !== 0 || extraLength !== 0) out.plainHeaders = false;
  }
  await reader.close();
  return out;
}

const text = (unpacked: Unpacked, name: string): string =>
  unpacked.content.get(name)!.toString('utf8');

async function unlock(
  inputPath: string,
  secrets: string[] = [],
  copyUnprotected = false,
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
    options: { copyUnprotected },
  };
  return { outcome: await runTask(task, testContext({ secrets })), outputPath };
}

async function save(name: string, bytes: Uint8Array): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, bytes);
  return path;
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

const WRITE_PROTECTION =
  '<w:writeProtection w:cryptProviderType="rsaAES" w:cryptAlgorithmClass="hash" w:cryptAlgorithmType="typeAny" w:cryptAlgorithmSid="14" w:cryptSpinCount="100000" w:hash="q83vEjRWeJA=" w:salt="AAECAwQFBgc="/>';
const DOCUMENT_PROTECTION =
  '<w:documentProtection w:edit="readOnly" w:enforcement="1" w:cryptProviderType="rsaAES" w:hash="3q2+7w==" w:salt="AQIDBA=="/>';

const wordSettings = (protection: string): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<w:settings ${W}><w:zoom w:percent="100"/>${protection}<w:defaultTabStop w:val="720"/><w:compat/></w:settings>`;

const wordParts = (settings: string | Uint8Array): Part[] => [
  { name: '[Content_Types].xml', data: CONTENT_TYPES },
  { name: '_rels/.rels', data: '<Relationships/>' },
  {
    name: 'word/document.xml',
    data: `<w:document ${W}><w:body><w:p><w:r><w:t>Zażółć gęślą jaźń</w:t></w:r></w:p></w:body></w:document>`,
  },
  { name: 'word/settings.xml', data: settings },
  { name: 'word/media/image1.png', data: new Uint8Array(4000).fill(7), stored: true },
];

describe('finding the protecting element in a part', () => {
  const word = {
    writeProtection: (a: ReadonlyMap<string, string>) => a.has('hash'),
    documentProtection: (a: ReadonlyMap<string, string>) => a.get('enforcement') === '1',
  };
  const sheet = { sheetProtection: () => true };

  it('removes it and leaves every other character as it was', () => {
    const before = wordSettings(WRITE_PROTECTION + DOCUMENT_PROTECTION);
    const { xml, removed } = stripProtection(before, word);
    expect(removed).toBe(2);
    expect(xml).toBe(wordSettings(''));
  });

  it('is not confused by ">" or "/" inside an attribute value', () => {
    const tricky = '<w:documentProtection w:hash="a/>b" w:enforcement="1" w:salt=\'x>y\'/>';
    expect(stripProtection(wordSettings(tricky), word).xml).toBe(wordSettings(''));
  });

  it('handles any namespace prefix, none at all, and a separate closing tag', () => {
    for (const element of [
      '<sheetProtection sheet="1"/>',
      '<x:sheetProtection sheet="1" />',
      '<x:sheetProtection sheet="1"></x:sheetProtection>',
      '<main:sheetProtection\n  sheet="1"\n></main:sheetProtection >',
    ]) {
      const { xml, removed } = stripProtection(`<worksheet><a/>${element}<b/></worksheet>`, sheet);
      expect(removed, element).toBe(1);
      expect(xml, element).toBe('<worksheet><a/><b/></worksheet>');
    }
  });

  it('leaves elements that only look similar', () => {
    const xml =
      '<worksheet><sheetProtections/><mysheetProtection/><x:sheetProtectionOld a="1"/></worksheet>';
    expect(stripProtection(xml, sheet)).toEqual({ xml, removed: 0 });
  });

  it('leaves an element that is present but switched off', () => {
    const off = '<w:documentProtection w:edit="readOnly" w:enforcement="0" w:hash="3q2+7w=="/>';
    const xml = wordSettings(off);
    expect(stripProtection(xml, word)).toEqual({ xml, removed: 0 });
  });
});

describe('Word', () => {
  it('removes a "password to modify" and "restrict editing" from a file that opens freely', async () => {
    const source = await pack(wordParts(wordSettings(WRITE_PROTECTION + DOCUMENT_PROTECTION)));
    const input = await save('protected.docx', source);

    const { outcome, outputPath } = await unlock(input);
    expect(outcome).toMatchObject({
      status: 'done',
      code: 'unlocked-without-password',
      detail: 'Needed no password. Edit protection removed.',
    });

    const before = await unpack(source);
    const after = await unpack(await readFile(outputPath));
    expect(text(after, 'word/settings.xml')).toBe(wordSettings(''));
    // Same parts, in the same order; everything but the settings untouched,
    // down to the compressed bytes.
    expect(after.names).toEqual(before.names);
    for (const name of before.names.filter((n) => n !== 'word/settings.xml')) {
      expect(after.content.get(name)!.equals(before.content.get(name)!), name).toBe(true);
      expect(after.compressed.get(name)!.equals(before.compressed.get(name)!), name).toBe(true);
    }
    expect(after.stored.get('word/media/image1.png')).toBe(true);
    // Written the plain way Office itself writes packages.
    expect(after.plainHeaders).toBe(true);
    // The original is only ever read.
    expect(sha(await readFile(input))).toBe(sha(source));
  });

  it('removes it as well when the file also had a password to open', async () => {
    const plain = await pack(wordParts(wordSettings(WRITE_PROTECTION)));
    const input = await save(
      'both.docx',
      officeCrypto.encrypt(plain, { password: 'open me' }) as Buffer,
    );

    const { outcome, outputPath } = await unlock(input, ['open me']);
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: expect.any(Number),
      detail: 'Edit protection removed as well.',
    });
    const after = await unpack(await readFile(outputPath));
    expect(text(after, 'word/settings.xml')).toBe(wordSettings(''));
    expect(text(after, 'word/document.xml')).toContain('Zażółć gęślą jaźń');
  });

  it('still needs the password to open before it can do anything', async () => {
    const plain = await pack(wordParts(wordSettings(WRITE_PROTECTION)));
    const input = await save(
      'locked.docx',
      officeCrypto.encrypt(plain, { password: 'open me' }) as Buffer,
    );
    const { outcome, outputPath } = await unlock(input, ['wrong']);
    expect(outcome).toMatchObject({ status: 'failed', code: 'wrong-password' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('calls a file with protection switched off "not locked", and writes nothing', async () => {
    const off = '<w:documentProtection w:edit="readOnly" w:enforcement="0"/>';
    const source = await pack(wordParts(wordSettings(off)));
    const input = await save('off.docx', source);

    const skipped = await unlock(input);
    expect(skipped.outcome).toMatchObject({ status: 'skipped', code: 'not-protected' });
    expect(existsSync(skipped.outputPath)).toBe(false);

    // Asked to copy unprotected files too, it copies this one exactly.
    const copied = await unlock(input, [], true);
    expect(copied.outcome).toMatchObject({ status: 'done', code: 'not-protected' });
    expect(sha(await readFile(copied.outputPath))).toBe(sha(source));
  });

  it('copes with a part stored as UTF-16', async () => {
    const utf16 = (xml: string): Buffer =>
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]);
    const input = await save(
      'utf16.docx',
      await pack(wordParts(utf16(wordSettings(DOCUMENT_PROTECTION)))),
    );
    const { outcome, outputPath } = await unlock(input);
    expect(outcome).toMatchObject({ status: 'done', code: 'unlocked-without-password' });
    const after = await unpack(await readFile(outputPath));
    expect(after.content.get('word/settings.xml')!.equals(utf16(wordSettings('')))).toBe(true);
  });
});

describe('Excel', () => {
  const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const SHEET_PROTECTION =
    '<sheetProtection algorithmName="SHA-512" hashValue="3q2+7w==" saltValue="AQIDBA==" spinCount="100000" sheet="1" objects="1" scenarios="1"/>';
  const sheet = (protection: string): string =>
    `<worksheet ${S}><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData>${protection}<pageMargins left="0.7" right="0.7"/></worksheet>`;
  const workbook = (inner: string): string =>
    `<workbook ${S}>${inner}<sheets><sheet name="Sheet1" sheetId="1"/></sheets></workbook>`;

  const parts = (book: string, sheets: string[], chart = ''): Part[] => [
    { name: '[Content_Types].xml', data: CONTENT_TYPES },
    { name: 'xl/workbook.xml', data: book },
    ...sheets.map((data, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data })),
    ...(chart ? [{ name: 'xl/chartsheets/sheet1.xml', data: chart }] : []),
    { name: 'xl/sharedStrings.xml', data: '<sst/>' },
  ];

  it('removes the password to modify, the workbook lock and every sheet lock', async () => {
    const book = workbook(
      '<fileSharing readOnlyRecommended="1" userName="A" reservationPassword="CC1A"/>' +
        '<workbookPr/><workbookProtection workbookPassword="83AF" lockStructure="1"/>',
    );
    const chart = `<chartsheet ${S}><sheetProtection content="1" objects="1"/><drawing/></chartsheet>`;
    const input = await save(
      'locked.xlsx',
      await pack(parts(book, [sheet(SHEET_PROTECTION), sheet(''), sheet(SHEET_PROTECTION)], chart)),
    );

    const { outcome, outputPath } = await unlock(input);
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Needed no password. Edit protection removed.',
    });
    const after = await unpack(await readFile(outputPath));
    expect(text(after, 'xl/workbook.xml')).toBe(workbook('<workbookPr/>'));
    for (const n of [1, 2, 3]) expect(text(after, `xl/worksheets/sheet${n}.xml`)).toBe(sheet(''));
    expect(text(after, 'xl/chartsheets/sheet1.xml')).toBe(
      `<chartsheet ${S}><drawing/></chartsheet>`,
    );
    expect(after.plainHeaders).toBe(true);
  });

  it('does not count "read-only recommended" on its own as a lock', async () => {
    const book = workbook('<fileSharing readOnlyRecommended="1"/>');
    const input = await save('suggestion.xlsx', await pack(parts(book, [sheet('')])));
    const { outcome, outputPath } = await unlock(input);
    expect(outcome).toMatchObject({ status: 'skipped', code: 'not-protected' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('removes a sheet lock that has no password at all', async () => {
    const input = await save(
      'nopass.xlsx',
      await pack(parts(workbook(''), [sheet('<sheetProtection sheet="true"/>')])),
    );
    const { outcome, outputPath } = await unlock(input);
    expect(outcome.status).toBe('done');
    expect(text(await unpack(await readFile(outputPath)), 'xl/worksheets/sheet1.xml')).toBe(
      sheet(''),
    );
  });
});

describe('PowerPoint', () => {
  const presentation = (verifier: string): string =>
    `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst/>${verifier}<p:sldSz cx="9144000" cy="6858000"/></p:presentation>`;
  const VERIFIER =
    '<p:modifyVerifier cryptProviderType="rsaAES" cryptAlgorithmClass="hash" cryptAlgorithmType="typeAny" cryptAlgorithmSid="14" spinCount="100000" saltData="AQIDBA==" hashData="3q2+7w=="/>';
  const parts = (verifier: string): Part[] => [
    { name: '[Content_Types].xml', data: CONTENT_TYPES },
    { name: 'ppt/presentation.xml', data: presentation(verifier) },
    { name: 'ppt/slides/slide1.xml', data: '<p:sld/>' },
  ];

  it('removes a password to modify, which PowerPoint hides behind its own fixed password', async () => {
    // PowerPoint encrypts a write-protected presentation with a published,
    // built-in password, so that it opens (read-only) without asking.
    const input = await save(
      'readonly.pptx',
      officeCrypto.encrypt(await pack(parts(VERIFIER)), {
        password: '/01Hannes Ruescher/01',
      }) as Buffer,
    );
    const { outcome, outputPath } = await unlock(input);
    expect(outcome).toMatchObject({
      status: 'done',
      code: 'unlocked-without-password',
      detail: 'Needed no password. Edit protection removed.',
    });
    const after = await unpack(await readFile(outputPath));
    expect(text(after, 'ppt/presentation.xml')).toBe(presentation(''));
    expect(officeCrypto.isEncrypted(await readFile(outputPath))).toBe(false);
  });

  it('removes it from a presentation that is not encrypted, too', async () => {
    const input = await save('plain-verifier.pptx', await pack(parts(VERIFIER)));
    const { outcome, outputPath } = await unlock(input);
    expect(outcome.status).toBe('done');
    expect(text(await unpack(await readFile(outputPath)), 'ppt/presentation.xml')).toBe(
      presentation(''),
    );
  });
});

describe('files that are not what they claim', () => {
  it('reports a modern Office file that is not a package at all', async () => {
    const input = await save('text.xlsx', Buffer.from('just some text, not a workbook'));
    const { outcome, outputPath } = await unlock(input);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('reports a package that has been cut short', async () => {
    const whole = await pack(wordParts(wordSettings(WRITE_PROTECTION)));
    const input = await save('cut.docx', whole.subarray(0, whole.length - 200));
    const { outcome, outputPath } = await unlock(input);
    expect(outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expect(existsSync(outputPath)).toBe(false);
  });

  it('leaves no partial files behind', async () => {
    const { readdir } = await import('node:fs/promises');
    const left = (await readdir(join(dir, 'output'))).filter((name) => name.endsWith('.partial'));
    expect(left).toEqual([]);
  });
});
