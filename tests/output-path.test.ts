import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTPUT_RULES, type OutputRules } from '@shared/output-rules';
import { pathKey, planOutputPath, type PlanInput } from '../src/main/files/output-path';

function plan(
  overrides: Omit<Partial<PlanInput>, 'rules'> & { rules?: Partial<OutputRules> } = {},
  world: { existing?: string[]; inputs?: string[]; reserved?: string[] } = {},
) {
  const platform = overrides.platform ?? 'win32';
  const keys = (paths: string[] = []) => new Set(paths.map((p) => pathKey(p, platform)));
  const existing = keys(world.existing);
  const inputs = keys(world.inputs);
  const reserved = keys(world.reserved);
  return planOutputPath({
    inputPath: 'C:\\photos\\a.jpg',
    relDir: '',
    ext: '.jpg',
    platform,
    exists: (path) => existing.has(pathKey(path, platform)),
    isInput: (key) => inputs.has(key),
    isReserved: (key) => reserved.has(key),
    ...overrides,
    rules: { ...DEFAULT_OUTPUT_RULES, ...overrides.rules },
  });
}

describe('planOutputPath', () => {
  it('defaults to an output folder next to the original', () => {
    expect(plan({ ext: '.webp' })).toEqual({ ok: true, path: 'C:\\photos\\output\\a.webp' });
  });

  it('applies prefix and suffix', () => {
    expect(plan({ rules: { prefix: 'web-', suffix: '-small' } })).toEqual({
      ok: true,
      path: 'C:\\photos\\output\\web-a-small.jpg',
    });
  });

  it('uses the override name for combined outputs', () => {
    expect(plan({ ext: '.pdf', baseName: 'combined' })).toEqual({
      ok: true,
      path: 'C:\\photos\\output\\combined.pdf',
    });
  });

  it('mirrors the dropped folder structure into a chosen folder', () => {
    const rules = { mode: 'folder', folder: 'D:\\out' } as const;
    expect(plan({ relDir: 'Trip\\day1', rules })).toEqual({
      ok: true,
      path: 'D:\\out\\Trip\\day1\\a.jpg',
    });
    expect(plan({ relDir: 'Trip\\day1', rules: { ...rules, mirrorStructure: false } })).toEqual({
      ok: true,
      path: 'D:\\out\\a.jpg',
    });
  });

  it('uses POSIX separators off Windows', () => {
    expect(plan({ platform: 'linux', inputPath: '/home/u/a.jpg' })).toEqual({
      ok: true,
      path: '/home/u/output/a.jpg',
    });
  });

  describe('when the output already exists', () => {
    const existing = ['C:\\photos\\output\\a.jpg'];

    it('numbers the new file by default', () => {
      expect(plan({}, { existing })).toEqual({ ok: true, path: 'C:\\photos\\output\\a (1).jpg' });
      expect(plan({}, { existing: [...existing, 'C:\\photos\\output\\a (1).jpg'] })).toEqual({
        ok: true,
        path: 'C:\\photos\\output\\a (2).jpg',
      });
    });

    it('skips when asked to', () => {
      expect(plan({ rules: { collision: 'skip' } }, { existing })).toMatchObject({
        ok: false,
        code: 'output-exists',
      });
    });

    it('replaces an earlier output when asked to', () => {
      expect(plan({ rules: { collision: 'overwrite' } }, { existing })).toEqual({
        ok: true,
        path: 'C:\\photos\\output\\a.jpg',
      });
    });
  });

  describe('a folder of files as the output', () => {
    const folder = { inputPath: 'C:\\docs\\report.pdf', ext: '', folder: true };
    const existing = ['C:\\docs\\output\\report'];

    it('is named like a file, without an extension', () => {
      expect(plan(folder)).toEqual({ ok: true, path: 'C:\\docs\\output\\report' });
    });

    it('is never replaced, even when files are: one already there gets a number', () => {
      for (const collision of ['overwrite', 'number'] as const) {
        expect(plan({ ...folder, rules: { collision } }, { existing })).toEqual({
          ok: true,
          path: 'C:\\docs\\output\\report (1)',
        });
      }
    });

    it('is skipped when asked to, saying it is a folder', () => {
      expect(plan({ ...folder, rules: { collision: 'skip' } }, { existing })).toEqual({
        ok: false,
        code: 'output-exists',
        detail: 'An output folder already exists.',
      });
    });
  });

  describe('a file or a folder as the output (whichever the file needs)', () => {
    const either = { inputPath: 'C:\\docs\\report.pdf', ext: '.png', fileOrFolder: true };

    it('plans the file when neither name is taken', () => {
      expect(plan(either)).toEqual({ ok: true, path: 'C:\\docs\\output\\report.png' });
    });

    it('treats a folder of that name as taken, and never replaces it', () => {
      const existing = ['C:\\docs\\output\\report'];
      for (const collision of ['overwrite', 'number'] as const) {
        expect(plan({ ...either, rules: { collision } }, { existing })).toEqual({
          ok: true,
          path: 'C:\\docs\\output\\report (1).png',
        });
      }
      expect(plan({ ...either, rules: { collision: 'skip' } }, { existing })).toEqual({
        ok: false,
        code: 'output-exists',
        detail: 'An output folder already exists.',
      });
    });

    it('replaces only a file of that name, when asked to', () => {
      const existing = ['C:\\docs\\output\\report.png'];
      expect(plan({ ...either, rules: { collision: 'overwrite' } }, { existing })).toEqual({
        ok: true,
        path: 'C:\\docs\\output\\report.png',
      });
      expect(plan({ ...either, rules: { collision: 'skip' } }, { existing })).toEqual({
        ok: false,
        code: 'output-exists',
        detail: 'An output file already exists.',
      });
    });

    it('numbers past a name another job holds as a folder', () => {
      const reserved = ['C:\\docs\\output\\report', 'C:\\docs\\output\\report (1).png'];
      expect(plan(either, { reserved })).toEqual({
        ok: true,
        path: 'C:\\docs\\output\\report (2).png',
      });
    });
  });

  describe('never targets an original', () => {
    const world = { inputs: ['C:\\photos\\a.jpg'], existing: ['C:\\photos\\a.jpg'] };

    it('numbers around it under the default policy', () => {
      expect(plan({ rules: { mode: 'beside' } }, world)).toEqual({
        ok: true,
        path: 'C:\\photos\\a (1).jpg',
      });
    });

    it.each(['overwrite', 'skip'] as const)('refuses under the %s policy', (collision) => {
      expect(plan({ rules: { mode: 'beside', collision } }, world)).toMatchObject({
        ok: false,
        code: 'would-overwrite-input',
      });
    });

    it('treats paths case-insensitively on Windows', () => {
      const result = plan(
        { inputPath: 'C:\\Photos\\A.JPG', rules: { mode: 'beside', collision: 'overwrite' } },
        { inputs: ['c:\\photos\\a.jpg'] },
      );
      expect(result).toMatchObject({ ok: false, code: 'would-overwrite-input' });
    });

    it('skips a numbered name that is itself an original', () => {
      const result = plan(
        { rules: { mode: 'beside' } },
        { inputs: ['C:\\photos\\a.jpg', 'C:\\photos\\a (1).jpg'] },
      );
      expect(result).toEqual({ ok: true, path: 'C:\\photos\\a (2).jpg' });
    });
  });

  it('never gives two jobs in one batch the same output, even when overwriting', () => {
    const reserved = ['C:\\photos\\output\\a.webp'];
    for (const collision of ['number', 'skip', 'overwrite'] as const) {
      expect(plan({ ext: '.webp', rules: { collision } }, { reserved })).toEqual({
        ok: true,
        path: 'C:\\photos\\output\\a (1).webp',
      });
    }
  });
});
