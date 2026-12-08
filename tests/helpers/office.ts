import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  configure,
  TextReader,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipWriter,
} from '@zip.js/zip.js';
import { libreOfficeDirs, resolveLibreOffice } from '../../src/main/addons/libreoffice';

configure({ useWebWorkers: false });

// The real LibreOffice, for the tests of Office → PDF. It is the user's own
// program, never downloaded, so it is looked for where its installers put it
// (or at FU_TEST_SOFFICE); without it those tests are skipped.

/** The program a task would be given (soffice.bin, or the macOS program), or null. */
export const SOFFICE: string | null = (() => {
  const given = process.env.FU_TEST_SOFFICE;
  const launchers = given
    ? [given]
    : libreOfficeDirs(process.platform).map((dir) =>
        join(dir, process.platform === 'win32' ? 'soffice.exe' : 'soffice'),
      );
  for (const launcher of launchers) {
    if (!existsSync(launcher)) continue;
    const resolved = resolveLibreOffice(launcher, process.platform);
    if ('path' in resolved) return resolved.path;
  }
  return null;
})();

export const NO_SOFFICE =
  'LibreOffice is not installed where its installers put it (set FU_TEST_SOFFICE)';

// ── Documents built for the tests ───────────────────────────────────────

export const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A ZIP of these parts: text is written as UTF-8, bytes as they are. */
export async function zip(
  files: readonly (readonly [string, string | Uint8Array])[],
): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  for (const [name, content] of files) {
    const reader =
      typeof content === 'string' ? new TextReader(content) : new Uint8ArrayReader(content);
    // OpenDocument's `mimetype` entry comes first, stored, with no extra
    // field and no data descriptor; LibreOffice 26.8 refuses a package
    // whose `mimetype` has either.
    await writer.add(
      name,
      reader,
      name === 'mimetype' ? { level: 0, extendedTimestamp: false, dataDescriptor: false } : {},
    );
  }
  return writer.close();
}

const ODF_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" ' +
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" ' +
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" ' +
  'xmlns:xlink="http://www.w3.org/1999/xlink" ' +
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" ' +
  'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" ' +
  'xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0" ' +
  'xmlns:ooo="http://openoffice.org/2004/office" ' +
  'xmlns:dom="http://www.w3.org/2001/xml-events" ' +
  'office:version="1.3"';

export const ODT = 'application/vnd.oasis.opendocument.text';
export const ODP = 'application/vnd.oasis.opendocument.presentation';

export interface OdfParts {
  mime: string;
  body: string;
  automaticStyles?: string;
  scripts?: string;
  /** More parts, each listed in the manifest. */
  extra?: { name: string; text: string }[];
  /** Added to each manifest entry for the content, e.g. encryption data. */
  manifestEntryExtra?: string;
}

/** A small OpenDocument package. */
export function odf({
  mime,
  body,
  automaticStyles = '',
  scripts = '',
  extra = [],
  manifestEntryExtra = '',
}: OdfParts): Promise<Uint8Array> {
  const content =
    `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NS}>` +
    (scripts ? `<office:scripts>${scripts}</office:scripts>` : '') +
    `<office:automatic-styles>${automaticStyles}</office:automatic-styles>` +
    `<office:body>${body}</office:body></office:document-content>`;
  const parts = [{ name: 'content.xml', text: content }, ...extra];
  const manifest =
    '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">' +
    `<manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/>` +
    parts
      .map(
        (part) =>
          `<manifest:file-entry manifest:full-path="${part.name}" manifest:media-type="text/xml">${part.name === 'content.xml' ? manifestEntryExtra : ''}</manifest:file-entry>`,
      )
      .join('') +
    '</manifest:manifest>';
  return zip([
    ['mimetype', mime],
    ...parts.map((part) => [part.name, part.text] as const),
    ['META-INF/manifest.xml', manifest],
  ]);
}

/** A text document of `pages` pages, one paragraph each. */
export function textDocument(pages: number, filler = ''): Promise<Uint8Array> {
  const styles =
    '<style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style>';
  const paragraphs = Array.from(
    { length: pages },
    (_, index) =>
      `<text:p text:style-name="${index === 0 ? 'Standard' : 'Break'}">Page ${index + 1}${filler}</text:p>`,
  ).join('');
  return odf({
    mime: ODT,
    automaticStyles: styles,
    body: `<office:text>${paragraphs}</office:text>`,
  });
}

/** Events a macro is bound to: opening, and everything a PDF export could set off. */
export const MACRO_EVENTS = [
  'dom:load',
  'office:load-finished',
  'office:view-created',
  'office:layout-finished',
  'office:print',
  'office:save-to',
  'office:save-to-done',
  'office:save-as',
  'office:save-as-done',
];

/** A text document with a Basic macro bound to `events`; the macro writes `marker`. */
export function macroDocument(marker: string, events = MACRO_EVENTS): Promise<Uint8Array> {
  const basic = `Sub Main\nDim n As Integer\nn = FreeFile()\nOpen "${marker}" For Output As #n\nPrint #n, "macro ran"\nClose #n\nEnd Sub\n`;
  const doctype = (root: string, dtd: string) =>
    `<!DOCTYPE ${root} PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "${dtd}">`;
  const extra = [
    {
      name: 'Basic/script-lc.xml',
      text:
        `<?xml version="1.0" encoding="UTF-8"?>${doctype('library:libraries', 'libraries.dtd')}` +
        '<library:libraries xmlns:library="http://openoffice.org/2000/library" xmlns:xlink="http://www.w3.org/1999/xlink">' +
        '<library:library library:name="Standard" library:link="false"/></library:libraries>',
    },
    {
      name: 'Basic/Standard/script-lb.xml',
      text:
        `<?xml version="1.0" encoding="UTF-8"?>${doctype('library:library', 'library.dtd')}` +
        '<library:library xmlns:library="http://openoffice.org/2000/library" library:name="Standard" library:readonly="false" library:passwordprotected="false">' +
        '<library:element library:name="Module1"/></library:library>',
    },
    {
      name: 'Basic/Standard/Module1.xml',
      text:
        `<?xml version="1.0" encoding="UTF-8"?>${doctype('script:module', 'module.dtd')}` +
        `<script:module xmlns:script="http://openoffice.org/2000/script" script:name="Module1" script:language="StarBasic">${escapeXml(basic)}</script:module>`,
    },
  ];
  const listeners = events
    .map(
      (event) =>
        `<script:event-listener script:language="ooo:script" script:event-name="${event}" xlink:href="vnd.sun.star.script:Standard.Module1.Main?language=Basic&amp;location=document" xlink:type="simple"/>`,
    )
    .join('');
  return odf({
    mime: ODT,
    scripts: `<office:event-listeners>${listeners}</office:event-listeners>`,
    body: '<office:text><text:p>A document with a macro.</text:p></office:text>',
    extra,
  });
}

/**
 * A text document that points at `base` every way it can: a picture, a
 * paragraph's background, a floating frame, a linked section, an object, its
 * template, and a setting asking for links to be updated as it opens.
 */
export function linkedTextDocument(base: string): Promise<Uint8Array> {
  const styles = `<style:style style:name="Bg" style:family="paragraph"><style:paragraph-properties><style:background-image xlink:href="${base}/odt-background.png" xlink:type="simple" xlink:actuate="onLoad"/></style:paragraph-properties></style:style>`;
  const frame = (name: string, inner: string) =>
    `<text:p><draw:frame draw:name="${name}" text:anchor-type="as-char" svg:width="3cm" svg:height="3cm">${inner}</draw:frame></text:p>`;
  const body =
    '<office:text><text:p>Linked things follow.</text:p>' +
    frame(
      'img',
      `<draw:image xlink:href="${base}/odt-image.png" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`,
    ) +
    '<text:p text:style-name="Bg">A paragraph with a linked background.</text:p>' +
    frame(
      'ff',
      `<draw:floating-frame xlink:href="${base}/odt-frame.html" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`,
    ) +
    `<text:section text:name="Linked"><text:section-source xlink:href="${base}/odt-section.odt" xlink:type="simple" xlink:show="embed"/><text:p>old section text</text:p></text:section>` +
    frame(
      'obj',
      `<draw:object xlink:href="${base}/odt-object.ods" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`,
    ) +
    '</office:text>';
  const meta = `<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.3"><office:meta><meta:template xlink:type="simple" xlink:actuate="onRequest" xlink:title="T" xlink:href="${base}/odt-template.ott" meta:date="2020-01-01T00:00:00"/></office:meta></office:document-meta>`;
  const settings = `<?xml version="1.0" encoding="UTF-8"?><office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" office:version="1.3"><office:settings><config:config-item-set config:name="ooo:configuration-settings"><config:config-item config:name="LinkUpdateMode" config:type="short">2</config:config-item><config:config-item config:name="FieldAutoUpdate" config:type="boolean">true</config:config-item></config:config-item-set></office:settings></office:document-settings>`;
  return odf({
    mime: ODT,
    automaticStyles: styles,
    body,
    extra: [
      { name: 'meta.xml', text: meta },
      { name: 'settings.xml', text: settings },
    ],
  });
}

/** A three-slide presentation whose first slide shows a picture from `base`. */
export function linkedPresentation(base: string): Promise<Uint8Array> {
  const slide = (n: number, extra = '') =>
    `<draw:page draw:name="s${n}"><draw:frame svg:width="10cm" svg:height="2cm" svg:x="1cm" svg:y="1cm"><draw:text-box><text:p>Slide ${n}</text:p></draw:text-box></draw:frame>${extra}</draw:page>`;
  const image = `<draw:frame svg:width="5cm" svg:height="5cm" svg:x="1cm" svg:y="4cm"><draw:image xlink:href="${base}/odp-image.png" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame>`;
  return odf({
    mime: ODP,
    body: `<office:presentation>${slide(1, image)}${slide(2)}${slide(3)}</office:presentation>`,
  });
}

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WORD_MAIN =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

export interface WordParts {
  /** The inside of `<w:body>`. */
  body: string;
  /** Relationships of the document part. */
  relationships?: string;
}

/** A minimal Word document. */
export function wordDocument({ body, relationships = '' }: WordParts): Promise<Uint8Array> {
  const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${WORD_MAIN}"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`;
  const document = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}</w:body></w:document>`;
  return zip([
    ['[Content_Types].xml', types],
    ['_rels/.rels', rels],
    ['word/document.xml', document],
    ['word/_rels/document.xml.rels', docRels],
  ]);
}

/** A Word field: `instruction` (e.g. `INCLUDEPICTURE "…"`) and what it showed last. */
export const wordField = (instruction: string, shown = 'field'): string =>
  `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${escapeXml(instruction)} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${shown}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;

/** A Word document with a linked picture, a linked object and two fields, all at `base`. */
export function linkedWordDocument(base: string): Promise<Uint8Array> {
  const picture = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Pic"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="x.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:link="rId5"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  return wordDocument({
    body:
      '<w:p><w:r><w:t>Linked things.</w:t></w:r></w:p>' +
      picture +
      wordField(`INCLUDEPICTURE "${base}/docx-field.png" \\d`) +
      wordField(`INCLUDETEXT "${base}/docx-includetext.docx"`),
    relationships:
      `<Relationship Id="rId5" Type="${REL}/image" Target="${base}/docx-image.png" TargetMode="External"/>` +
      `<Relationship Id="rId7" Type="${REL}/oleObject" Target="${base}/docx-ole.xlsx" TargetMode="External"/>`,
  });
}

/** RTF with two fields that bring in files from `base`. */
export const linkedRtf = (base: string): string =>
  `{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 Linked.\\par{\\field{\\*\\fldinst INCLUDEPICTURE "${base}/rtf-image.png" \\\\d}{\\fldrslt pic}}\\par{\\field{\\*\\fldinst INCLUDETEXT "${base}/rtf-text.txt"}{\\fldrslt text}}\\par}`;
