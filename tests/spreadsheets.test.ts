import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { configure, Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import * as XLSX from 'xlsx';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CANCELLED, type Outcome, type SingleTask } from '@shared/engine-protocol';
import {
  NOTHING_TO_GUARD,
  nothingToDo,
  SPREADSHEET_LIMITS,
  spreadsheetsManifest,
  type SpreadsheetOptions,
} from '@shared/tools/spreadsheets';
import { dateText, typeCsvText } from '../src/engine/processors/spreadsheets/cells';
import { checkCompoundFile } from '../src/engine/processors/spreadsheets/cfb-check';
import {
  decodeText,
  detectDelimiter,
  parseCsv,
} from '../src/engine/processors/spreadsheets/csv-read';
import { countValues } from '../src/engine/processors/spreadsheets/workbook-read';
import {
  csvFileNames,
  looksLikeFormula,
  sheetNames,
} from '../src/engine/processors/spreadsheets/write';
import { runTask } from '../src/engine/run-task';
import { testContext, type TestContext } from './helpers/context';

// The Spreadsheets tool through its real processor. Every workbook is built
// here, with the same library the tool reads them with; the two .xls and
// .xlsx files with passwords were made by LibreOffice (see fixtures/office).

configure({ useWebWorkers: false });

const FIXTURES = join(__dirname, 'fixtures', 'office');
const MB = 1024 * 1024;
const BOM = '﻿';

const DEFAULTS: SpreadsheetOptions = spreadsheetsManifest.defaults;

let dir: string;
let n = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-spreadsheets-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A file of its own in a new folder. */
async function input(name: string, data: Uint8Array | string): Promise<string> {
  n += 1;
  const folder = join(dir, `in-${n}`);
  await mkdir(folder);
  const path = join(folder, name);
  await writeFile(path, data);
  return path;
}

interface Run {
  outcome: Outcome;
  /** The planned output: a file, or with several sheets, the folder named like it. */
  outputPath: string;
  outDir: string;
}

async function run(
  inputPath: string,
  options: Partial<SpreadsheetOptions> = {},
  ctx: TestContext = testContext(),
): Promise<Run> {
  n += 1;
  const merged = { ...DEFAULTS, ...options };
  const outDir = join(dir, `out-${n}`);
  const outputPath = join(outDir, `${basename(inputPath, extname(inputPath))}.${merged.format}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${n}`,
    toolId: 'spreadsheets',
    jobId: `j${n}`,
    inputPath,
    outputPath,
    options: merged,
  };
  return { outcome: await runTask(task, ctx), outputPath, outDir };
}

type Value = string | number | boolean | XLSX.CellObject | null | undefined;

interface SheetSpec {
  name: string;
  rows: Value[][];
  hidden?: 0 | 1 | 2;
}

/** A workbook file's bytes, written by SheetJS. */
function book(
  sheets: SheetSpec[],
  bookType: XLSX.BookType = 'xlsx',
  extra: { date1904?: boolean; vbaraw?: Uint8Array } = {},
): Uint8Array {
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet.rows), sheet.name);
  }
  workbook.Workbook = {
    Sheets: sheets.map((sheet) => ({ Hidden: sheet.hidden ?? 0 })),
    WBProps: { date1904: extra.date1904 ?? false },
  };
  if (extra.vbaraw) (workbook as { vbaraw?: unknown }).vbaraw = extra.vbaraw;
  return XLSX.write(workbook, { type: 'buffer', bookType }) as Uint8Array;
}

const text = (path: string): Promise<string> => readFile(path, 'utf8');

/** Every part of a ZIP, by name. */
async function zipParts(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  const parts = new Map<string, Uint8Array>();
  for (const entry of await reader.getEntries()) {
    if (!entry.directory) parts.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
  }
  await reader.close();
  return parts;
}

/** A sheet of a workbook this tool wrote, read back without any conversion. */
function readBack(bytes: Uint8Array): XLSX.WorkBook {
  return XLSX.read(bytes, { type: 'buffer', cellNF: true, cellFormula: true });
}

interface RawEntry {
  name: string;
  data: Uint8Array;
  /** What the entry says it unpacks to, when not the truth. */
  declared?: number;
  deflate?: boolean;
}

/** A ZIP written by hand, so that it can lie about sizes. */
function rawZip(entries: RawEntry[]): Uint8Array {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const stored = entry.deflate ? deflateRawSync(entry.data) : Buffer.from(entry.data);
    const declared = entry.declared ?? entry.data.length;
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(entry.deflate ? 8 : 0, 10);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(stored.length, 20);
    head.writeUInt32LE(declared, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    chunks.push(local, name, stored);
    central.push(head, name);
    offset += local.length + name.length + stored.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, directory, end]));
}

/** The parts a minimal workbook needs, with `sheet` as the XML of its one sheet. */
function workbookParts(sheet: Uint8Array, deflate = true, declared?: number): RawEntry[] {
  const xml = (s: string): Uint8Array => new TextEncoder().encode(s);
  return [
    {
      name: '[Content_Types].xml',
      data: xml(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: xml(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: xml(
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: xml(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
    },
    { name: 'xl/worksheets/sheet1.xml', data: sheet, deflate, declared },
  ];
}

const sheetXml = (cells: string): Uint8Array =>
  new TextEncoder().encode(
    '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      `<sheetData>${cells}</sheetData></worksheet>`,
  );

/** A file of `size` bytes, made without writing them, that starts with `head`. */
async function bigFile(name: string, head: Uint8Array, size: number): Promise<string> {
  const path = await input(name, head);
  const handle = await open(path, 'r+');
  await handle.truncate(size);
  await handle.close();
  return path;
}

const done = (outcome: Outcome): Extract<Outcome, { status: 'done' }> => {
  expect(outcome.status, JSON.stringify(outcome)).toBe('done');
  return outcome as Extract<Outcome, { status: 'done' }>;
};

// ── Workbook → CSV ────────────────────────────────────────────────────────

describe('workbook to CSV', () => {
  it('writes values, full-precision numbers and ISO dates, quoted as RFC 4180 has it', async () => {
    const path = await input(
      'report.xlsx',
      book([
        {
          name: 'Data',
          rows: [
            ['Name', 'Amount', 'When', 'Done', 'Note'],
            ['Ana', 0.1 + 0.2, { t: 'n', v: 45000, z: 'yyyy-mm-dd' }, true, 'a, "b"'],
            [
              'Bo',
              123456789.123456,
              { t: 'n', v: 45000.5, z: 'm/d/yy h:mm' },
              false,
              'line\nbreak',
            ],
            [
              'Cy',
              { t: 'n', v: 3, f: '1+2' },
              { t: 'n', v: 0.75, z: 'h:mm' },
              { t: 'e', v: 0x2a },
              { t: 'n', v: 1.5, z: '[h]:mm' },
            ],
            ['=not a formula', 1e21, { t: 'n', v: 60, z: 'yyyy-mm-dd' }, null, -0.000001],
          ],
        },
      ]),
    );
    // Guarding is off here to show text as the workbook holds it; see "formulas in a CSV".
    const { outcome, outputPath } = await run(path, { guardFormulas: false });
    expect(done(outcome).detail).toBe('1 sheet.');
    expect(await text(outputPath)).toBe(
      BOM +
        'Name,Amount,When,Done,Note\r\n' +
        'Ana,0.30000000000000004,2023-03-15,TRUE,"a, ""b"""\r\n' +
        'Bo,123456789.123456,2023-03-15 12:00:00,FALSE,"line\nbreak"\r\n' +
        'Cy,3,18:00:00,#N/A,36:00:00\r\n' +
        '=not a formula,1e+21,1900-02-29,,-0.000001\r\n',
    );
  });

  it('reads dates of the 1904 date system as the same days', async () => {
    const path = await input(
      'mac.xlsx',
      book(
        [
          {
            name: 'S',
            rows: [[{ t: 'n', v: 0, z: 'yyyy-mm-dd' }], [{ t: 'n', v: 43538, z: 'yyyy-mm-dd' }]],
          },
        ],
        'xlsx',
        {
          date1904: true,
        },
      ),
    );
    const { outcome, outputPath } = await run(path);
    done(outcome);
    expect(await text(outputPath)).toBe(`${BOM}1904-01-01\r\n2023-03-15\r\n`);
  });

  it('pads short rows, keeps empty rows inside the data, and starts at A1', async () => {
    const path = await input(
      'gaps.xlsx',
      book([{ name: 'S', rows: [[], [undefined, 'b2'], [], ['a4', undefined, 'c4']] }]),
    );
    const { outcome, outputPath } = await run(path);
    done(outcome);
    expect(await text(outputPath)).toBe(`${BOM},,\r\n,b2,\r\n,,\r\na4,,c4\r\n`);
  });

  it('quotes a first field that Excel would take for a separator hint', async () => {
    const path = await input('hint.xlsx', book([{ name: 'S', rows: [['sep=;', 'x']] }]));
    const { outcome, outputPath } = await run(path);
    done(outcome);
    expect(await text(outputPath)).toBe(`${BOM}"sep=;",x\r\n`);
  });

  it('turns several sheets into a folder named after the workbook, one CSV per sheet', async () => {
    const path = await input(
      'Budget 2024.xlsx',
      book([
        {
          name: 'Sales|West',
          rows: [
            ['region', 'total'],
            ['West', 10],
          ],
        },
        { name: 'Empty', rows: [] },
        { name: 'CON', rows: [['x']] },
        { name: 'Notes', rows: [['hidden note']], hidden: 1 },
        { name: 'sales|west', rows: [['second']] },
      ]),
    );
    const { outcome, outputPath, outDir } = await run(path);
    const result = done(outcome);
    const folder = join(outDir, 'Budget 2024');
    expect(result.outputPath).toBe(folder);
    expect(result.detail).toBe('4 sheets. Includes 1 hidden sheet.');
    expect(existsSync(outputPath)).toBe(false);
    expect((await readdir(folder)).sort()).toEqual(
      ['Notes.csv', 'Sales_West.csv', '_CON.csv', 'sales_west (2).csv'].sort(),
    );
    expect(await text(join(folder, 'Sales_West.csv'))).toBe(`${BOM}region,total\r\nWest,10\r\n`);
    expect(await text(join(folder, 'Notes.csv'))).toBe(`${BOM}hidden note\r\n`);
    expect(await readdir(outDir)).toEqual(['Budget 2024']);
  });

  it('writes one file when only one of several sheets holds anything', async () => {
    const path = await input(
      'one.xlsx',
      book([
        { name: 'Blank', rows: [] },
        { name: 'Data', rows: [['a']] },
      ]),
    );
    const { outcome, outputPath } = await run(path);
    expect(done(outcome).outputPath).toBeUndefined();
    expect(await text(outputPath)).toBe(`${BOM}a\r\n`);
  });

  it('reads the older .xls format', async () => {
    const path = await input(
      'old.xls',
      book(
        [
          {
            name: 'One',
            rows: [
              ['Name', 'n'],
              ['Zoë €', 1.25],
              ['Date', { t: 'n', v: 45000, z: 'yyyy-mm-dd' }],
            ],
          },
          { name: 'Two', rows: [[true]] },
        ],
        'xls',
      ),
    );
    const { outcome, outDir } = await run(path);
    expect(done(outcome).detail).toBe('2 sheets.');
    expect(await text(join(outDir, 'old', 'One.csv'))).toBe(
      `${BOM}Name,n\r\nZoë €,1.25\r\nDate,2023-03-15\r\n`,
    );
    expect(await text(join(outDir, 'old', 'Two.csv'))).toBe(`${BOM}TRUE\r\n`);
  });

  it('reads an .xlsx saved by LibreOffice', async () => {
    const { outcome, outputPath } = await run(join(FIXTURES, 'sheet.xlsx'));
    expect(done(outcome).detail).toBe('1 sheet.');
    expect(await text(outputPath)).toBe(`${BOM}4242,Real file text 12345\r\n`);
  });

  it('reads an .xlsm for its values; its macros never reach the copy', async () => {
    const macros = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]);
    const path = await input(
      'macro.xlsm',
      book([{ name: 'S', rows: [['v', 2]] }], 'xlsm', { vbaraw: macros }),
    );
    expect([...(await zipParts(await readFile(path))).keys()]).toContain('xl/vbaProject.bin');

    const asCsv = await run(path);
    done(asCsv.outcome);
    expect(await text(asCsv.outputPath)).toBe(`${BOM}v,2\r\n`);

    const asXlsx = await run(path, { format: 'xlsx' });
    done(asXlsx.outcome);
    const parts = await zipParts(await readFile(asXlsx.outputPath));
    expect([...parts.keys()].some((name) => /vba|macro/i.test(name))).toBe(false);
    const types = new TextDecoder().decode(parts.get('[Content_Types].xml'));
    expect(types).toContain('spreadsheetml.sheet.main+xml');
    expect(types).not.toMatch(/vbaProject|sheet\.macroEnabled\.main/);
  });

  it('reads a text file named .xls as a CSV', async () => {
    const path = await input('export.xls', 'id\tname\r\n1\tAna\r\n');
    const { outcome, outputPath } = await run(path);
    expect(done(outcome).detail).toBe('2 rows. Really a text file, so read as a CSV.');
    expect(await text(outputPath)).toBe(`${BOM}id,name\r\n1,Ana\r\n`);
  });
});

// ── Workbook → workbook ───────────────────────────────────────────────────

describe('to an Excel workbook', () => {
  it('keeps values only: no formulas, and dates with a plain date format', async () => {
    const path = await input(
      'calc.xlsx',
      book([
        {
          name: 'Calc',
          rows: [
            [{ t: 'n', v: 3, f: '1+2' }, 'text', true],
            [{ t: 'n', v: 45000.25, z: 'd-mmm-yy h:mm' }, { t: 'e', v: 0x07 }, 0.1 + 0.2],
          ],
        },
        { name: 'Hidden', rows: [['h']], hidden: 1 },
      ]),
    );
    const { outcome, outputPath } = await run(path, { format: 'xlsx', trimSpaces: true });
    expect(done(outcome).detail).toBe('2 sheets. No spaces to trim.');
    const bytes = await readFile(outputPath);
    const sheetPart = new TextDecoder().decode(
      (await zipParts(bytes)).get('xl/worksheets/sheet1.xml'),
    );
    expect(sheetPart).not.toContain('<f>');
    const back = readBack(bytes);
    const calc = back.Sheets.Calc!;
    expect(calc.A1).toMatchObject({ t: 'n', v: 3 });
    expect(calc.A1!.f).toBeUndefined();
    expect(calc.B1).toMatchObject({ t: 's', v: 'text' });
    expect(calc.C1).toMatchObject({ t: 'b', v: true });
    expect(calc.A2).toMatchObject({ t: 'n', v: 45000.25, z: 'yyyy-mm-dd hh:mm:ss' });
    expect(calc.B2).toMatchObject({ t: 'e', v: 0x07 });
    expect(calc.C2).toMatchObject({ t: 'n', v: 0.30000000000000004 });
    expect(back.Workbook?.Sheets?.[1]?.Hidden).toBe(1);
  });

  it('keeps a hidden first sheet hidden, and opens on one that shows', async () => {
    const path = await input(
      'first-hidden.xls',
      book(
        [
          { name: 'Secret', rows: [['s']], hidden: 1 },
          { name: 'Shown', rows: [['v']] },
        ],
        'xls',
      ),
    );
    const { outcome, outputPath } = await run(path, { format: 'xlsx' });
    done(outcome);
    const bytes = await readFile(outputPath);
    const workbookXml = new TextDecoder().decode((await zipParts(bytes)).get('xl/workbook.xml'));
    expect(workbookXml).toContain('activeTab="1"');
    expect(readBack(bytes).Workbook?.Sheets?.map((s) => s.Hidden ?? 0)).toEqual([1, 0]);
  });
});

// ── CSV → workbook ────────────────────────────────────────────────────────

describe('CSV to a workbook', () => {
  it('makes plain numbers numbers, and keeps everything else as text', async () => {
    const path = await input(
      'codes [v2].csv',
      'id,amount,code,big,formula,when,neg,grouped,exp,max\r\n' +
        '00123,42,007,12345678901234567,=1+1,2024-01-05,-3.5,"1,234",1e5,123456789012345\r\n',
    );
    const { outcome, outputPath } = await run(path, { format: 'xlsx' });
    expect(done(outcome).detail).toBe(
      '2 rows. Kept 3 number-like values as text (leading zeros, or more digits than a number keeps).',
    );
    const back = readBack(await readFile(outputPath));
    expect(back.SheetNames).toEqual(['codes _v2_']);
    const sheet = back.Sheets['codes _v2_']!;
    expect(sheet.A2).toMatchObject({ t: 's', v: '00123' });
    expect(sheet.B2).toMatchObject({ t: 'n', v: 42 });
    expect(sheet.C2).toMatchObject({ t: 's', v: '007' });
    expect(sheet.D2).toMatchObject({ t: 's', v: '12345678901234567' });
    expect(sheet.E2).toMatchObject({ t: 's', v: '=1+1' });
    expect(sheet.E2!.f).toBeUndefined();
    expect(sheet.F2).toMatchObject({ t: 's', v: '2024-01-05' });
    expect(sheet.G2).toMatchObject({ t: 'n', v: -3.5 });
    expect(sheet.H2).toMatchObject({ t: 's', v: '1,234' });
    expect(sheet.I2).toMatchObject({ t: 's', v: '1e5' });
    expect(sheet.J2).toMatchObject({ t: 'n', v: 123456789012345 });
  });

  it('types text the way a cautious reader would', () => {
    const kind = (s: string): string => {
      const typed = typeCsvText(s);
      return typed.kind === 'number' ? `n${typed.value}` : typed.numberLike ? 'like' : 'text';
    };
    expect(kind('0')).toBe('n0');
    expect(kind('0.25')).toBe('n0.25');
    expect(kind('-12')).toBe('n-12');
    expect(kind('100000000000000')).toBe('n100000000000000');
    // Sixteen digits or more is an ID or a card number, never a quantity.
    expect(kind('1000000000000000')).toBe('like');
    expect(kind('1234567890123456')).toBe('like');
    expect(kind('0.0000000000000000012345678901234567')).toBe('like');
    expect(kind('-0')).toBe('like');
    expect(kind('+5')).toBe('like');
    expect(kind('.5')).toBe('like');
    expect(kind('0123')).toBe('like');
    expect(kind(' 42')).toBe('text');
    expect(kind('1,5')).toBe('text');
    expect(kind('5%')).toBe('text');
    expect(kind('12/03/2024')).toBe('text');
    expect(kind('=SUM(A1:A2)')).toBe('text');
  });
});

// ── Reading CSV ───────────────────────────────────────────────────────────

describe('reading CSV', () => {
  it('tells the separator: comma, semicolon or tab, or the "sep=" hint', () => {
    expect(detectDelimiter('a,b,c\n1,2,3\n').delimiter).toBe(',');
    expect(detectDelimiter('a;b;c\n1,5;2,5;3\n').delimiter).toBe(';');
    expect(detectDelimiter('a\tb\n"x, y"\t2\n').delimiter).toBe('\t');
    expect(detectDelimiter('name\nAna\nBo\n').delimiter).toBe(',');
    expect(detectDelimiter('"a;b",c\n"d;e",f\n').delimiter).toBe(',');
    const hinted = detectDelimiter('sep=|\r\na|b\r\n');
    expect(hinted).toEqual({ delimiter: '|', text: 'a|b\r\n' });
  });

  it('parses quoted fields, doubled quotes and line breaks inside quotes', () => {
    expect(parseCsv('a,"b,c","say ""hi""","two\r\nlines"\r\n,x\r\n', ',', 100)).toEqual([
      ['a', 'b,c', 'say "hi"', 'two\r\nlines'],
      [null, 'x'],
    ]);
    expect(parseCsv('"open', ',', 10)).toEqual([['open']]);
    expect(parseCsv('a\n\nb', ',', 10)).toEqual([['a'], [null], ['b']]);
    expect(parseCsv('', ',', 10)).toEqual([]);
  });

  it('reads UTF-8 with or without a BOM, UTF-16 with a BOM, and Windows-1252', () => {
    const utf8 = Buffer.from('Zoë,€', 'utf8');
    expect(decodeText(utf8)).toEqual({ text: 'Zoë,€', encoding: 'utf-8' });
    expect(decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]))).toEqual({
      text: 'Zoë,€',
      encoding: 'utf-8',
    });
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Zoë,€', 'utf16le')]);
    expect(decodeText(le)).toEqual({ text: 'Zoë,€', encoding: 'utf-16le' });
    const be = Buffer.from(Buffer.from('Zoë,€', 'utf16le')).swap16();
    expect(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toEqual({
      text: 'Zoë,€',
      encoding: 'utf-16be',
    });
    // "Zoë,€" in Windows-1252: ë is 0xEB, € is 0x80. Not valid UTF-8.
    expect(decodeText(Buffer.from([0x5a, 0x6f, 0xeb, 0x2c, 0x80]))).toEqual({
      text: 'Zoë,€',
      encoding: 'windows-1252',
    });
    expect(decodeText(Buffer.from([0x61, 0x00, 0x62]))).toBeNull();
  });

  it('converts a semicolon CSV in Windows-1252 to a standard one, and says how it was read', async () => {
    const path = await input(
      'euro.csv',
      Buffer.concat([
        Buffer.from('name;price\r\nCaf'),
        Buffer.from([0xe9]),
        Buffer.from(';3,50\r\n'),
      ]),
    );
    const { outcome, outputPath } = await run(path, { removeDuplicates: true });
    expect(done(outcome).detail).toBe(
      '2 rows. Not UTF-8, so read as Windows-1252. No duplicates found.',
    );
    expect(await text(outputPath)).toBe(`${BOM}name,price\r\nCafé,"3,50"\r\n`);
  });

  it('refuses a file named .csv that is not text', async () => {
    const path = await input('binary.csv', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 1]));
    const { outcome } = await run(path, { format: 'xlsx' });
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is not text, so it is not really a CSV.',
    });
  });
});

// ── Cleanup ───────────────────────────────────────────────────────────────

describe('cleanup', () => {
  const messy =
    'a,b\r\n' + //          header
    '  x\u00a0,1\r\n' + // spaces, a no-break one among them
    ',\r\n' + //            blank
    'x,1\r\n' + //          the same as the row above once trimmed
    '\r\n' + //             blank
    'y,2\r\n' +
    'x,1\r\n'; //           a duplicate either way

  it('trims spaces, the no-break space included', async () => {
    const { outcome, outputPath } = await run(await input('m.csv', messy), { trimSpaces: true });
    expect(done(outcome).detail).toBe('7 rows. Trimmed spaces in 1 cell.');
    expect(await text(outputPath)).toBe(`${BOM}a,b\r\nx,1\r\n,\r\nx,1\r\n,\r\ny,2\r\nx,1\r\n`);
  });

  it('drops blank rows', async () => {
    const { outcome, outputPath } = await run(await input('m.csv', messy), { dropBlankRows: true });
    expect(done(outcome).detail).toBe('5 rows. Removed 2 blank rows.');
    expect(await text(outputPath)).toBe(`${BOM}a,b\r\n  x\u00a0,1\r\nx,1\r\ny,2\r\nx,1\r\n`);
  });

  it('removes duplicate rows, keeping the first, and leaves blank rows alone', async () => {
    const { outcome, outputPath } = await run(await input('m.csv', messy), {
      removeDuplicates: true,
    });
    expect(done(outcome).detail).toBe('6 rows. Removed 1 duplicate.');
    expect(await text(outputPath)).toBe(`${BOM}a,b\r\n  x\u00a0,1\r\n,\r\nx,1\r\n,\r\ny,2\r\n`);
  });

  it('does all three in order: trimmed rows count as blank and as duplicates', async () => {
    const { outcome, outputPath } = await run(await input('m.csv', messy), {
      trimSpaces: true,
      dropBlankRows: true,
      removeDuplicates: true,
    });
    expect(done(outcome).detail).toBe(
      '3 rows. Trimmed spaces in 1 cell. Removed 2 blank rows and 2 duplicates.',
    );
    expect(await text(outputPath)).toBe(`${BOM}a,b\r\nx,1\r\ny,2\r\n`);
  });

  it('says when a cleanup found nothing to do', async () => {
    const { outcome } = await run(await input('clean.csv', 'a\r\nb\r\n'), {
      dropBlankRows: true,
      removeDuplicates: true,
    });
    expect(done(outcome).detail).toBe('2 rows. No blank rows or duplicates found.');
  });

  it('cleans every sheet of a workbook, and counts across them', async () => {
    const path = await input(
      'two.xlsx',
      book([
        { name: 'A', rows: [['k'], [], ['k'], [' k ']] },
        { name: 'B', rows: [[1, 'z'], [1, 'z'], [], [1, 'z']] },
      ]),
    );
    const { outcome, outDir } = await run(path, {
      trimSpaces: true,
      dropBlankRows: true,
      removeDuplicates: true,
    });
    expect(done(outcome).detail).toBe(
      '2 sheets. Trimmed spaces in 1 cell. Removed 2 blank rows and 4 duplicates.',
    );
    expect(await text(join(outDir, 'two', 'A.csv'))).toBe(`${BOM}k\r\n`);
    expect(await text(join(outDir, 'two', 'B.csv'))).toBe(`${BOM}1,z\r\n`);
  });

  it('tells text "1" from the number 1 when looking for duplicates', async () => {
    const path = await input('kinds.xlsx', book([{ name: 'S', rows: [[1], ['1'], [1]] }]));
    const { outcome } = await run(path, { removeDuplicates: true });
    expect(done(outcome).detail).toBe('1 sheet. Removed 1 duplicate.');
  });
});

// ── Nothing to do, nothing there ──────────────────────────────────────────

describe('formulas in a CSV', () => {
  it('takes for a formula what a spreadsheet program would run, and nothing else', () => {
    for (const formula of [
      '=1+1',
      '=HYPERLINK("http://example.invalid","click")',
      '+44 20 7946 0000',
      "-2+3+cmd|' /C calc'!A0",
      '@SUM(1,2)',
      '\t=1+1',
      '\r=1+1',
      '＝1+1',
      '- item',
    ]) {
      expect(looksLikeFormula(formula), formula).toBe(true);
    }
    for (const plain of ['', 'a=1', "'=1+1", ' =1+1', '-5', '+1.5', '-2e3', '-.5', '-', '---']) {
      expect(looksLikeFormula(plain), plain).toBe(false);
    }
  });

  it('puts an apostrophe before text that would run, and leaves numbers alone', async () => {
    const path = await input(
      'links.xlsx',
      book([
        {
          name: 'S',
          rows: [
            ['Name', 'Link', 'Phone', 'Change'],
            ['Ana', '=HYPERLINK("http://example.invalid","x")', '+44 20 7946 0000', -5],
            ['Bo', '@SUM(1,2)', '-', '-5'],
          ],
        },
      ]),
    );
    const { outcome, outputPath } = await run(path);
    expect(done(outcome).detail).toBe(
      '1 sheet. Put an apostrophe before 3 cells that began like a formula, so a spreadsheet program shows them instead of running them.',
    );
    expect(await text(outputPath)).toBe(
      BOM +
        'Name,Link,Phone,Change\r\n' +
        `Ana,"'=HYPERLINK(""http://example.invalid"",""x"")",'+44 20 7946 0000,-5\r\n` +
        `Bo,"'@SUM(1,2)",-,-5\r\n`,
    );
  });

  it('writes a CSV kept as CSV again only for what needs guarding, and says so', async () => {
    const { outcome, outputPath } = await run(await input('in.csv', 'a,=1+1\r\nb,2\r\n'));
    expect(done(outcome).detail).toBe(
      '2 rows. Put an apostrophe before 1 cell that began like a formula, so a spreadsheet program shows it instead of running it.',
    );
    expect(await text(outputPath)).toBe(`${BOM}a,'=1+1\r\nb,2\r\n`);
  });

  it('writes text as it is when guarding is off', async () => {
    const { outcome, outputPath } = await run(await input('raw.csv', 'a,=1+1\r\n'), {
      guardFormulas: false,
      trimSpaces: true,
    });
    expect(done(outcome).detail).toBe('1 row. No spaces to trim.');
    expect(await text(outputPath)).toBe(`${BOM}a,=1+1\r\n`);
  });

  it('never needs to guard a workbook: its text cells stay text', async () => {
    const { outputPath } = await run(await input('w.csv', 'a,=1+1\r\n'), { format: 'xlsx' });
    const sheet = XLSX.read(await readFile(outputPath)).Sheets['w']!;
    expect(sheet['B1']).toMatchObject({ t: 's', v: '=1+1' });
    expect(sheet['B1']?.f).toBeUndefined();
  });
});

describe('nothing to do', () => {
  it('leaves a file alone that is in the format asked for, with no cleanup ticked', async () => {
    const csv = await run(await input('a.csv', 'x\r\n'), { guardFormulas: false });
    expect(csv.outcome).toEqual({
      status: 'skipped',
      code: 'nothing-to-do',
      detail: 'Already a CSV file, and no cleanup is ticked.',
    });
    expect(existsSync(csv.outDir)).toBe(false);

    // With formulas guarded, a CSV is read to know: this one has nothing to guard.
    const guarded = await run(await input('b.csv', 'x,-5,-\r\n'));
    expect(guarded.outcome).toEqual({
      status: 'skipped',
      code: 'nothing-to-do',
      detail: NOTHING_TO_GUARD,
    });
    expect(existsSync(guarded.outDir)).toBe(false);

    const xlsx = await run(await input('a.xlsx', book([{ name: 'S', rows: [['x']] }])), {
      format: 'xlsx',
    });
    expect(xlsx.outcome).toEqual({
      status: 'skipped',
      code: 'nothing-to-do',
      detail: 'Already an Excel workbook, and no cleanup is ticked.',
    });
    expect(existsSync(xlsx.outDir)).toBe(false);
  });

  it('counts an .xlsm or .xls saved as .xlsx as a change', () => {
    expect(nothingToDo('.xlsm', { ...DEFAULTS, format: 'xlsx' })).toBeNull();
    expect(nothingToDo('.xls', { ...DEFAULTS, format: 'xlsx' })).toBeNull();
    expect(nothingToDo('.CSV', { ...DEFAULTS, guardFormulas: false })).not.toBeNull();
    // Only reading a CSV tells whether anything in it needs guarding.
    expect(nothingToDo('.CSV', DEFAULTS)).toBeNull();
    expect(nothingToDo('.csv', { ...DEFAULTS, trimSpaces: true })).toBeNull();
  });

  it('says so when there is nothing in the file', async () => {
    const empty = await run(await input('empty.csv', ''), { format: 'xlsx' });
    expect(empty.outcome).toEqual({ status: 'skipped', code: 'empty', detail: 'Holds nothing.' });

    const spaces = await run(await input('spaces.csv', ' , \u00a0\r\n'), { trimSpaces: true });
    expect(spaces.outcome).toEqual({
      status: 'skipped',
      code: 'empty',
      detail: 'Holds nothing but spaces.',
    });

    const blank = await run(await input('blank.xlsx', book([{ name: 'S', rows: [] }])));
    expect(blank.outcome).toEqual({
      status: 'skipped',
      code: 'empty',
      detail: 'No sheet holds anything.',
    });
    for (const result of [empty, spaces, blank]) expect(existsSync(result.outDir)).toBe(false);
  });
});

// ── Limits ────────────────────────────────────────────────────────────────

describe('limits', () => {
  const tooLarge = (outcome: Outcome, detail: RegExp): void => {
    expect(outcome.status).toBe('skipped');
    expect(outcome).toMatchObject({ code: 'too-large' });
    expect((outcome as { detail: string }).detail).toMatch(detail);
  };

  it('refuses a file larger than the tool reads', async () => {
    const path = await bigFile(
      'huge.csv',
      Buffer.from('a,b\r\n'),
      SPREADSHEET_LIMITS.inputBytes + 1,
    );
    const { outcome, outDir } = await run(path, { format: 'xlsx' });
    tooLarge(outcome, /^Larger than 100 MB, more than this tool reads\.$/);
    expect(existsSync(outDir)).toBe(false);
  });

  it('refuses an .xls larger than 50 MB', async () => {
    const head = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const path = await bigFile('huge.xls', head, SPREADSHEET_LIMITS.xlsBytes + 1);
    tooLarge((await run(path)).outcome, /^Larger than 50 MB/);
  });

  it('refuses a file with more cells than the tool reads', async () => {
    const path = await input('wide.csv', ','.repeat(SPREADSHEET_LIMITS.cells));
    tooLarge((await run(path, { format: 'xlsx' })).outcome, /^Holds more than 5,000,000 cells/);
  });

  it('counts the cells of a workbook before the library reads them', async () => {
    const values = '<c><v>1</v></c>'.repeat(10) + '<c t="inlineStr"><is><t>x</t></is></c>';
    expect(countValues(new TextEncoder().encode(`<row>${values}</row><x:v>2</x:v><view/>`))).toBe(
      12,
    );
    const xml = sheetXml(`<row r="1">${'<v/>'.repeat(SPREADSHEET_LIMITS.cells + 1)}</row>`);
    const path = await input('dense.xlsx', rawZip(workbookParts(xml)));
    tooLarge((await run(path)).outcome, /^Holds more than 5,000,000 cells/);
  });

  it('refuses a workbook that unpacks to more than it may, before unpacking it', async () => {
    const xml = sheetXml('<row r="1"><c r="A1"><v>1</v></c></row>');
    const path = await input('big.xlsx', rawZip(workbookParts(xml, true, 400 * MB)));
    tooLarge((await run(path)).outcome, /^Unpacks to more than 300 MB/);
  });

  it('refuses a workbook with more parts than any real one has', async () => {
    const parts = workbookParts(sheetXml(''), false);
    for (let i = 0; i < SPREADSHEET_LIMITS.parts; i += 1) {
      parts.push({ name: `xl/media/p${i}.png`, data: new Uint8Array(1) });
    }
    tooLarge(
      (await run(await input('parts.xlsx', rawZip(parts)))).outcome,
      /^Has more than 10,000 parts/,
    );
  });

  it('refuses a "zip bomb": a part that unpacks to more than it says', async () => {
    const xml = sheetXml(`<row r="1"><c r="A1"><v>1</v></c></row>${' '.repeat(2 * MB)}`);
    const path = await input('bomb.xlsx', rawZip(workbookParts(xml, true, 1000)));
    const { outcome, outDir } = await run(path);
    expect(outcome).toMatchObject({ status: 'failed', code: 'unsafe' });
    expect((outcome as { detail: string }).detail).toMatch(/zip bomb/);
    expect(existsSync(outDir)).toBe(false);
  });

  it('reads a workbook whose parts are honest, through the same unpacking', async () => {
    const xml = sheetXml(
      '<row r="1"><c r="A1"><v>7</v></c><c r="B1" t="inlineStr"><is><t>ok</t></is></c></row>',
    );
    const { outcome, outputPath } = await run(await input('hand.xlsx', rawZip(workbookParts(xml))));
    done(outcome);
    expect(await text(outputPath)).toBe(`${BOM}7,ok\r\n`);
  });

  it('refuses an .xls whose sectors loop back on themselves', async () => {
    const bytes = Buffer.from(book([{ name: 'S', rows: [['a']] }], 'xls'));
    expect(checkCompoundFile(bytes)).toBe('ok');
    // Point the directory's first sector at itself in the sector table.
    const directory = bytes.readInt32LE(48);
    const table = bytes.readInt32LE(76);
    bytes.writeInt32LE(directory, (table + 1) * 512 + directory * 4);
    expect(checkCompoundFile(bytes)).toBe('loop');
    const { outcome } = await run(await input('loop.xls', bytes));
    expect(outcome).toMatchObject({ status: 'failed', code: 'unsafe' });
  });

  it('refuses a sheet larger than Excel holds when saving as .xlsx, and suggests CSV', async () => {
    const rows = await input('rows.csv', '1\r\n'.repeat(SPREADSHEET_LIMITS.rows + 1));
    tooLarge(
      (await run(rows, { format: 'xlsx' })).outcome,
      /^“rows” has more than 1,048,576 rows, more than an Excel sheet holds\. Save as CSV instead\.$/,
    );
    const columns = await input('cols.csv', 'x,'.repeat(SPREADSHEET_LIMITS.columns) + 'x');
    tooLarge((await run(columns, { format: 'xlsx' })).outcome, /more than 16,384 columns/);
    const long = await input('long.csv', 'x'.repeat(SPREADSHEET_LIMITS.cellChars + 1));
    tooLarge((await run(long, { format: 'xlsx' })).outcome, /more than 32,767 characters/);
  });

  it('refuses to write a sheet whose few cells span a huge area', async () => {
    const path = await input('sparse.csv', `${','.repeat(19_999)}x\r\n${'y\r\n'.repeat(2_600)}`);
    tooLarge((await run(path, { trimSpaces: true })).outcome, /spans more than 50,000,000 cells/);
  });
});

// ── Passwords ─────────────────────────────────────────────────────────────

describe('files with a password', () => {
  it('leaves an .xlsx with a password alone and says to unlock it', async () => {
    const { outcome, outDir } = await run(join(FIXTURES, 'open.xlsx'));
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    });
    expect(existsSync(outDir)).toBe(false);
  });

  // Excel encrypts an .xls with protected sheets too, with a password it
  // knows; LibreOffice's sheet.xls is one. Neither can be read here.
  it.each(['open.xls', 'sheet.xls'])('leaves the encrypted %s alone', async (name) => {
    const { outcome, outDir } = await run(join(FIXTURES, name));
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'password-protected',
      detail:
        'Encrypted. Unlock it first, or, if Excel opens it without a password, save it there as .xlsx.',
    });
    expect(existsSync(outDir)).toBe(false);
  });

  it('calls a damaged workbook damaged', async () => {
    const { outcome } = await run(await input('junk.xlsx', 'not a workbook at all'));
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really an Excel workbook.',
    });
  });
});

// ── Cancel ────────────────────────────────────────────────────────────────

describe('cancel', () => {
  /** A context that cancels the task once writing has started. */
  function cancellingContext(): TestContext {
    const controller = new AbortController();
    const ctx = testContext({ signal: controller.signal });
    const record = ctx.progress;
    ctx.progress = (jobId, value) => {
      record(jobId, value);
      if (value > 0.5 && value < 1) controller.abort();
    };
    return ctx;
  }

  const row = (i: number): Value[] => [`row ${i} ${'x'.repeat(40)}`, i, i * 2];

  it('leaves nothing behind when one CSV is being written', async () => {
    const path = await input(
      'big.csv',
      Array.from({ length: 60_000 }, (_, i) => row(i).join(',')).join('\r\n'),
    );
    const { outcome, outDir } = await run(path, { trimSpaces: true }, cancellingContext());
    expect(outcome).toEqual(CANCELLED);
    expect(existsSync(outDir) ? await readdir(outDir) : []).toEqual([]);
  });

  it('leaves nothing behind when a folder of CSV files is being written', async () => {
    const rows = Array.from({ length: 30_000 }, (_, i) => row(i));
    const path = await input(
      'two big.xlsx',
      book([
        { name: 'One', rows },
        { name: 'Two', rows },
      ]),
    );
    const { outcome, outDir } = await run(path, {}, cancellingContext());
    expect(outcome).toEqual(CANCELLED);
    expect(existsSync(outDir) ? await readdir(outDir) : []).toEqual([]);
  });
});

// ── Names and dates ───────────────────────────────────────────────────────

describe('names and dates', () => {
  it('makes sheet names Excel accepts', () => {
    expect(sheetNames(['a/b', 'History', "'quoted'", '', 'x'.repeat(40), 'X'.repeat(40)])).toEqual([
      'a_b',
      'History_',
      'quoted',
      'Sheet4',
      'x'.repeat(31),
      `${'X'.repeat(27)} (2)`,
    ]);
  });

  it('makes file names Windows accepts', () => {
    expect(csvFileNames(['a:b', 'Data', 'data', 'nul', 'end. ', '???'])).toEqual([
      'a_b.csv',
      'Data.csv',
      'data (2).csv',
      '_nul.csv',
      'end.csv',
      '___.csv',
    ]);
  });

  it('writes dates as ISO 8601, with Excel’s own calendar', () => {
    const date = (serial: number, duration = false): string =>
      dateText({ kind: 'date', serial, duration });
    expect(date(1)).toBe('1900-01-01');
    expect(date(59)).toBe('1900-02-28');
    expect(date(60)).toBe('1900-02-29');
    expect(date(61)).toBe('1900-03-01');
    expect(date(45000.999999999)).toBe('2023-03-16');
    expect(date(45000.0001)).toBe('2023-03-15 00:00:09');
    expect(date(0.5)).toBe('12:00:00');
    expect(date(2.25, true)).toBe('54:00:00');
    expect(date(2958465)).toBe('9999-12-31');
    expect(date(2958466)).toBe('2958466');
    expect(date(-1)).toBe('-1');
  });
});
