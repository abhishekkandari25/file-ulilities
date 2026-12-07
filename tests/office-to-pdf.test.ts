import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import officeCrypto from 'officecrypto-tool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SingleTask } from '@shared/engine-protocol';
import { getTool } from '@shared/tools';
import { OFFICE_INPUT_EXTS, officeTimeoutMs } from '@shared/tools/office-to-pdf';
import type { JobContext } from '../src/engine/context';
import { convertOfficeFile } from '../src/engine/processors/office-to-pdf';
import { DAMAGED, inspectOfficeFile, LOCKED } from '../src/engine/processors/office-to-pdf/inspect';
import {
  classifyField,
  classifyTarget,
  rtfPlainText,
  UnsafeXml,
  WordFieldReader,
  XmlTokenizer,
  type XmlToken,
} from '../src/engine/processors/office-to-pdf/links';
import {
  BLACK_HOLE,
  convertArgs,
  JAVA_SETTINGS_XML,
  PROFILE_SETTINGS,
  settingXml,
  withProfileSettings,
} from '../src/engine/processors/office-to-pdf/profile';
import { ADDONS, isOlderVersion } from '../src/main/addons/definitions';
import {
  libreOfficeDirs,
  resolveLibreOffice,
  type LibreOfficeFs,
} from '../src/main/addons/libreoffice';
import { programName, toolName } from '../src/main/monitor/parts';
import {
  linkedTextDocument,
  macroDocument,
  ODP,
  ODT,
  odf,
  textDocument,
  wordDocument,
  wordField,
  zip,
} from './helpers/office';

// Made by LibreOffice with scripts/make-office-fixtures.mjs; every other test
// document is built in tests/helpers/office.ts.
const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'office');

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-office-test-unit-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

let counter = 0;
async function save(ext: string, bytes: Uint8Array | string): Promise<string> {
  counter += 1;
  const path = join(dir, `file-${counter}${ext}`);
  await writeFile(path, bytes);
  return path;
}

const signal = new AbortController().signal;
async function inspect(ext: string, bytes: Uint8Array | string) {
  const path = await save(ext, bytes);
  return inspectOfficeFile(path, Buffer.byteLength(bytes), signal);
}

// ── The add-on ───────────────────────────────────────────────────────────

describe('the LibreOffice add-on', () => {
  const { versionPattern } = ADDONS.libreoffice.programs[0]!;
  const version = (output: string) => versionPattern.exec(output)?.[1] ?? null;

  it('reads the version soffice.bin prints on every system', () => {
    // Windows and macOS, from libreoffice.org.
    expect(version('LibreOffice 7.6.2.1 56f7684011345957bbf33a7ee678afaf4d2ba333\n')).toBe(
      '7.6.2.1',
    );
    expect(version('LibreOffice 26.8.3.2 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567\r\n')).toBe(
      '26.8.3.2',
    );
    // A Linux distribution's own build.
    expect(version('LibreOffice 7.3.7.2 30(Build:2)\n')).toBe('7.3.7.2');
    // A development build.
    expect(version('LibreOfficeDev 27.2.0.0.alpha0 abcdef\n')).toBe('27.2.0.0');
    // Others are not taken for it.
    expect(version('Collabora Office 24.04.13.2 abc\n')).toBeNull();
    expect(version('')).toBeNull();
    expect(version('soffice: command not found\n')).toBeNull();
  });

  it('accepts no version older than the one with the published fixes', () => {
    const floor = ADDONS.libreoffice.minVersion!;
    expect(floor).toBe('26.8.3');
    expect(isOlderVersion('7.6.2.1', floor)).toBe(true);
    expect(isOlderVersion('26.2.9.1', floor)).toBe(true);
    expect(isOlderVersion('26.8.2.2', floor)).toBe(true);
    expect(isOlderVersion('26.8.3.2', floor)).toBe(false);
    expect(isOlderVersion('27.2.0.1', floor)).toBe(false);
  });

  it('is only ever the user’s own copy, and says why', () => {
    expect(ADDONS.libreoffice.ownOnly).toMatch(/350 MB/);
    for (const hint of Object.values(ADDONS.libreoffice.ownHint)) {
      expect(hint).toMatch(/libreoffice\.org/);
    }
  });

  it('is looked for where its installers put it', () => {
    const none: LibreOfficeFs = {
      exists: () => false,
      isDirectory: () => false,
      realpath: (path) => path,
      list: () => [],
    };
    expect(
      libreOfficeDirs(
        'win32',
        {
          ProgramFiles: 'C:\\Program Files',
          ProgramW6432: 'C:\\Program Files',
          'ProgramFiles(x86)': 'C:\\Program Files (x86)',
        },
        'C:\\Users\\me',
        none,
      ),
    ).toEqual([
      'C:\\Program Files\\LibreOffice\\program',
      'C:\\Program Files (x86)\\LibreOffice\\program',
    ]);
    expect(libreOfficeDirs('darwin', {}, '/Users/me', none)).toEqual([
      '/Applications/LibreOffice.app/Contents/MacOS',
      '/Users/me/Applications/LibreOffice.app/Contents/MacOS',
    ]);
    expect(
      libreOfficeDirs('linux', {}, '/home/me', {
        ...none,
        list: () => ['libreoffice7.6', 'libreoffice26.8', 'libreoffice26.10', 'other'],
      }),
    ).toEqual([
      '/usr/lib/libreoffice/program',
      '/usr/lib64/libreoffice/program',
      '/usr/local/lib/libreoffice/program',
      '/opt/libreoffice26.10/program',
      '/opt/libreoffice26.8/program',
      '/opt/libreoffice7.6/program',
    ]);
  });

  /** A file system holding these files (links: path → where it leads). */
  const filesystem = (files: string[], links: Record<string, string> = {}): LibreOfficeFs => ({
    exists: (path) => files.includes(path) || files.some((file) => file.startsWith(`${path}/`)),
    isDirectory: (path) =>
      !files.includes(path) && files.some((file) => file.startsWith(`${path}/`)),
    realpath: (path) => links[path] ?? path,
    list: () => [],
  });

  it('runs the program itself, not the launcher people choose', () => {
    const windows = filesystem(['C:\\LO\\program\\soffice.exe', 'C:\\LO\\program\\soffice.bin']);
    expect(resolveLibreOffice('C:\\LO\\program\\soffice.exe', 'win32', windows)).toEqual({
      path: 'C:\\LO\\program\\soffice.bin',
    });
    expect(resolveLibreOffice('C:\\Tools\\soffice.exe', 'win32', windows)).toMatchObject({
      refused: expect.stringMatching(/soffice\.bin was not found/),
    });

    const mac = filesystem(['/Applications/LibreOffice.app/Contents/MacOS/soffice']);
    expect(resolveLibreOffice('/Applications/LibreOffice.app', 'darwin', mac)).toEqual({
      path: '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    });
    expect(
      resolveLibreOffice('/Applications/LibreOffice.app/Contents/MacOS/soffice', 'darwin', mac),
    ).toEqual({ path: '/Applications/LibreOffice.app/Contents/MacOS/soffice' });
    expect(resolveLibreOffice('/Applications/Pages.app', 'darwin', mac)).toHaveProperty('refused');

    const linux = filesystem(['/usr/lib/libreoffice/program/soffice.bin'], {
      '/usr/bin/soffice': '/usr/lib/libreoffice/program/soffice',
      '/snap/bin/libreoffice': '/usr/bin/snap',
      '/var/lib/flatpak/exports/bin/org.libreoffice.LibreOffice':
        '/var/lib/flatpak/app/org.libreoffice.LibreOffice/current/x/export/bin/org.libreoffice.LibreOffice',
    });
    expect(resolveLibreOffice('/usr/bin/soffice', 'linux', linux)).toEqual({
      path: '/usr/lib/libreoffice/program/soffice.bin',
    });
    expect(resolveLibreOffice('/snap/bin/libreoffice', 'linux', linux)).toMatchObject({
      refused: expect.stringMatching(/^That is the Snap package/),
    });
    expect(
      resolveLibreOffice(
        '/var/lib/flatpak/exports/bin/org.libreoffice.LibreOffice',
        'linux',
        linux,
      ),
    ).toMatchObject({ refused: expect.stringMatching(/^That is the Flatpak package/) });
    expect(resolveLibreOffice('/usr/bin/bash', 'linux', linux)).toHaveProperty('refused');
  });

  it('is named plainly in the resource monitor', () => {
    expect(toolName('office-to-pdf')).toBe('Office to PDF');
    expect(programName('C:\\Program Files\\LibreOffice\\program\\soffice.bin')).toBe('LibreOffice');
    expect(programName('/Applications/LibreOffice.app/Contents/MacOS/soffice')).toBe('LibreOffice');
  });
});

// ── The tool ─────────────────────────────────────────────────────────────

describe('the Office → PDF tool', () => {
  it('takes Word, PowerPoint, RTF and OpenDocument files, and needs LibreOffice', () => {
    const tool = getTool('office-to-pdf');
    expect(tool.accepts).toEqual(OFFICE_INPUT_EXTS);
    for (const ext of ['.doc', '.docx', '.docm', '.dot', '.dotx', '.rtf', '.odt']) {
      expect(tool.accepts).toContain(ext);
    }
    for (const ext of ['.ppt', '.pptx', '.pptm', '.pps', '.ppsx', '.odp']) {
      expect(tool.accepts).toContain(ext);
    }
    expect(tool.usesAddons).toEqual(['libreoffice']);
    expect(tool.outputExt('.pptx', {})).toBe('.pdf');
  });

  it('gives a file more time the larger it is, within a limit', () => {
    const MB = 1024 * 1024;
    expect(officeTimeoutMs(1)).toBe(3 * 60_000);
    expect(officeTimeoutMs(10 * MB)).toBe(3 * 60_000);
    expect(officeTimeoutMs(10 * MB + 1)).toBe(4 * 60_000);
    expect(officeTimeoutMs(100 * MB)).toBe(12 * 60_000);
    expect(officeTimeoutMs(500 * MB)).toBe(15 * 60_000);
  });
});

// ── The private profile ──────────────────────────────────────────────────

describe('the private profile', () => {
  const settingValue = (xcu: string, name: string) =>
    [
      ...xcu.matchAll(
        new RegExp(`<prop oor:name="${name}"[^>]*>(<value[^>]*/>|<value[^>]*>[^<]*</value>)`, 'g'),
      ),
    ].map((match) => match[1]);

  it('turns macros off, links off, and the web into a dead end', () => {
    const xcu = withProfileSettings(null);
    expect(xcu).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<oor:items /);
    expect(xcu.trim().endsWith('</oor:items>')).toBe(true);
    expect(settingValue(xcu, 'MacroSecurityLevel')).toEqual(['<value>3</value>']);
    expect(settingValue(xcu, 'DisableMacrosExecution')).toEqual(['<value>true</value>']);
    expect(settingValue(xcu, 'SecureURL')).toEqual(['<value/>']);
    expect(settingValue(xcu, 'Link')).toEqual(['<value>0</value>', '<value>1</value>']);
    expect(settingValue(xcu, 'ooInetProxyType')).toEqual(['<value>1</value>']);
    expect(settingValue(xcu, 'ooInetNoProxy')).toEqual(['<value></value>']);
    for (const kind of ['HTTP', 'HTTPS', 'FTP']) {
      expect(settingValue(xcu, `ooInet${kind}ProxyName`)).toEqual([
        `<value>${BLACK_HOLE.host}</value>`,
      ]);
      expect(settingValue(xcu, `ooInet${kind}ProxyPort`)).toEqual([
        `<value>${BLACK_HOLE.port}</value>`,
      ]);
    }
    expect(settingValue(xcu, 'LoadPrinter')).toEqual(['<value>false</value>']);
    expect(settingValue(xcu, 'AutoCheckEnabled')).toEqual(['<value>false</value>']);
  });

  it('writes each setting as LibreOffice writes its own', () => {
    expect(settingXml({ path: "/a/b:Job['x']/c", name: 'N', value: true })).toBe(
      `<item oor:path="/a/b:Job['x']/c"><prop oor:name="N" oor:op="fuse" oor:type="xs:boolean"><value>true</value></prop></item>`,
    );
    expect(settingXml({ path: '/p', name: 'S', value: 'a<b&"c' })).toContain(
      '<value>a&lt;b&amp;&quot;c</value>',
    );
    expect(settingXml({ path: '/p', name: 'L', value: { list: ['one', 'two words'] } })).toContain(
      'oor:type="oor:string-list"><value oor:separator="|">one|two words</value>',
    );
  });

  it('puts its settings over whatever LibreOffice saved, once each', () => {
    const saved =
      '<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry">\n' +
      '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>0</value></prop></item>\n' +
      '<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="FirstRun" oor:op="fuse"><value>false</value></prop></item>\n' +
      '<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetProxyType" oor:op="fuse"><value>0</value></prop></item>\n' +
      '</oor:items>\n';
    const merged = withProfileSettings(saved);
    expect(settingValue(merged, 'MacroSecurityLevel')).toEqual(['<value>3</value>']);
    expect(settingValue(merged, 'ooInetProxyType')).toEqual(['<value>1</value>']);
    // What LibreOffice saved of its own is kept.
    expect(settingValue(merged, 'FirstRun')).toEqual(['<value>false</value>']);
    expect(merged.match(/<\/oor:items>/g)).toHaveLength(1);
    // And merging again changes nothing.
    expect(withProfileSettings(merged)).toBe(merged);
    // A file it cannot make sense of is replaced.
    expect(withProfileSettings('not xml')).toBe(withProfileSettings(null));
    expect(PROFILE_SETTINGS.length).toBe(settingValue(merged, '[^"]+').length - 1);
  });

  it('switches Java off', () => {
    expect(JAVA_SETTINGS_XML).toContain('<enabled xsi:nil="false">false</enabled>');
  });

  it('starts LibreOffice with each argument on its own, and nothing that waits', () => {
    const args = convertArgs({
      profile: join(dir, 'work', 'profile'),
      javaSettings: join(dir, 'work', 'javasettings.xml'),
      outDir: join(dir, 'work', 'out'),
      input: join(dir, 'work', 'in', 'document.docx'),
    });
    expect(args[0]).toMatch(/^-env:UserInstallation=file:\/\/\//);
    expect(args[0]).toContain('/work/profile');
    expect(args[1]).toMatch(/^-env:UNO_JAVA_JFW_USER_DATA=file:\/\/\/.*\/work\/javasettings\.xml$/);
    expect(args.slice(2, 7)).toEqual([
      '--headless',
      '--norestore',
      '--nolockcheck',
      '--nodefault',
      '--nologo',
    ]);
    expect(args.slice(7)).toEqual([
      '--convert-to',
      'pdf',
      '--outdir',
      join(dir, 'work', 'out'),
      join(dir, 'work', 'in', 'document.docx'),
    ]);
  });

  it('writes a folder with spaces and other characters as an address LibreOffice reads', () => {
    const [arg] = convertArgs({
      profile: join(dir, 'a folder #1 ü'),
      javaSettings: join(dir, 'j.xml'),
      outDir: dir,
      input: join(dir, 'x.docx'),
    });
    expect(arg).toContain('/a%20folder%20%231%20%C3%BC');
  });
});

// ── Links ────────────────────────────────────────────────────────────────

describe('where links lead', () => {
  it('tells this computer and the web from other computers', () => {
    const cases: [string, ReturnType<typeof classifyTarget>][] = [
      ['Pictures/1.png', 'local'],
      ['../picture.png', 'local'],
      ['media/image1.png', 'local'],
      ['C:\\Users\\me\\picture.png', 'local'],
      ['file:///C:/Users/me/picture.png', 'local'],
      ['file://localhost/C:/x.png', 'local'],
      ['file:/home/me/x.png', 'local'],
      ['#Slide 2', 'local'],
      ['mailto:someone@example.com', 'local'],
      ['vnd.sun.star.script:Standard.Module1.Main?language=Basic', 'local'],
      ['data:image/png;base64,AAAA', 'local'],
      ['http://example.com/x.png', 'web'],
      ['HTTPS://example.com/x.png', 'web'],
      ['ftp://example.com/x.png', 'web'],
      ['\\\\server\\share\\x.png', 'elsewhere'],
      ['//server/share/x.png', 'elsewhere'],
      ['  \\\\server\\share', 'elsewhere'],
      ['\\\\?\\UNC\\server\\share', 'elsewhere'],
      ['file://server/share/x.png', 'elsewhere'],
      ['file:////server/share/x.png', 'elsewhere'],
      ['file:///\\\\server\\share', 'elsewhere'],
      ['smb://server/share/x.png', 'elsewhere'],
      ['vnd.sun.star.webdav://server/x.png', 'elsewhere'],
      ['webdav://server/x.png', 'elsewhere'],
      ['davs://server/x.png', 'elsewhere'],
      ['vnd.libreoffice.cmis://server/x', 'elsewhere'],
      ['sdbc:mysql:jdbc:server:3306/db', 'elsewhere'],
      ['%5C%5Cserver%5Cshare%5Cx.png', 'elsewhere'],
      ['file:%2F%2Fserver%2Fshare', 'elsewhere'],
    ];
    for (const [target, kind] of cases) expect(classifyTarget(target), target).toBe(kind);
  });

  it('reads the fields that bring files in, with their backslashes as fields write them', () => {
    expect(classifyField(' INCLUDEPICTURE "\\\\\\\\server\\\\share\\\\x.png" \\d ')).toBe(
      'elsewhere',
    );
    expect(classifyField('INCLUDEPICTURE "\\\\server\\share\\x.png"')).toBe('elsewhere');
    expect(classifyField('includetext "//server/share/x.docx"')).toBe('elsewhere');
    expect(classifyField('LINK Excel.Sheet.12 "\\\\\\\\server\\\\x.xlsx" "Sheet1!R1C1"')).toBe(
      'elsewhere',
    );
    expect(classifyField('INCLUDEPICTURE "C:\\\\pictures\\\\x.png" \\d')).toBe('local');
    expect(classifyField('INCLUDEPICTURE "http://example.com/x.png"')).toBe('web');
    // Followed only by a click, or not files at all.
    expect(classifyField('HYPERLINK "\\\\\\\\server\\\\share"')).toBe('local');
    expect(classifyField('PAGE \\* MERGEFORMAT')).toBe('local');
  });

  it('turns RTF back into its text', () => {
    expect(rtfPlainText('{\\*\\fldinst {\\rtlch INCLUDEPICTURE} "\\\\\\\\srv\\\\x"}')).toBe(
      'INCLUDEPICTURE "\\\\srv\\x"',
    );
    expect(rtfPlainText("\\'5c\\'5cserver\\'5cshare")).toBe('\\\\server\\share');
    expect(rtfPlainText('\\u92?\\u92?server')).toBe('\\\\server');
    expect(rtfPlainText('a\\par b\\{c\\}')).toBe('ab{c}');
  });

  const tokens = (...chunks: string[]): XmlToken[] => {
    const out: XmlToken[] = [];
    const tokenizer = new XmlTokenizer((token) => out.push(token));
    for (const chunk of chunks) tokenizer.push(chunk);
    return out;
  };
  const tags = (...chunks: string[]) =>
    tokens(...chunks).flatMap((token) => ('tag' in token ? [token.tag] : []));

  it('reads tags however the XML arrives, and is not misled by quotes, comments or CDATA', () => {
    const whole =
      '<?xml version="1.0"?><!-- a "quote" > here --><r><x:img a="1>2" x:href=\'\\\\s\\x\'/>' +
      '<![CDATA[<fake href="\\\\no"/>]]><y:a z:href="&#92;&#92;s"/></r>';
    const expected = tags(whole);
    expect(expected.map((tag) => tag.local)).toEqual(['r', 'img', 'a', '']);
    expect(expected[1]!.attributes).toEqual([
      { local: 'a', value: '1>2' },
      { local: 'href', value: '\\\\s\\x' },
    ]);
    expect(expected[2]!.attributes).toEqual([{ local: 'href', value: '\\\\s' }]);
    // The same, one character at a time.
    expect(tags(...whole.split(''))).toEqual(expected);
  });

  it('refuses XML that defines entities, or names a file on another computer', () => {
    expect(() => tags('<!DOCTYPE r [<!ENTITY x "\\\\server\\share">]><r a="&x;"/>')).toThrow(
      UnsafeXml,
    );
    expect(() => tags('<!DOCTYPE r SYSTEM "\\\\server\\x.dtd"><r/>')).toThrow(UnsafeXml);
    expect(() =>
      tags(
        '<!DOCTYPE script:module PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "module.dtd"><r/>',
      ),
    ).not.toThrow();
  });

  it('puts a Word field back together from the pieces it is split into', () => {
    const reader = new WordFieldReader();
    const xml =
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:instrText> INCLUDE</w:instrText></w:r><w:r><w:instrText>PICTURE "\\\\\\\\ser</w:instrText></w:r>' +
      '<w:r><w:instrText>ver\\\\x.png" &amp;</w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>not this</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      '<w:fldSimple w:instr=" PAGE "/>';
    for (const token of tokens(xml)) reader.push(token);
    expect(reader.finish()).toEqual([' INCLUDEPICTURE "\\\\\\\\server\\\\x.png" &', ' PAGE ']);
  });
});

// ── Looking at a file before LibreOffice does ───────────────────────────

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

describe('looking at a file first', () => {
  it('takes Word, PowerPoint, OpenDocument and RTF files for what they are', async () => {
    expect(await inspect('.docx', await readFile(join(FIXTURES, 'three-pages.docx')))).toEqual({
      ok: true,
    });
    expect(await inspect('.pptx', await readFile(join(FIXTURES, 'three-slides.pptx')))).toEqual({
      ok: true,
    });
    expect(await inspect('.odt', await textDocument(2))).toEqual({ ok: true });
    expect(await inspect('.odp', await odf({ mime: ODP, body: '<office:presentation/>' }))).toEqual(
      { ok: true },
    );
    expect(await inspect('.rtf', '{\\rtf1\\ansi Hello.\\par}')).toEqual({ ok: true });
    // A name that does not match is no matter: what is inside decides.
    expect(await inspect('.doc', await textDocument(1))).toEqual({ ok: true });
  });

  it('turns away what is not a document or presentation, without LibreOffice', async () => {
    const reason = async (ext: string, bytes: Uint8Array | string) => {
      const result = await inspect(ext, bytes);
      return result.ok ? null : result.outcome;
    };
    expect(await reason('.docx', '')).toEqual({
      status: 'failed',
      code: 'unsupported',
      detail: 'This file is empty.',
    });
    expect(await reason('.docx', '%PDF-1.7\n')).toMatchObject({ detail: 'This is already a PDF.' });
    expect(await reason('.doc', '<html><body>Saved as a web page</body></html>')).toMatchObject({
      code: 'unsupported',
      detail: 'Not a Word, PowerPoint or OpenDocument file.',
    });
    expect(await reason('.pptx', await zip([['notes.txt', 'hello']]))).toMatchObject({
      detail: 'This is a ZIP archive, not a document.',
    });
    expect(
      await reason(
        '.odt',
        await odf({ mime: 'application/vnd.oasis.opendocument.spreadsheet', body: '' }),
      ),
    ).toMatchObject({ detail: 'This is a spreadsheet, not a document or presentation.' });
    const workbook = await zip([
      [
        '[Content_Types].xml',
        '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
      ],
    ]);
    expect(await reason('.docx', workbook)).toMatchObject({
      detail: 'This is a spreadsheet, not a document or presentation.',
    });
    expect(await reason('.docx', Buffer.from('PK\u0003\u0004 not really a zip'))).toEqual(DAMAGED);
  });

  it('refuses a file with a password, and decrypts one Office encrypted with its own', async () => {
    const plain = await readFile(join(FIXTURES, 'three-pages.docx'));
    const locked = officeCrypto.encrypt(plain, { password: 'secret' }) as Buffer;
    expect(await inspect('.docx', locked)).toEqual({ ok: false, outcome: LOCKED });
    const readOnly = officeCrypto.encrypt(plain, { password: 'VelvetSweatshop' }) as Buffer;
    const opened = await inspect('.docx', readOnly);
    expect(opened.ok).toBe(true);
    expect(Buffer.from((opened as { content: Uint8Array }).content)).toEqual(plain);
    // An OpenDocument file: its manifest says how each part is encrypted.
    const odfLocked = await odf({
      mime: ODT,
      body: '<office:text/>',
      manifestEntryExtra:
        '<manifest:encryption-data manifest:checksum-type="SHA1/1K" manifest:checksum="x"><manifest:algorithm manifest:algorithm-name="Blowfish CFB" manifest:initialisation-vector="x"/></manifest:encryption-data>',
    });
    expect(await inspect('.odt', odfLocked)).toEqual({ ok: false, outcome: LOCKED });
    // And the newer kind that encrypts the whole package as one part.
    const wholePackage = await zip([
      ['mimetype', ODT],
      ['encrypted-package', 'x'],
      [
        'META-INF/manifest.xml',
        '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>',
      ],
    ]);
    expect(await inspect('.odt', wholePackage)).toEqual({ ok: false, outcome: LOCKED });
  });

  const elsewhere = { ok: false, outcome: expect.objectContaining({ code: 'unsafe' }) };

  it('refuses a document that links to another computer, however the link is written', async () => {
    const picture = (target: string) =>
      wordDocument({
        body: '<w:p/>',
        relationships: `<Relationship Id="rId5" Type="${REL}/image" Target="${target}" TargetMode="External"/>`,
      });
    expect(await inspect('.docx', await picture('\\\\server\\share\\x.png'))).toEqual(elsewhere);
    expect(await inspect('.docx', await picture('file://server/share/x.png'))).toEqual(elsewhere);
    expect(await inspect('.docx', await picture('%5C%5Cserver%5Cx.png'))).toEqual(elsewhere);
    // A field, split across runs.
    expect(
      await inspect(
        '.docx',
        await wordDocument({
          body: wordField('INCLUDEPICTURE "\\\\\\\\server\\\\share\\\\x.png" \\d'),
        }),
      ),
    ).toEqual(elsewhere);
    // OpenDocument: whatever prefix the document gives the links' namespace.
    const image = (target: string, prefix = 'xlink') =>
      odf({
        mime: ODT,
        body: `<office:text><text:p><draw:frame><draw:image xmlns:${prefix}="http://www.w3.org/1999/xlink" ${prefix}:href="${target}"/></draw:frame></text:p></office:text>`,
      });
    expect(await inspect('.odt', await image('\\\\server\\share\\x.png'))).toEqual(elsewhere);
    expect(await inspect('.odt', await image('smb://server/x.png', 'q'))).toEqual(elsewhere);
    expect(await inspect('.odt', await image('&#92;&#92;server&#92;x.png'))).toEqual(elsewhere);
    // RTF, however far into the file.
    const rtf = `{\\rtf1\\ansi ${'x'.repeat(3 * 1024 * 1024)}{\\field{\\*\\fldinst INCLUDEPICTURE "\\\\\\\\\\\\\\\\server\\\\\\\\x.png"}{\\fldrslt pic}}}`;
    expect(await inspect('.rtf', rtf)).toEqual(elsewhere);
    // The message names where it leads.
    const refused = await inspect('.docx', await picture('\\\\server\\share\\x.png'));
    expect(refused).toMatchObject({
      outcome: {
        detail:
          'It links to a file on another computer (\\\\server\\share\\x.png), so it was not converted: opening it would reach out to that computer.',
      },
    });
  });

  it('lets through links LibreOffice never follows, and web addresses, which go nowhere', async () => {
    const related = (type: string, target: string) =>
      wordDocument({
        body: '<w:p/>',
        relationships: `<Relationship Id="rId5" Type="${REL}/${type}" Target="${target}" TargetMode="External"/>`,
      });
    expect(await inspect('.docx', await related('hyperlink', '\\\\server\\share'))).toEqual({
      ok: true,
    });
    expect(
      await inspect('.docx', await related('attachedTemplate', '\\\\server\\templates\\x.dotx')),
    ).toEqual({ ok: true });
    expect(await inspect('.docx', await related('image', 'http://example.com/x.png'))).toEqual({
      ok: true,
    });
    expect(await inspect('.docx', await related('image', 'file:///C:/x.png'))).toEqual({
      ok: true,
    });
    const hyperlink = await odf({
      mime: ODT,
      body: '<office:text><text:p><text:a xlink:href="\\\\server\\share">a link</text:a></text:p></office:text>',
    });
    expect(await inspect('.odt', hyperlink)).toEqual({ ok: true });
    expect(await inspect('.odt', await linkedTextDocument('http://example.com'))).toEqual({
      ok: true,
    });
    expect(await inspect('.odt', await macroDocument('C:\\marker.txt'))).toEqual({ ok: true });
  });

  it('reads parts written as UTF-16, and refuses ways of writing that hide what they say', async () => {
    const utf16 = (text: string) => new Uint8Array(Buffer.from(`\ufeff${text}`, 'utf16le'));
    const content = `<?xml version="1.0" encoding="UTF-16"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="d" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><draw:image xlink:href="\\\\server\\x.png"/></office:body></office:document-content>`;
    const bytes = await zip([
      ['mimetype', ODT],
      ['content.xml', utf16(content)],
    ]);
    expect(await inspect('.odt', bytes)).toEqual(elsewhere);
    const entity = await zip([
      ['mimetype', ODT],
      ['content.xml', '<!DOCTYPE x [<!ENTITY e "a">]><x/>'],
    ]);
    expect(await inspect('.odt', entity)).toEqual({
      ok: false,
      outcome: expect.objectContaining({ code: 'unsafe', detail: expect.stringMatching(/hide/) }),
    });
  });
});

// ── The processor, where LibreOffice is never started ───────────────────

describe('converting, where LibreOffice must not be started', () => {
  function spyContext(soffice: string | null) {
    const calls: string[][] = [];
    const ctx: JobContext = {
      signal,
      progress: () => undefined,
      secrets: [],
      binary: () => null,
      addon: (id) => (id === 'libreoffice' && soffice ? { soffice } : null),
      data: () => null,
      exec: async (_file, args) => {
        calls.push([...args]);
        throw new Error('LibreOffice must not be started here');
      },
    };
    return { ctx, calls };
  }
  const task = (inputPath: string): SingleTask => ({
    kind: 'single',
    taskId: 't',
    jobId: 'j',
    toolId: 'office-to-pdf',
    inputPath,
    outputPath: `${inputPath}.pdf`,
    options: {},
  });
  // Any program file will do: it is never run.
  const program = process.execPath;

  it('asks for the add-on when it is not installed', async () => {
    const { ctx } = spyContext(null);
    expect(await convertOfficeFile(task(await save('.docx', 'x')), ctx)).toEqual({
      status: 'failed',
      code: 'addon-missing',
      detail: 'Needs the LibreOffice add-on. Install it on the Add-Ons page, then try again.',
    });
  });

  it('says so when the LibreOffice that was chosen is gone', async () => {
    const { ctx } = spyContext(join(dir, 'uninstalled', 'soffice.bin'));
    expect(await convertOfficeFile(task(await save('.docx', 'x')), ctx)).toMatchObject({
      status: 'failed',
      code: 'addon-missing',
      detail: expect.stringMatching(/^LibreOffice could not be started/),
    });
  });

  it('skips a file with a password without starting LibreOffice', async () => {
    const plain = await readFile(join(FIXTURES, 'three-pages.docx'));
    const input = await save(
      '.docx',
      officeCrypto.encrypt(plain, { password: 'secret' }) as Buffer,
    );
    const { ctx, calls } = spyContext(program);
    expect(await convertOfficeFile(task(input), ctx)).toEqual({
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    });
    expect(calls).toEqual([]);
  });

  it('refuses a link to another computer without starting LibreOffice', async () => {
    const input = await save(
      '.docx',
      await wordDocument({ body: wordField('INCLUDETEXT "//server/share/x.docx"') }),
    );
    const { ctx, calls } = spyContext(program);
    expect(await convertOfficeFile(task(input), ctx)).toMatchObject({
      status: 'failed',
      code: 'unsafe',
    });
    expect(calls).toEqual([]);
  });
});
