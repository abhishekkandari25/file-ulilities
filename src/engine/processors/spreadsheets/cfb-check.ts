// An .xls file is a "compound file": a small file system of fixed-size
// sectors, each stream in it a chain of sectors linked by a table. The
// library that reads .xls follows some chains without checking that they end,
// so a file whose chain loops back on itself makes it fill memory until the
// worker crashes. No real file has a loop. This reads the table as the
// library does and looks for one before the library is given the file.

export const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

/** Header slots that name sectors of the table, before the overflow chain. */
const HEADER_TABLE_SLOTS = 109;
const END_OF_CHAIN = -2;
const FREE = -1;

export function isCompoundFile(bytes: Uint8Array): boolean {
  return CFB_SIGNATURE.every((byte, i) => bytes[i] === byte);
}

export type CompoundFileCheck = 'ok' | 'damaged' | 'loop';

/**
 * Whether the sector chains of a compound file all end. `damaged`: its header
 * makes no sense, or its table is far larger than the file could need.
 */
export function checkCompoundFile(bytes: Uint8Array): CompoundFileCheck {
  if (bytes.length < 512 || !isCompoundFile(bytes)) return 'damaged';
  // Missing bytes read as zero, as they do in the library.
  const int32 = (at: number): number =>
    ((bytes[at + 3] ?? 0) << 24) |
    ((bytes[at + 2] ?? 0) << 16) |
    ((bytes[at + 1] ?? 0) << 8) |
    (bytes[at] ?? 0);
  const version = (bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8);
  const size = version === 3 ? 512 : version === 4 ? 4096 : 0;
  if (size === 0) return 'damaged';
  const perSector = size / 4;
  const sectors = Math.ceil(bytes.length / size) - 1;
  const sectorAt = (index: number): number => (index + 1) * size;
  const exists = (index: number): boolean => index >= 0 && index < sectors;
  /** A table bigger than this names sectors the file does not have. */
  const maxTable = Math.max(HEADER_TABLE_SLOTS, Math.ceil(sectors / perSector) + 1);

  // Where the table is: the header's slots up to the first unused one, then
  // the overflow chain, whose length the header gives.
  const table: number[] = [];
  for (let i = 0; i < HEADER_TABLE_SLOTS; i += 1) {
    const at = int32(76 + i * 4);
    if (at < 0) break;
    table.push(at);
  }
  let overflow = int32(68);
  let remaining = int32(72);
  const seen = new Set<number>();
  for (;;) {
    if (overflow === END_OF_CHAIN || overflow === FREE || !exists(overflow)) break;
    if (seen.has(overflow)) return 'loop';
    seen.add(overflow);
    const at = sectorAt(overflow);
    for (let i = 0; i < perSector - 1; i += 1) {
      const entry = int32(at + i * 4);
      if (entry === END_OF_CHAIN) break;
      table.push(entry);
    }
    if (table.length > maxTable) return 'damaged';
    if (remaining < 1) break;
    remaining -= 1;
    overflow = int32(at + size - 4);
  }
  if (table.length > maxTable) return 'damaged';

  // For every sector the library can follow, the next one in its chain.
  // Past the end of this range a chain simply stops.
  const span = table.length * perSector;
  const next = new Int32Array(span).fill(FREE);
  table.forEach((tableSector, k) => {
    if (!exists(tableSector)) return;
    const at = sectorAt(tableSector);
    for (let i = 0; i < perSector; i += 1) next[k * perSector + i] = int32(at + i * 4);
  });

  // Every sector leads to one next sector at most, so a loop is a walk that
  // comes back to a sector it is still on.
  const inRange = (index: number): boolean => index >= 0 && index < span;
  const state = new Uint8Array(span); // 0 not seen, 1 on this walk, 2 done
  const walk: number[] = [];
  for (let start = 0; start < span; start += 1) {
    let at = start;
    while (inRange(at) && state[at] === 0) {
      state[at] = 1;
      walk.push(at);
      at = next[at]!;
    }
    if (inRange(at) && state[at] === 1) return 'loop';
    for (const done of walk) state[done] = 2;
    walk.length = 0;
  }
  return 'ok';
}
