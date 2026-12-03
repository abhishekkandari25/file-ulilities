import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  DEFAULT_SETTINGS,
  SettingsSchema,
  type Settings,
  type SettingsPatch,
} from '@shared/settings';

/** Preferences as a small JSON file in userData. Never holds secrets or file history. */
export class SettingsStore {
  private data: Settings = DEFAULT_SETTINGS;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  async load(): Promise<Settings> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      const merged = { ...DEFAULT_SETTINGS, ...(raw as object) };
      const parsed = SettingsSchema.safeParse(merged);
      if (parsed.success) this.data = parsed.data;
    } catch {
      // Missing or unreadable file: keep defaults.
    }
    return this.data;
  }

  get(): Settings {
    return this.data;
  }

  async update(patch: SettingsPatch): Promise<Settings> {
    this.data = {
      ...this.data,
      ...patch,
      toolOptions: { ...this.data.toolOptions, ...patch.toolOptions },
    };
    const snapshot = JSON.stringify(this.data, null, 2);
    this.writing = this.writing.then(() => this.persist(snapshot)).catch(() => undefined);
    await this.writing;
    return this.data;
  }

  private async persist(json: string): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(tmp, json, 'utf8');
    await rename(tmp, this.file);
  }
}
