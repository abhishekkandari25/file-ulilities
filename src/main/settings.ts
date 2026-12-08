import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DEFAULT_SETTINGS, SettingsSchema, type Settings } from '@shared/settings';

/**
 * Preferences as a small JSON file in userData. Never holds secrets or file
 * history; the only path in it is the folder the file pickers open in.
 */
export class SettingsStore {
  private data: Settings = DEFAULT_SETTINGS;
  private writing: Promise<void> = Promise.resolve();
  private unwritten = 0;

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

  /** True while a change is not in the file yet. */
  get saving(): boolean {
    return this.unwritten > 0;
  }

  /** Settles once every change made so far is in the file (or failed to be). */
  whenSaved(): Promise<void> {
    return this.writing;
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    this.data = {
      ...this.data,
      ...patch,
      toolOptions: { ...this.data.toolOptions, ...patch.toolOptions },
    };
    const snapshot = JSON.stringify(this.data, null, 2);
    this.unwritten += 1;
    this.writing = this.writing
      .then(() => this.persist(snapshot))
      .catch(() => undefined)
      .finally(() => {
        this.unwritten -= 1;
      });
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
