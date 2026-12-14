import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFName, StandardFonts } from '@cantoo/pdf-lib';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import officeCrypto from 'officecrypto-tool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { METADATA_INPUT_EXTS, metadataManifest } from '@shared/tools/metadata';
import { emptyProperties, propertyTargets } from '../src/engine/processors/metadata/office';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import { zip } from './helpers/office';
import { isEncrypted, pageCount, protectPdf, signedPdf } from './helpers/pdf';

// The real processor: qpdf for PDFs, the package rewritten part by part for
// Office files. Every fixture carries a name that must not be in the copy.

const SECRET = 'Jane Q. Example';
/** As pdf-lib writes it into the document information: UTF-16, in hex. */
const SECRET_HEX = Buffer.from(SECRET, 'utf16le').swap16().toString('hex').toUpperCase();

let dir: string;
let serial = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'metadata-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(
  inputPath: string,
  ext: string,
): Promise<{ outcome: Outcome; outputPath: string }> {
  serial += 1;
  const outputPath = join(dir, `out-${serial}${ext}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${serial}`,
    toolId: 'metadata',
    jobId: `j${serial}`,
    inputPath,
    outputPath,
    options: {},
  };
  return { outcome: await runTask(task, testContext()), outputPath };
}

// ── PDFs ───────────────────────────────────────────────────────────────────

const XMP = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator><rdf:Seq><rdf:li>${SECRET}</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

async function makePdf(
  name: string,
  { info = true, xmp = false, pages = 2 }: { info?: boolean; xmp?: boolean; pages?: number } = {},
): Promise<string> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let page = 0; page < pages; page += 1) {
    doc.addPage([300, 200]).drawText(`Body text ${page + 1}`, { x: 24, y: 100, size: 14, font });
  }
  if (info) {
    doc.setTitle('Quarterly plan');
    doc.setAuthor(SECRET);
    doc.setSubject('Plans');
    doc.setKeywords(['plan', 'quarter']);
    doc.setCreator('Some Word Processor');
    doc.setProducer('Some PDF Library');
    doc.setCreationDate(new Date(2024, 0, 2));
    doc.setModificationDate(new Date(2024, 0, 3));
  }
  if (xmp) {
    const stream = doc.context.stream(XMP, { Type: 'Metadata', Subtype: 'XML' });
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(stream));
  }
  const path = join(dir, name);
  // Nothing compressed, so that a name left anywhere in the file would be found.
  await writeFile(path, await doc.save({ useObjectStreams: false }));
  return path;
}

/** What a PDF reader finds the file says about itself. */
async function infoOf(path: string): Promise<{ info: boolean; xmp: boolean; text: string }> {
  const bytes = await readFile(path);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  return {
    info: doc.context.trailerInfo.Info !== undefined,
    xmp: doc.catalog.has(PDFName.of('Metadata')),
    text: bytes.toString('latin1'),
  };
}

describe('PDFs', () => {
  it('takes out the document information and the XMP metadata, and nothing else', async () => {
    const input = await makePdf('both.pdf', { xmp: true });
    // The name is in the file twice: as text in the XMP, in hex in the information.
    expect((await infoOf(input)).text).toContain(SECRET);
    expect((await infoOf(input)).text.toUpperCase()).toContain(SECRET_HEX);

    const { outcome, outputPath } = await run(input, '.pdf');
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Removed 8 properties and the XMP metadata.',
    });
    const after = await infoOf(outputPath);
    expect(after.info).toBe(false);
    expect(after.xmp).toBe(false);
    expect(after.text).not.toContain(SECRET);
    expect(after.text.toUpperCase()).not.toContain(SECRET_HEX);
    expect(after.text).not.toMatch(/\/(Info|Author|Producer|Creator|CreationDate|ModDate)\b/);
    expect(await pageCount(outputPath)).toBe(2);
    // The original still says what it said.
    expect((await infoOf(input)).info).toBe(true);
  });

  it('says what it found when there is only one of the two', async () => {
    const onlyInfo = await run(await makePdf('info.pdf'), '.pdf');
    expect(onlyInfo.outcome).toMatchObject({ status: 'done', detail: 'Removed 8 properties.' });
    const onlyXmp = await run(await makePdf('xmp.pdf', { info: false, xmp: true }), '.pdf');
    expect(onlyXmp.outcome).toMatchObject({ status: 'done', detail: 'Removed the XMP metadata.' });
    expect((await infoOf(onlyXmp.outputPath)).text).not.toContain(SECRET);
  });

  it('makes no copy of a PDF that says nothing about itself', async () => {
    const { outcome } = await run(await makePdf('bare.pdf', { info: false }), '.pdf');
    expect(outcome).toMatchObject({ status: 'skipped', code: 'nothing-to-do' });
  });

  it('has nothing left to remove in its own copy', async () => {
    const first = await run(await makePdf('twice.pdf', { xmp: true }), '.pdf');
    const second = await run(first.outputPath, '.pdf');
    expect(second.outcome).toMatchObject({ status: 'skipped', code: 'nothing-to-do' });
  });

  it('keeps the limits of a restricted PDF, and leaves a locked one to Unlock', async () => {
    const plain = await makePdf('plain.pdf');
    const restricted = join(dir, 'restricted.pdf');
    await protectPdf(plain, restricted, { user: '', owner: 'owner', restrict: true });
    const kept = await run(restricted, '.pdf');
    expect(kept.outcome).toMatchObject({ status: 'done', detail: 'Removed 8 properties.' });
    expect(await isEncrypted(kept.outputPath)).toBe(true);
    expect((await infoOf(kept.outputPath)).info).toBe(false);

    const locked = join(dir, 'locked.pdf');
    await protectPdf(plain, locked, { user: 'open', owner: 'owner' });
    expect((await run(locked, '.pdf')).outcome).toMatchObject({
      status: 'skipped',
      code: 'password-protected',
    });
  });

  it('leaves a signed PDF alone', async () => {
    const signed = join(dir, 'signed.pdf');
    await signedPdf(signed, true);
    expect((await run(signed, '.pdf')).outcome).toMatchObject({
      status: 'skipped',
      code: 'signed',
    });
  });

  it('says so when the file is not a PDF', async () => {
    const fake = join(dir, 'fake.pdf');
    await writeFile(fake, 'not a pdf at all');
    expect((await run(fake, '.pdf')).outcome).toMatchObject({
      status: 'failed',
      code: 'read-error',
    });
  });
});

// ── Office files ───────────────────────────────────────────────────────────

const TYPES =
  '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>';
const REL = 'http://schemas.openxmlformats.org';
const rels = (core = 'docProps/core.xml'): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${REL}/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="${REL}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
  `<Relationship Id="rId2" Type="${REL}/package/2006/relationships/metadata/core-properties" Target="${core}"/>` +
  `<Relationship Id="rId3" Type="${REL}/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
  `<Relationship Id="rId4" Type="${REL}/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>`;
const CORE =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<cp:coreProperties xmlns:cp="${REL}/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
  `<dc:title>Quarterly plan</dc:title><dc:creator>${SECRET}</dc:creator><cp:lastModifiedBy>${SECRET}</cp:lastModifiedBy><cp:revision>7</cp:revision>` +
  '<dcterms:created xsi:type="dcterms:W3CDTF">2024-01-02T03:04:05Z</dcterms:created></cp:coreProperties>';
const APP =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="${REL}/officeDocument/2006/extended-properties" xmlns:vt="${REL}/officeDocument/2006/docPropsVTypes">` +
  '<Template>C:\\Users\\jane\\Templates\\Plan.dotx</Template><TotalTime>412</TotalTime><Application>Microsoft Office Word</Application>' +
  '<TitlesOfParts><vt:vector size="1" baseType="lpstr"><vt:lpstr>Title</vt:lpstr></vt:vector></TitlesOfParts><Company>Example Ltd</Company></Properties>';
const CUSTOM =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="${REL}/officeDocument/2006/custom-properties" xmlns:vt="${REL}/officeDocument/2006/docPropsVTypes">` +
  '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Client"><vt:lpwstr>Acme</vt:lpwstr></property></Properties>';
const body = (inside = '<w:p><w:r><w:t>Body text stays.</w:t></w:r></w:p>'): string =>
  `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${REL}/wordprocessingml/2006/main"><w:body>${inside}</w:body></w:document>`;

async function makeDocx(
  name: string,
  parts: ReadonlyArray<readonly [string, string | Uint8Array]>,
): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, await zip(parts));
  return path;
}

const FULL: ReadonlyArray<readonly [string, string]> = [
  ['[Content_Types].xml', TYPES],
  ['_rels/.rels', rels()],
  ['docProps/core.xml', CORE],
  ['docProps/app.xml', APP],
  ['docProps/custom.xml', CUSTOM],
  ['word/document.xml', body()],
];

/** Every part of a package, by name, as text. */
async function partsOf(path: string): Promise<Map<string, string>> {
  const reader = new ZipReader(new Uint8ArrayReader(await readFile(path)));
  const parts = new Map<string, string>();
  for (const entry of await reader.getEntries()) {
    if (entry.directory) continue;
    const bytes = await entry.getData(new Uint8ArrayWriter());
    parts.set(entry.filename, Buffer.from(bytes).toString('utf8'));
  }
  await reader.close();
  return parts;
}

describe('emptying a properties part', () => {
  it('keeps the outermost element as written and counts what was inside it', () => {
    const result = emptyProperties(CORE)!;
    expect(result.removed).toBe(5);
    expect(result.xml.startsWith(CORE.slice(0, CORE.indexOf('<dc:title>')))).toBe(true);
    expect(result.xml.endsWith('</cp:coreProperties>')).toBe(true);
    expect(result.xml).not.toContain(SECRET);
    // A property with properties inside it is one property.
    expect(emptyProperties(APP)!.removed).toBe(5);
    expect(emptyProperties(CUSTOM)!.removed).toBe(1);
  });

  it('has nothing to remove from a part that is already empty', () => {
    expect(emptyProperties('<?xml version="1.0"?><Properties xmlns="x"/>')).toMatchObject({
      removed: 0,
    });
    expect(emptyProperties(emptyProperties(CORE)!.xml)!.removed).toBe(0);
  });

  it('is not misled by comments, quoted angle brackets or text that is not XML', () => {
    const tricky =
      '<?xml version="1.0"?><!-- <a> --><P note="a > b"><a x=\'</P>\'>1</a><![CDATA[</P><b>]]><c/></P>';
    expect(emptyProperties(tricky)).toEqual({
      xml: '<?xml version="1.0"?><!-- <a> --><P note="a > b"></P>',
      removed: 2,
    });
    expect(emptyProperties('just words')).toBeNull();
    expect(emptyProperties('<a><b></a>')).toBeNull();
  });

  it('finds the parts the package itself points at', () => {
    expect(propertyTargets(rels('/meta/core-props.xml'))).toEqual([
      'meta/core-props.xml',
      'docProps/app.xml',
      'docProps/custom.xml',
    ]);
    expect(propertyTargets('')).toEqual([]);
  });
});

describe('Office files', () => {
  it('empties the three kinds of properties and copies every other part as it is', async () => {
    const input = await makeDocx('full.docx', FULL);
    const { outcome, outputPath } = await run(input, '.docx');
    expect(outcome).toMatchObject({ status: 'done', detail: 'Removed 11 properties.' });
    expect(outcome).not.toHaveProperty('warning');

    const before = await partsOf(input);
    const after = await partsOf(outputPath);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, text] of after) {
      if (name.startsWith('docProps/')) {
        expect(text).not.toMatch(/Jane|Example Ltd|Acme|Templates|2024/);
      } else {
        expect(text).toBe(before.get(name));
      }
    }
    expect(after.get('docProps/core.xml')).toMatch(
      /<cp:coreProperties [^>]+><\/cp:coreProperties>$/,
    );
    expect((await readFile(outputPath)).toString('latin1')).not.toContain(SECRET);
  });

  it('finds a properties part under another name', async () => {
    const input = await makeDocx('moved.docx', [
      ['[Content_Types].xml', TYPES],
      ['_rels/.rels', rels('meta/core-props.xml')],
      ['meta/core-props.xml', CORE],
      ['word/document.xml', body()],
    ]);
    const { outcome, outputPath } = await run(input, '.docx');
    expect(outcome).toMatchObject({ status: 'done', detail: 'Removed 5 properties.' });
    expect((await partsOf(outputPath)).get('meta/core-props.xml')).not.toContain(SECRET);
  });

  it('warns when comments or tracked changes still name people', async () => {
    const commented = await makeDocx('commented.docx', [
      ...FULL,
      ['word/comments.xml', `<w:comments><w:comment w:author="${SECRET}"/></w:comments>`],
    ]);
    const first = await run(commented, '.docx');
    expect(first.outcome).toMatchObject({ status: 'done', warning: true });
    expect((first.outcome as { detail: string }).detail).toBe(
      'Removed 11 properties. Comments or tracked changes in it still name people.',
    );

    const tracked = await makeDocx('tracked.docx', [
      ...FULL.slice(0, 5),
      [
        'word/document.xml',
        body(`<w:p><w:ins w:id="1" w:author="${SECRET}"><w:r><w:t>new</w:t></w:r></w:ins></w:p>`),
      ],
    ]);
    expect((await run(tracked, '.docx')).outcome).toMatchObject({ status: 'done', warning: true });
  });

  it('makes no copy of a file with no properties, or with empty ones', async () => {
    const bare = await makeDocx('bare.docx', [
      ['[Content_Types].xml', TYPES],
      ['word/document.xml', body()],
    ]);
    expect((await run(bare, '.docx')).outcome).toMatchObject({
      status: 'skipped',
      code: 'nothing-to-do',
    });
    const first = await run(await makeDocx('again.docx', FULL), '.docx');
    expect((await run(first.outputPath, '.docx')).outcome).toMatchObject({
      status: 'skipped',
      code: 'nothing-to-do',
    });
  });

  it.each(['plain.docx', 'sheet.xlsx', 'three-slides.pptx'])(
    'cleans %s, a file written by a real office program',
    async (name) => {
      const input = join(process.cwd(), 'tests', 'fixtures', 'office', name);
      const ext = name.slice(name.lastIndexOf('.'));
      const { outcome, outputPath } = await run(input, ext);
      expect(outcome).toMatchObject({ status: 'done' });
      const before = await partsOf(input);
      const after = await partsOf(outputPath);
      expect([...after.keys()]).toEqual([...before.keys()]);
      for (const [part, text] of after) {
        if (/^docProps\/(core|app|custom)\.xml$/.test(part)) {
          expect(emptyProperties(text)).toMatchObject({ removed: 0 });
        } else {
          expect(text).toBe(before.get(part));
        }
      }
      expect((await run(outputPath, ext)).outcome).toMatchObject({ code: 'nothing-to-do' });
    },
  );

  it('leaves a file with a password to Unlock', async () => {
    const plain = await zip(FULL);
    const locked = join(dir, 'locked.docx');
    await writeFile(locked, officeCrypto.encrypt(Buffer.from(plain), { password: 'open' }));
    expect((await run(locked, '.docx')).outcome).toMatchObject({
      status: 'skipped',
      code: 'password-protected',
    });
  });

  it('says so when the file is not an Office document', async () => {
    const text = join(dir, 'text.docx');
    await writeFile(text, 'plain words');
    expect((await run(text, '.docx')).outcome).toMatchObject({
      status: 'failed',
      code: 'read-error',
    });
    const otherZip = await makeDocx('other.docx', [['readme.txt', 'hello']]);
    expect((await run(otherZip, '.docx')).outcome).toMatchObject({
      status: 'failed',
      code: 'read-error',
    });
  });

  it('does not take a Word 97 file for a .docx, whatever its name says', async () => {
    const fixture = await readFile(join(process.cwd(), 'tests', 'fixtures', 'office', 'open.doc'));
    const locked = join(dir, 'old-locked.docx');
    await writeFile(locked, fixture);
    expect((await run(locked, '.docx')).outcome).toMatchObject({
      status: 'skipped',
      code: 'password-protected',
    });
    // The same document with its password taken off.
    const open = join(dir, 'old-open.docx');
    await writeFile(open, await officeCrypto.decrypt(fixture, { password: 'Open-Pw_1 ż' }));
    expect((await run(open, '.docx')).outcome).toMatchObject({
      status: 'failed',
      code: 'unsupported',
    });
  });
});

describe('the tool', () => {
  it('keeps each file in its own format', () => {
    for (const ext of METADATA_INPUT_EXTS) expect(metadataManifest.outputExt(ext, {})).toBe(ext);
    expect(metadataManifest.optionsSchema.safeParse({}).success).toBe(true);
    expect(metadataManifest.optionsSchema.safeParse({ extra: 1 }).success).toBe(false);
  });
});
