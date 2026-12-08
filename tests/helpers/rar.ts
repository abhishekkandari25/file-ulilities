import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';

// RAR archives for the tests, built by hand.
//
// Nothing but WinRAR writes RAR, and WinRAR cannot be shipped with a test
// suite, so these are assembled from the published description of the format
// (RAR 5.0). Files are stored without compression, which every reader accepts.
// Protection is the real thing: AES-256, with the key made from the password
// the way WinRAR makes it.

export interface RarFixtureEntry {
  /** With forward slashes. */
  name: string;
  /** Omit for a folder, or for a link. */
  text?: string;
  /** Makes the entry a symbolic link to this path. */
  linkTo?: string;
  date?: Date;
}

export interface RarFixtureOptions {
  /** Protects the content of every file. Test passwords only. */
  password?: string;
  /** Protects the list of names as well, as WinRAR's "encrypt file names" does. */
  hideNames?: boolean;
}

const SIGNATURE = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);

const BLOCK = { main: 1, file: 2, encryption: 4, end: 5 } as const;
const HAS_EXTRA = 0x01;
const HAS_DATA = 0x02;
const FILE = { folder: 0x01, time: 0x02, checksum: 0x04 } as const;
const EXTRA = { encryption: 0x01, link: 0x05 } as const;
/** The password check is included, so a wrong password is known before any data is read. */
const WITH_CHECK = 0x01;
const UNIX_LINK = 1;
/** The key takes two to this power rounds to make. This is WinRAR's own figure. */
const ROUNDS_LOG = 15;

/** A whole number in RAR's variable-length form: seven bits a byte, lowest first. */
function vint(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  do {
    const low = rest % 128;
    rest = Math.floor(rest / 128);
    bytes.push(rest > 0 ? low | 0x80 : low);
  } while (rest > 0);
  return Buffer.from(bytes);
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value >>> 0);
  return bytes;
}

/** Puts a header's size and checksum in front of it. */
function header(...fields: Buffer[]): Buffer {
  const body = Buffer.concat(fields);
  const sized = Buffer.concat([vint(body.length), body]);
  return Buffer.concat([u32(crc32(sized)), sized]);
}

interface Keys {
  key: Buffer;
  salt: Buffer;
  /** Lets a reader tell a wrong password without decrypting anything. */
  check: Buffer;
}

function keysFor(password: string): Keys {
  const secret = Buffer.from(password, 'utf8');
  const salt = randomBytes(16);
  const rounds = 2 ** ROUNDS_LOG;
  const key = pbkdf2Sync(secret, salt, rounds, 32, 'sha256');
  // The check value comes from 32 rounds more, folded down to eight bytes,
  // followed by a checksum of those eight.
  const further = pbkdf2Sync(secret, salt, rounds + 32, 32, 'sha256');
  const folded = Buffer.alloc(8);
  further.forEach((byte, index) => {
    folded[index % 8]! ^= byte;
  });
  const sum = createHash('sha256').update(folded).digest().subarray(0, 4);
  return { key, salt, check: Buffer.concat([folded, sum]) };
}

function encrypt(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const padded = Buffer.concat([data, Buffer.alloc((16 - (data.length % 16)) % 16)]);
  const cipher = createCipheriv('aes-256-cbc', key, iv).setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]);
}

/** One record of a header's extra area, with its size in front. */
function record(...fields: Buffer[]): Buffer {
  const body = Buffer.concat(fields);
  return Buffer.concat([vint(body.length), body]);
}

function fileBlock(entry: RarFixtureEntry, keys: Keys | null): { head: Buffer; data: Buffer } {
  const link = entry.linkTo !== undefined;
  const folder = !link && entry.text === undefined;
  const name = Buffer.from(entry.name.replace(/\/$/, ''), 'utf8');
  const plain = Buffer.from(entry.text ?? '', 'utf8');
  const hasData = !folder && !link;
  // An empty file has nothing to encrypt, and WinRAR does not mark it.
  const locked = keys !== null && plain.length > 0;
  const iv = randomBytes(16);
  const data = locked ? encrypt(keys.key, iv, plain) : plain;

  let extra: Buffer = Buffer.alloc(0);
  if (locked) {
    extra = record(
      vint(EXTRA.encryption),
      vint(0), // AES-256
      vint(WITH_CHECK),
      Buffer.from([ROUNDS_LOG]),
      keys.salt,
      iv,
      keys.check,
    );
  } else if (link) {
    const target = Buffer.from(entry.linkTo!, 'utf8');
    extra = record(vint(EXTRA.link), vint(UNIX_LINK), vint(0), vint(target.length), target);
  }

  const seconds = Math.floor((entry.date ?? new Date()).getTime() / 1000);
  const head = header(
    vint(BLOCK.file),
    vint((extra.length > 0 ? HAS_EXTRA : 0) | (hasData ? HAS_DATA : 0)),
    extra.length > 0 ? vint(extra.length) : Buffer.alloc(0),
    hasData ? vint(data.length) : Buffer.alloc(0),
    vint((folder ? FILE.folder : 0) | FILE.time | (hasData ? FILE.checksum : 0)),
    vint(plain.length),
    // A link is recorded the way Unix does it; the rest as Windows does.
    vint(link ? 0o120777 : folder ? 0x10 : 0x20),
    u32(seconds),
    hasData ? u32(crc32(plain)) : Buffer.alloc(0),
    vint(0), // stored, not compressed
    vint(link ? 1 : 0), // made on: Unix, or Windows
    vint(name.length),
    name,
    extra,
  );
  return { head, data: hasData ? data : Buffer.alloc(0) };
}

/** Builds a RAR archive in memory. */
export function rarBytes(entries: RarFixtureEntry[], options: RarFixtureOptions = {}): Buffer {
  const keys = options.password === undefined ? null : keysFor(options.password);
  const hidden = keys !== null && options.hideNames === true;
  // With hidden names, every header after the first is itself encrypted, each
  // under a starting value of its own that is written in front of it.
  const sealed = (block: Buffer): Buffer => {
    if (!hidden) return block;
    const iv = randomBytes(16);
    return Buffer.concat([iv, encrypt(keys.key, iv, block)]);
  };

  const parts: Buffer[] = [SIGNATURE];
  if (hidden) {
    parts.push(
      header(
        vint(BLOCK.encryption),
        vint(0),
        vint(0), // AES-256
        vint(WITH_CHECK),
        Buffer.from([ROUNDS_LOG]),
        keys.salt,
        keys.check,
      ),
    );
  }
  parts.push(sealed(header(vint(BLOCK.main), vint(0), vint(0))));
  for (const entry of entries) {
    const { head, data } = fileBlock(entry, keys);
    parts.push(sealed(head), data);
  }
  parts.push(sealed(header(vint(BLOCK.end), vint(0), vint(0))));
  return Buffer.concat(parts);
}

export async function makeRar(
  path: string,
  entries: RarFixtureEntry[],
  options: RarFixtureOptions = {},
): Promise<void> {
  await writeFile(path, rarBytes(entries, options));
}
