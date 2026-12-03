import { readFile, writeFile } from 'node:fs/promises';
import {
  configure,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';

configure({ useWebWorkers: false });

export interface ZipFixtureEntry {
  name: string;
  /** Omit for a directory entry. */
  text?: string;
  /** Protect this entry. */
  password?: string;
  /** Use the old ZIP scheme instead of AES. */
  zipCrypto?: boolean;
  /** Store without compressing. */
  stored?: boolean;
  comment?: string;
  date?: Date;
}

/** Builds a ZIP archive in memory. Test passwords only. */
export async function zipBytes(entries: ZipFixtureEntry[], comment?: string): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  for (const entry of entries) {
    const common = { comment: entry.comment, lastModDate: entry.date };
    if (entry.text === undefined) {
      await writer.add(entry.name, undefined, { ...common, directory: true });
    } else {
      await writer.add(entry.name, new TextReader(entry.text), {
        ...common,
        password: entry.password,
        zipCrypto: entry.zipCrypto,
        level: entry.stored ? 0 : 6,
      });
    }
  }
  return writer.close(comment === undefined ? undefined : new TextEncoder().encode(comment));
}

export async function makeZip(
  path: string,
  entries: ZipFixtureEntry[],
  comment?: string,
): Promise<void> {
  await writeFile(path, await zipBytes(entries, comment));
}

export interface ZipListing {
  comment: string;
  entries: Array<{
    name: string;
    directory: boolean;
    encrypted: boolean;
    stored: boolean;
    comment: string;
    date: Date;
    /** Content read WITHOUT a password; undefined for directories. */
    text?: string;
  }>;
}

/** Reads an archive back without supplying any password: it throws if one is needed. */
export async function listZip(path: string): Promise<ZipListing> {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(await readFile(path))));
  const entries = [];
  for (const entry of await reader.getEntries()) {
    entries.push({
      name: entry.filename,
      directory: entry.directory,
      encrypted: entry.encrypted,
      stored: entry.compressionMethod === 0,
      comment: entry.comment,
      date: entry.lastModDate,
      text: entry.directory ? undefined : await entry.getData(new TextWriter()),
    });
  }
  const comment = new TextDecoder().decode(reader.comment);
  await reader.close();
  return { comment, entries };
}

/** A tiny but genuine Office Open XML package (a Word document). */
export function officePackage(text = 'Hello from a test document'): Promise<Uint8Array> {
  return zipBytes([
    {
      name: '[Content_Types].xml',
      text:
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      text:
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    },
    {
      name: 'word/document.xml',
      text:
        '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    },
  ]);
}
