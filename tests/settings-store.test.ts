import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/settings';
import { SettingsStore } from '../src/main/settings';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-settings-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('SettingsStore', () => {
  it('has a change in memory at once, and says so until it is in the file', async () => {
    const file = join(dir, 'a.json');
    const store = new SettingsStore(file);
    await store.load();
    expect(store.saving).toBe(false);

    const written = store.update({ theme: 'dark' });
    expect(store.get().theme).toBe('dark');
    expect(store.saving).toBe(true);

    await written;
    expect(store.saving).toBe(false);
    expect(JSON.parse(await readFile(file, 'utf8')).theme).toBe('dark');
  });

  it('ends with the last of several quick changes in the file', async () => {
    const file = join(dir, 'b.json');
    const store = new SettingsStore(file);
    await store.load();
    // As the window's last changes arrive: not awaited, one after another.
    for (const theme of ['dark', 'light', 'system', 'dark'] as const) void store.update({ theme });
    void store.update({ toolOptions: { watermark: { text: 'Last' } } });
    expect(store.saving).toBe(true);

    await store.whenSaved();
    expect(store.saving).toBe(false);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved.theme).toBe('dark');
    expect(saved.toolOptions.watermark).toEqual({ text: 'Last' });

    const reloaded = new SettingsStore(file);
    expect((await reloaded.load()).theme).toBe('dark');
  });

  it('settles even when the file cannot be written, so quitting never waits for ever', async () => {
    // A folder where the file should be: the rename fails.
    const taken = join(dir, 'c.json');
    await mkdir(taken);
    const store = new SettingsStore(taken);
    await store.load();
    await store.update({ theme: 'dark' });
    expect(store.saving).toBe(false);
    expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, theme: 'dark' });
  });
});
