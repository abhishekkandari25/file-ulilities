import { describe, expect, it } from 'vitest';
import { TOOL_IDS } from '@shared/tools';
import {
  classifyAppProcess,
  groupParts,
  helperLabel,
  programName,
  toolName,
  workerLabel,
  type MeasuredProcess,
} from '../src/main/monitor/parts';

describe('names', () => {
  it('names every tool as the side bar does', () => {
    expect(toolName('video-join')).toBe('Video Join');
    expect(toolName('archive-create')).toBe('Archives');
    expect(toolName('archive-extract')).toBe('Archives');
    for (const id of TOOL_IDS) {
      expect(toolName(id)).not.toBe(id);
      expect(toolName(id).length).toBeGreaterThan(0);
    }
  });

  it('names programs by what people call them', () => {
    expect(
      programName('C:\\Users\\me\\AppData\\Roaming\\File Utilities\\addons\\ffmpeg\\ffmpeg.exe'),
    ).toBe('ffmpeg');
    expect(programName('/usr/local/bin/ffprobe')).toBe('ffprobe');
    expect(programName('7zz')).toBe('7-Zip');
    expect(programName('7z.EXE')).toBe('7-Zip');
    expect(programName('qpdf.exe')).toBe('qpdf');
    expect(programName('magick')).toBe('magick');
    expect(programName('evil<script>name')).toBe('evilscriptname');
    expect(programName('')).toBe('Helper program');
    expect(programName(undefined)).toBe('Helper program');
    expect(programName('<>')).toBe('Helper program');
  });

  it('says what a worker or a helper program is doing', () => {
    expect(workerLabel('video')).toBe('Working on Video');
    expect(workerLabel(null)).toBe('Idle worker');
    expect(helperLabel('ffmpeg.exe', 'video-join')).toBe('ffmpeg for Video Join');
    expect(helperLabel('7zz', 'archive-extract')).toBe('7-Zip for Archives');
    expect(helperLabel(undefined, null)).toBe('Helper program');
  });
});

describe('classifyAppProcess', () => {
  const context = { windowPid: 200, workers: new Map([[300, 'pdf-merge' as const]]) };

  it("tells Electron's processes apart", () => {
    expect(classifyAppProcess('Browser', 100, context)).toEqual({
      kind: 'core',
      label: 'App core',
    });
    expect(classifyAppProcess('Tab', 200, context)).toEqual({
      kind: 'window',
      label: 'This window',
    });
    expect(classifyAppProcess('Tab', 201, context)).toEqual({
      kind: 'window',
      label: 'Other page',
    });
    expect(classifyAppProcess('GPU', 400, context)).toEqual({
      kind: 'graphics',
      label: 'Graphics',
    });
    expect(classifyAppProcess('Utility', 500, context)).toEqual({
      kind: 'services',
      label: 'Background services',
    });
    expect(classifyAppProcess('Zygote', 501, context).kind).toBe('services');
  });

  it("knows the pool's workers by their pid, whatever Electron calls them", () => {
    expect(classifyAppProcess('Utility', 300, context)).toEqual({
      kind: 'worker',
      label: 'Working on PDF Merge',
    });
    const idle = { windowPid: null, workers: new Map([[300, null]]) };
    expect(classifyAppProcess('Utility', 300, idle)).toEqual({
      kind: 'worker',
      label: 'Idle worker',
    });
  });
});

describe('groupParts', () => {
  const part = (
    kind: MeasuredProcess['kind'],
    label: string,
    cpuPercent: number | null,
    memoryBytes: number,
  ): MeasuredProcess => ({ kind, label, cpuPercent, memoryBytes });

  it('adds up processes with the same name into one row', () => {
    const rows = groupParts([
      part('worker', 'Idle worker', 0.25, 30),
      part('worker', 'Idle worker', null, 40),
      part('worker', 'Idle worker', 0.5, 50),
      part('services', 'Background services', 0.1, 20),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      id: 'worker:Idle worker',
      kind: 'worker',
      label: 'Idle worker',
      count: 3,
      cpuPercent: 0.75,
      memoryBytes: 120,
    });
  });

  it('keeps a row unknown until one of its processes is known', () => {
    const rows = groupParts([part('helper', 'ffmpeg for Video', null, 10)]);
    expect(rows[0]!.cpuPercent).toBeNull();
  });

  it('sorts by processor use as shown, then memory, then a fixed order', () => {
    const rows = groupParts([
      part('core', 'App core', 1.42, 50),
      part('helper', 'ffmpeg for Video', 40.2, 200),
      part('helper', 'ffprobe for Video', 39.9, 10),
      part('window', 'This window', 1.38, 90),
      part('graphics', 'Graphics', 0.2, 30),
      part('services', 'Background services', null, 999),
      part('worker', 'Working on Video', 0.3, 30),
      part('worker', 'Idle worker', 0.01, 30),
      part('worker', 'Working on Audio', 0.04, 30),
    ]);
    expect(rows.map((row) => row.label)).toEqual([
      // 40.2% and 39.9% both show as "40%": memory decides.
      'ffmpeg for Video',
      'ffprobe for Video',
      // 1.38% and 1.42% both show as "1.4%".
      'This window',
      'App core',
      'Working on Video',
      'Graphics',
      // Both show as "0%", with the same memory: the fixed order, then the name.
      'Idle worker',
      'Working on Audio',
      'Background services',
    ]);
  });
});
