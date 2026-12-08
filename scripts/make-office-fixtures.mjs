// Makes the Word and PowerPoint files the Office to PDF tests convert:
//
//   node scripts/make-office-fixtures.mjs [path to soffice.bin, or soffice on a Mac]
//
// It writes an OpenDocument text of three pages and a presentation of three
// slides (built here, by hand, from plain XML), and has LibreOffice save them
// as tests/fixtures/office/three-pages.docx and three-slides.pptx. LibreOffice
// runs on a throwaway profile, never the one of whoever runs the script.
//
// The files were made with LibreOffice 7.6.2.1 on Windows and are kept in the
// repository, so the tests do not depend on how a later LibreOffice writes
// Word or PowerPoint: they only need it to read them.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configure, TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';

configure({ useWebWorkers: false });

const DEFAULTS = {
  win32: 'C:\\Program Files\\LibreOffice\\program\\soffice.bin',
  darwin: '/Applications/LibreOffice.app/Contents/MacOS/soffice',
};
const program =
  process.argv[2] ?? DEFAULTS[process.platform] ?? '/usr/lib/libreoffice/program/soffice.bin';
if (!existsSync(program)) {
  console.error(`LibreOffice was not found at ${program}. Give its path as the first argument.`);
  process.exit(1);
}

const NS = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"',
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
  'office:version="1.3"',
].join(' ');

async function odf(mime, styles, body) {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  await writer.add('mimetype', new TextReader(mime), { level: 0, extendedTimestamp: false });
  await writer.add(
    'content.xml',
    new TextReader(
      `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${NS}>` +
        `<office:automatic-styles>${styles}</office:automatic-styles>` +
        `<office:body>${body}</office:body></office:document-content>`,
    ),
  );
  await writer.add(
    'META-INF/manifest.xml',
    new TextReader(
      '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">' +
        `<manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/>` +
        '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
        '</manifest:manifest>',
    ),
  );
  return writer.close();
}

const pages = [1, 2, 3]
  .map(
    (n) =>
      `<text:p text:style-name="${n === 1 ? 'Standard' : 'Break'}">Page ${n} of the report.</text:p>`,
  )
  .join('');
const slides = [1, 2, 3]
  .map(
    (n) =>
      `<draw:page draw:name="Slide ${n}"><draw:frame svg:x="2cm" svg:y="2cm" svg:width="20cm" svg:height="3cm">` +
      `<draw:text-box><text:p>Slide ${n} of the talk.</text:p></draw:text-box></draw:frame></draw:page>`,
  )
  .join('');

const work = await mkdtemp(join(tmpdir(), 'fu-office-fixtures-'));
const run = (args) =>
  new Promise((done, fail) => {
    const child = spawn(program, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.once('error', fail);
    child.once('close', done);
  });
try {
  const sources = [
    [
      'three-pages.odt',
      await odf(
        'application/vnd.oasis.opendocument.text',
        '<style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style>',
        `<office:text>${pages}</office:text>`,
      ),
      'docx',
    ],
    [
      'three-slides.odp',
      await odf(
        'application/vnd.oasis.opendocument.presentation',
        '',
        `<office:presentation>${slides}</office:presentation>`,
      ),
      'pptx',
    ],
  ];
  const profile = pathToFileURL(join(work, 'profile')).href;
  const fixtures = resolve('tests', 'fixtures', 'office');
  await mkdir(fixtures, { recursive: true });
  for (const [name, bytes, to] of sources) {
    const input = join(work, name);
    await writeFile(input, bytes);
    // A new profile makes the first run stop to restart itself (code 81).
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const code = await run([
        `-env:UserInstallation=${profile}`,
        '--headless',
        '--norestore',
        '--nolockcheck',
        '--convert-to',
        to,
        '--outdir',
        join(work, 'out'),
        input,
      ]);
      if (code !== 81) break;
    }
    const made = join(work, 'out', name.replace(/\.\w+$/, `.${to}`));
    await copyFile(made, join(fixtures, name.replace(/\.\w+$/, `.${to}`)));
    console.log('wrote', join(fixtures, name.replace(/\.\w+$/, `.${to}`)));
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
