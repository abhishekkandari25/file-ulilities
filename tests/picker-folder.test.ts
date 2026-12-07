import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { folderToRemember, isFolder, pickerStart } from '../src/main/files/picker-folder';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-picker-'));
  await mkdir(join(dir, 'Photos', 'Trip'), { recursive: true });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('where the file pickers open', () => {
  it('opens in the saved folder while it is there', async () => {
    expect(await pickerStart(join(dir, 'Photos', 'Trip'))).toBe(join(dir, 'Photos', 'Trip'));
  });

  it('opens in the nearest folder above a saved one that has gone', async () => {
    expect(await pickerStart(join(dir, 'Photos', 'Gone', 'Deeper'))).toBe(join(dir, 'Photos'));
  });

  it('leaves the choice to the system when nothing is saved, or nothing of it is left', async () => {
    expect(await pickerStart(null)).toBeUndefined();
    expect(await pickerStart('')).toBeUndefined();
    expect(await pickerStart('relative/folder')).toBeUndefined();
    // A drive or share that is no longer there: not even its root exists.
    const root = parse(dir).root;
    expect(await pickerStart(join(root, 'nowhere', 'deeper'), async () => false)).toBeUndefined();
  });

  it('does not take a file for a folder', async () => {
    expect(await isFolder(join(dir, 'Photos'))).toBe(true);
    expect(await isFolder(join(dir, 'Photos', 'missing.jpg'))).toBe(false);
    expect(await isFolder(__filename)).toBe(false);
  });

  it('remembers the folder picked files are in, and the folder a picked folder is in', () => {
    const files = [join(dir, 'Photos', 'a.jpg'), join(dir, 'Photos', 'b.jpg')];
    expect(folderToRemember(files)).toBe(join(dir, 'Photos'));
    // The next Add folder then shows Trip beside its siblings.
    expect(folderToRemember([join(dir, 'Photos', 'Trip')])).toBe(join(dir, 'Photos'));
    expect(folderToRemember([])).toBeNull();
  });
});
