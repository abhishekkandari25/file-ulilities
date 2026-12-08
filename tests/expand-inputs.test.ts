import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expandInputs } from '../src/main/files/expand-inputs';

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fu-expand-'));
  const tree = [
    'Trip/a.jpg',
    'Trip/b.PNG',
    'Trip/notes.txt',
    'Trip/day2/c.jpg',
    'Trip/day10/d.jpg',
    'Trip/output/a.jpg',
    'Trip/.cache/hidden.jpg',
    'loose.jpg',
  ];
  for (const file of tree) {
    const full = join(root, file);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, 'x'.repeat(file.length));
  }
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const accepts = ['.jpg', '.png'];
const names = (files: { path: string }[]): string[] =>
  files.map((file) => file.path.slice(root.length + 1).replaceAll('\\', '/'));

describe('expandInputs', () => {
  it('walks folders recursively in natural name order', async () => {
    const result = await expandInputs([join(root, 'Trip')], accepts, { skipDirNames: ['output'] });
    expect(names(result.files)).toEqual([
      'Trip/a.jpg',
      'Trip/b.PNG',
      'Trip/day2/c.jpg',
      'Trip/day10/d.jpg',
    ]);
    expect(result.unsupported).toBe(1);
    expect(result.truncated).toBe(false);
  });

  it('takes every file for a tool that accepts any kind', async () => {
    const result = await expandInputs([join(root, 'Trip')], 'any', { skipDirNames: ['output'] });
    expect(names(result.files)).toEqual([
      'Trip/a.jpg',
      'Trip/b.PNG',
      'Trip/notes.txt',
      'Trip/day2/c.jpg',
      'Trip/day10/d.jpg',
    ]);
    expect(result.files.map((file) => file.relDir.replaceAll('\\', '/'))).toEqual([
      'Trip',
      'Trip',
      'Trip',
      'Trip/day2',
      'Trip/day10',
    ]);
    expect(result.unsupported).toBe(0);
  });

  it('never descends into its own output folders or hidden folders', async () => {
    const result = await expandInputs([join(root, 'Trip')], accepts, { skipDirNames: ['OUTPUT'] });
    expect(names(result.files)).not.toContain('Trip/output/a.jpg');
    expect(names(result.files)).not.toContain('Trip/.cache/hidden.jpg');
  });

  it('always scans a folder the user picked, even one named like the output folder', async () => {
    // The natural next step after converting: pick the output folder itself,
    // e.g. to combine the converted images into a PDF.
    const result = await expandInputs([join(root, 'Trip', 'output')], accepts, {
      skipDirNames: ['output'],
    });
    expect(names(result.files)).toEqual(['Trip/output/a.jpg']);
    expect(result.files[0]!.relDir).toBe('output');
  });

  it('reports the output folders it stepped over', async () => {
    const result = await expandInputs([join(root, 'Trip')], accepts, { skipDirNames: ['output'] });
    expect(result.skippedFolders).toBe(1);
    const none = await expandInputs([join(root, 'Trip')], accepts, { skipDirNames: [] });
    expect(none.skippedFolders).toBe(0);
    expect(names(none.files)).toContain('Trip/output/a.jpg');
  });

  it('records each file’s folder relative to the parent of the dropped folder', async () => {
    const result = await expandInputs([join(root, 'Trip'), join(root, 'loose.jpg')], accepts, {
      skipDirNames: ['output'],
    });
    const rel = Object.fromEntries(
      result.files.map((file) => [names([file])[0], file.relDir.replaceAll('\\', '/')]),
    );
    expect(rel['Trip/a.jpg']).toBe('Trip');
    expect(rel['Trip/day2/c.jpg']).toBe('Trip/day2');
    expect(rel['loose.jpg']).toBe('');
  });

  it('reads sizes, ignores missing paths and stops at the file limit', async () => {
    const all = await expandInputs([join(root, 'missing'), join(root, 'loose.jpg')], accepts, {
      skipDirNames: [],
    });
    expect(all.files).toHaveLength(1);
    expect(all.files[0]!.size).toBe('loose.jpg'.length);

    const capped = await expandInputs([join(root, 'Trip')], accepts, {
      skipDirNames: ['output'],
      maxFiles: 2,
    });
    expect(capped.files).toHaveLength(2);
    expect(capped.truncated).toBe(true);
  });
});
