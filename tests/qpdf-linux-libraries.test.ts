import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// qpdf's Linux build carries shared libraries, some of them LGPL, and the Linux
// app ships resources/qpdf-linux-libraries/ beside them: README.txt names each
// library, its exact Ubuntu package, its licence and where its source code is.
// That list holds for one pair of qpdf zips only.

const ROOT = join(__dirname, '..');
const FOLDER = join(ROOT, 'resources', 'qpdf-linux-libraries');
const README = readFileSync(join(FOLDER, 'README.txt'), 'utf8');
const QPDF = JSON.parse(readFileSync(join(ROOT, 'scripts', 'binaries.json'), 'utf8')).qpdf;
const LINUX = ['linux-x64', 'linux-arm64'];

/** The table's rows: file, source package, licence. */
const ROWS = [...README.matchAll(/^ {2}(lib\S+\.so\.\d+) +(\S+) \S+ +(.+)$/gm)].map(
  ([, file, source, licence]) => ({ file, source, licence }),
);

describe('the licences of the libraries in qpdf for Linux', () => {
  it.each(LINUX)('were written for the qpdf build pinned for %s', (target) => {
    // A new qpdf can carry other libraries: check them, then update README.txt.
    const { url, sha256 } = QPDF.targets[target];
    const name = url.split('/').pop().replaceAll('.', '\\.');
    expect(README).toMatch(new RegExp(`${name} +SHA-256 ${sha256}`));
  });

  it('ship the copyright file of every package and the licences they refer to', () => {
    expect(ROWS).toHaveLength(9);
    const files = new Set(readdirSync(FOLDER));
    for (const { source } of ROWS) expect(files).toContain(`${source}-copyright.txt`);
    for (const text of ['GPL-2.txt', 'GPL-3.txt', 'LGPL-2.1.txt', 'LGPL-3.txt']) {
      expect(files).toContain(text);
    }
  });

  // Only where npm install fetched qpdf for Linux, as on the Linux CI runners.
  for (const target of LINUX) {
    const lib = join(ROOT, 'resources', 'bin', target, 'qpdf', 'lib');
    it.runIf(existsSync(lib))(`name every library qpdf ships for ${target}`, () => {
      const shipped = readdirSync(lib).filter((file) => !file.startsWith('libqpdf.'));
      expect(shipped.sort()).toEqual(ROWS.map((row) => row.file).sort());
    });
  }
});
