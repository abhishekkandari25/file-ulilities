import { beforeEach, describe, expect, it } from 'vitest';
import { CANCELLED, type EngineTask, type Outcome } from '@shared/engine-protocol';
import type { BatchState, Job, JobsUpdate } from '@shared/jobs';
import { DEFAULT_OUTPUT_RULES, partialPathFor, type OutputRules } from '@shared/output-rules';
import { imagesManifest } from '@shared/tools/images';
import { imagesToPdfManifest } from '@shared/tools/images-to-pdf';
import type { ToolId } from '@shared/tools';
import { videoManifest } from '@shared/tools/video';
import { pathKey } from '../src/main/files/output-path';
import { JobManager } from '../src/main/jobs/job-manager';
import type { TaskEvents, TaskHandle, TaskRunner } from '../src/main/jobs/task-runner';

interface FakeTask {
  task: EngineTask;
  events: TaskEvents;
  aborted: boolean;
}

/** Records tasks instead of running them; tests decide when and how each one ends. */
class FakeRunner implements TaskRunner {
  size = 2;
  inFlight: FakeTask[] = [];

  get busy(): number {
    return this.inFlight.length;
  }

  run(task: EngineTask, events: TaskEvents): TaskHandle {
    const entry: FakeTask = { task, events, aborted: false };
    this.inFlight.push(entry);
    return {
      abort: () => {
        entry.aborted = true;
      },
    };
  }

  /** Ends the oldest in-flight task (or the one matching `match`). */
  finish(outcome: Outcome, match?: (task: EngineTask) => boolean): EngineTask {
    const index = match ? this.inFlight.findIndex((entry) => match(entry.task)) : 0;
    const [entry] = this.inFlight.splice(index, 1);
    if (!entry) throw new Error('No task in flight');
    entry.events.onResult(outcome);
    return entry.task;
  }

  shutdown(): void {
    this.inFlight = [];
  }
}

const done = (outputBytes = 100): Outcome => ({ status: 'done', outputBytes });
const win = (path: string): string => pathKey(path, 'win32');

function setup() {
  const runner = new FakeRunner();
  const disk = new Set<string>();
  const removed: string[] = [];
  const jobs = new Map<string, Job>();
  const batches = new Map<ToolId, BatchState>();
  let orders: Partial<Record<ToolId, string[]>> = {};
  let nextId = 0;

  const manager = new JobManager({
    runner,
    expand: async (paths, accepts) => {
      const accepted = paths.filter((p) => accepts.some((ext) => p.toLowerCase().endsWith(ext)));
      return {
        files: accepted.map((path) => ({ path, size: 1000, relDir: '' })),
        unsupported: paths.length - accepted.length,
        truncated: false,
        skippedFolders: 0,
      };
    },
    exists: (path) => disk.has(win(path)),
    isDirectory: (path) => path === 'D:\\out',
    removeFile: async (path) => {
      removed.push(path);
    },
    onJobs: (update: JobsUpdate) => {
      for (const job of update.upserts) jobs.set(job.id, job);
      for (const id of update.removed) jobs.delete(id);
      if (update.order) orders = { ...orders, [update.toolId]: update.order };
    },
    onBatch: (state) => batches.set(state.toolId, state),
    newId: () => `id-${(nextId += 1)}`,
    platform: 'win32',
    flushMs: 0,
  });

  const byName = (name: string): Job => {
    const job = [...jobs.values()].find((candidate) => candidate.name === name);
    if (!job) throw new Error(`No job named ${name}`);
    return job;
  };
  const statuses = (): Record<string, string> =>
    Object.fromEntries([...jobs.values()].map((job) => [job.name, job.status]));
  const phase = (toolId: ToolId = 'images') => batches.get(toolId)?.phase ?? 'idle';
  const start = (rules: Partial<OutputRules> = {}, options: object = {}) =>
    manager.start(
      'images',
      { ...imagesManifest.defaults, ...options },
      { ...DEFAULT_OUTPUT_RULES, ...rules },
    );

  return {
    manager,
    runner,
    disk,
    removed,
    jobs,
    batches,
    byName,
    statuses,
    phase,
    start,
    orders: () => orders,
  };
}

type Ctx = ReturnType<typeof setup>;
let t: Ctx;
beforeEach(() => {
  t = setup();
});

const files = (...names: string[]): string[] => names.map((name) => `C:\\in\\${name}`);

describe('adding files', () => {
  it('queues accepted files and reports the rest', async () => {
    const result = await t.manager.addInputs('images', files('a.jpg', 'b.png', 'notes.txt'), []);
    expect(result).toEqual({
      added: 2,
      duplicates: 0,
      unsupported: 1,
      truncated: false,
      skippedFolders: 0,
    });
    expect(t.statuses()).toEqual({ 'a.jpg': 'queued', 'b.png': 'queued' });
  });

  it('ignores a file that is already queued, whatever its letter case', async () => {
    await t.manager.addInputs('images', files('a.jpg'), []);
    const again = await t.manager.addInputs('images', ['c:\\IN\\A.JPG'], []);
    expect(again).toMatchObject({ added: 0, duplicates: 1 });
    expect(t.jobs.size).toBe(1);
  });
});

describe('running a batch', () => {
  beforeEach(async () => {
    await t.manager.addInputs('images', files('a.jpg', 'b.jpg', 'c.jpg'), []);
  });

  it('refuses to start with invalid options or nothing queued', async () => {
    expect(t.start({}, { quality: 500 })).toMatchObject({ ok: false });
    expect(t.start({ mode: 'folder', folder: 'D:\\missing' })).toMatchObject({ ok: false });
    expect(t.start({ mode: 'folder', folder: 'relative\\path' })).toMatchObject({ ok: false });
    t.manager.clearAll('images');
    expect(t.start()).toEqual({ ok: false, error: 'Nothing is queued.' });
  });

  it('refuses options the tool says would change nothing', () => {
    const result = t.start({}, { format: 'keep', compress: false, keepMetadata: true });
    expect(result).toMatchObject({ ok: false });
    expect(result.ok === false && result.error).toMatch(/Nothing to do/);
    expect(t.runner.busy).toBe(0);
    expect(t.phase()).toBe('idle');
  });

  it('runs at most `size` items at once and goes idle when the queue drains', () => {
    expect(t.start()).toEqual({ ok: true });
    expect(t.runner.busy).toBe(2);
    expect(t.statuses()).toEqual({
      'a.jpg': 'processing',
      'b.jpg': 'processing',
      'c.jpg': 'queued',
    });
    expect(t.phase()).toBe('running');

    t.runner.finish(done(400));
    expect(t.statuses()['c.jpg']).toBe('processing');
    t.runner.finish(done());
    t.runner.finish(done());

    expect(t.phase()).toBe('idle');
    expect(t.byName('a.jpg')).toMatchObject({
      status: 'done',
      outputBytes: 400,
      outputPath: 'C:\\in\\output\\a.jpg',
      progress: 1,
    });
    expect(t.manager.outputPathOf('images', t.byName('a.jpg').id)).toBe('C:\\in\\output\\a.jpg');
  });

  it('records failures and skips, and keeps going', () => {
    t.start();
    t.runner.finish({ status: 'failed', code: 'engine-crashed', detail: 'boom' });
    t.runner.finish({ status: 'skipped', code: 'not-smaller', detail: 'not smaller' });
    t.runner.finish(done());
    expect(t.statuses()).toEqual({ 'a.jpg': 'failed', 'b.jpg': 'skipped', 'c.jpg': 'done' });
    expect(t.byName('a.jpg')).toMatchObject({ code: 'engine-crashed', detail: 'boom' });
    expect(t.manager.outputPathOf('images', t.byName('a.jpg').id)).toBeUndefined();
    expect(t.phase()).toBe('idle');
  });

  it('reports progress only for items that are processing', () => {
    t.start();
    const [first] = t.runner.inFlight;
    const jobId = (first!.task as { jobId: string }).jobId;
    first!.events.onProgress(jobId, 0.5);
    expect(t.jobs.get(jobId)?.progress).toBe(0.5);
    first!.events.onProgress(jobId, 7);
    expect(t.jobs.get(jobId)?.progress).toBe(1);
  });

  it('pause lets in-flight items finish and starts nothing new', () => {
    t.start();
    t.manager.pause('images');
    expect(t.phase()).toBe('pausing');
    t.runner.finish(done());
    expect(t.runner.busy).toBe(1);
    t.runner.finish(done());
    expect(t.phase()).toBe('paused');
    expect(t.statuses()['c.jpg']).toBe('queued');

    t.manager.resume('images');
    expect(t.phase()).toBe('running');
    expect(t.statuses()['c.jpg']).toBe('processing');
    t.runner.finish(done());
    expect(t.phase()).toBe('idle');
  });

  it('cancel aborts in-flight items, re-queues them and cleans up partial files', () => {
    t.start();
    t.manager.cancel('images');
    expect(t.phase()).toBe('idle');
    expect(t.runner.inFlight.every((entry) => entry.aborted)).toBe(true);
    expect(t.statuses()).toEqual({ 'a.jpg': 'queued', 'b.jpg': 'queued', 'c.jpg': 'queued' });

    t.runner.finish(CANCELLED);
    t.runner.finish(CANCELLED);
    expect(t.removed).toContain(partialPathFor('C:\\in\\output\\a.jpg'));
    expect(t.statuses()['a.jpg']).toBe('queued');
  });

  it('waits for cancelled items to stop before a restart reuses their outputs', () => {
    t.start();
    t.manager.cancel('images');
    expect(t.start()).toEqual({ ok: true });
    // Still only the two cancelled tasks: nothing new until they are gone.
    expect(t.runner.inFlight.every((entry) => entry.aborted)).toBe(true);

    t.runner.finish(CANCELLED);
    t.runner.finish(CANCELLED);
    expect(t.runner.busy).toBe(2);
    expect(t.runner.inFlight.every((entry) => !entry.aborted)).toBe(true);
    expect(t.runner.inFlight[0]!.task.outputPath).toBe('C:\\in\\output\\a.jpg');
  });

  it('keeps the real result when an item finishes despite being cancelled', () => {
    t.start();
    t.manager.cancel('images');
    t.runner.finish(done(321));
    expect(t.byName('a.jpg')).toMatchObject({ status: 'done', outputBytes: 321 });
  });

  it('retry puts failed and skipped items back in the queue', () => {
    t.start();
    t.runner.finish({ status: 'failed', code: 'error', detail: 'x' });
    t.runner.finish(done());
    t.runner.finish(done());
    const failed = t.byName('a.jpg');
    t.manager.retry('images', [failed.id, t.byName('b.jpg').id]);
    expect(t.statuses()).toEqual({ 'a.jpg': 'queued', 'b.jpg': 'done', 'c.jpg': 'done' });
    expect(t.byName('a.jpg').detail).toBeUndefined();
    t.start();
    expect(t.statuses()['a.jpg']).toBe('processing');
  });

  it('removing an item in flight aborts it and discards whatever it wrote', () => {
    t.start();
    const victim = t.byName('a.jpg');
    t.manager.remove('images', [victim.id]);
    expect(t.jobs.has(victim.id)).toBe(false);
    expect(t.runner.inFlight[0]!.aborted).toBe(true);
    t.runner.finish(done());
    expect(t.removed).toContain('C:\\in\\output\\a.jpg');
  });

  it('clear completed removes done and skipped items but keeps failures', () => {
    t.start();
    t.runner.finish(done());
    t.runner.finish({ status: 'skipped', code: 'not-smaller', detail: '' });
    t.runner.finish({ status: 'failed', code: 'error', detail: 'x' });
    t.manager.clearCompleted('images');
    expect(t.statuses()).toEqual({ 'c.jpg': 'failed' });
  });

  it('picks up files added while the batch is running', async () => {
    t.start();
    await t.manager.addInputs('images', files('d.jpg'), []);
    t.runner.finish(done());
    t.runner.finish(done());
    t.runner.finish(done());
    expect(t.statuses()['d.jpg']).toBe('processing');
  });
});

describe('per-tool limits', () => {
  it('runs one video at a time and leaves the other workers to other tools', async () => {
    await t.manager.addInputs('video', files('a.mp4', 'b.mov'), []);
    await t.manager.addInputs('images', files('c.jpg', 'd.jpg'), []);
    const startVideo = () => t.manager.start('video', videoManifest.defaults, DEFAULT_OUTPUT_RULES);

    expect(startVideo()).toEqual({ ok: true });
    expect(t.runner.busy).toBe(1);
    expect(t.statuses()).toMatchObject({ 'a.mp4': 'processing', 'b.mov': 'queued' });

    // The free worker goes to another tool, not to a second video.
    t.start();
    expect(t.runner.busy).toBe(2);
    expect(t.statuses()).toMatchObject({ 'c.jpg': 'processing', 'd.jpg': 'queued' });

    t.runner.finish(done(), (task) => task.toolId === 'video');
    expect(t.byName('a.mp4').status).toBe('done');
    // Whichever tool's turn comes first, the second video starts once a worker is free.
    while (t.statuses()['b.mov'] === 'queued') {
      t.runner.finish(done(), (task) => task.toolId === 'images');
    }
    expect(t.statuses()['b.mov']).toBe('processing');
    expect(t.runner.inFlight.filter((entry) => entry.task.toolId === 'video')).toHaveLength(1);
  });
});

describe('output safety', () => {
  it('gives same-named inputs distinct outputs within one batch', async () => {
    await t.manager.addInputs('images', files('a.png', 'a.jpg'), []);
    t.start({}, { format: 'webp' });
    const outputs = t.runner.inFlight.map((entry) => entry.task.outputPath);
    expect(outputs).toEqual(['C:\\in\\output\\a.webp', 'C:\\in\\output\\a (1).webp']);
  });

  it('never writes over an original, even when told to overwrite', async () => {
    await t.manager.addInputs('images', files('a.jpg'), []);
    t.start({ mode: 'beside', collision: 'overwrite' });
    expect(t.runner.busy).toBe(0);
    expect(t.byName('a.jpg')).toMatchObject({ status: 'failed', code: 'would-overwrite-input' });
    expect(t.phase()).toBe('idle');
  });

  it('protects originals queued in another tool as well', async () => {
    await t.manager.addInputs('images', files('a.png'), []);
    await t.manager.addInputs('images-to-pdf', ['C:\\in\\output\\a.jpg'], []);
    t.start({ collision: 'overwrite' }, { format: 'jpeg' });
    expect(t.byName('a.png')).toMatchObject({ status: 'failed', code: 'would-overwrite-input' });
  });

  it('skips existing outputs when the policy says so', async () => {
    await t.manager.addInputs('images', files('a.jpg', 'b.jpg'), []);
    t.disk.add(win('C:\\in\\output\\a.jpg'));
    t.start({ collision: 'skip' });
    expect(t.byName('a.jpg')).toMatchObject({ status: 'skipped', code: 'output-exists' });
    expect(t.byName('b.jpg').status).toBe('processing');
  });
});

describe('combining into one output', () => {
  const pdfStart = (options: object = {}) =>
    t.manager.start(
      'images-to-pdf',
      { ...imagesToPdfManifest.defaults, ...options },
      DEFAULT_OUTPUT_RULES,
    );

  beforeEach(async () => {
    await t.manager.addInputs('images-to-pdf', files('1.jpg', '2.jpg', '3.jpg'), []);
  });

  it('sends every queued input, in display order, as one task', () => {
    const second = t.byName('2.jpg');
    t.manager.moveTo('images-to-pdf', second.id, 0);
    expect(t.orders()['images-to-pdf']?.[0]).toBe(second.id);

    expect(pdfStart({ fileName: 'album' })).toEqual({ ok: true });
    expect(t.runner.busy).toBe(1);
    const task = t.runner.inFlight[0]!.task;
    expect(task).toMatchObject({ kind: 'aggregate', outputPath: 'C:\\in\\output\\album.pdf' });
    expect(task.kind === 'aggregate' && task.inputs.map((i) => i.inputPath)).toEqual(
      files('2.jpg', '1.jpg', '3.jpg'),
    );
  });

  it('marks every input done and exposes the combined result', () => {
    pdfStart();
    t.runner.finish(done(5000));
    expect(t.statuses()).toEqual({ '1.jpg': 'done', '2.jpg': 'done', '3.jpg': 'done' });
    expect(t.batches.get('images-to-pdf')).toMatchObject({
      phase: 'idle',
      result: { outputPath: 'C:\\in\\output\\combined.pdf', outputBytes: 5000 },
    });
    expect(t.manager.resultPathOf('images-to-pdf')).toBe('C:\\in\\output\\combined.pdf');
  });

  it('fails only the offending input and does not retry on its own', () => {
    pdfStart();
    const bad = t.byName('2.jpg');
    t.runner.finish({
      status: 'failed',
      code: 'unsupported',
      detail: '2.jpg: damaged',
      jobId: bad.id,
    });
    expect(t.statuses()).toEqual({ '1.jpg': 'queued', '2.jpg': 'failed', '3.jpg': 'queued' });
    expect(t.batches.get('images-to-pdf')).toMatchObject({
      phase: 'idle',
      error: '2.jpg: damaged',
    });
    expect(t.runner.busy).toBe(0);
  });

  const listed = (): string[] =>
    (t.orders()['images-to-pdf'] ?? []).map((id) => t.jobs.get(id)!.name);

  it('moves an input to any position, clamping out-of-range targets', () => {
    t.manager.moveTo('images-to-pdf', t.byName('1.jpg').id, 2);
    expect(listed()).toEqual(['2.jpg', '3.jpg', '1.jpg']);
    t.manager.moveTo('images-to-pdf', t.byName('1.jpg').id, 1);
    expect(listed()).toEqual(['2.jpg', '1.jpg', '3.jpg']);
    t.manager.moveTo('images-to-pdf', t.byName('2.jpg').id, 99);
    expect(listed()).toEqual(['1.jpg', '3.jpg', '2.jpg']);
    t.manager.moveTo('images-to-pdf', 'no-such-id', 0);
    expect(listed()).toEqual(['1.jpg', '3.jpg', '2.jpg']);
  });

  it('sorts by name the way a file manager does, and reverses', async () => {
    await t.manager.addInputs('images-to-pdf', files('page10.png', 'Page2.png'), []);
    t.manager.sort('images-to-pdf', 'name-desc');
    expect(listed()).toEqual(['page10.png', 'Page2.png', '3.jpg', '2.jpg', '1.jpg']);
    t.manager.sort('images-to-pdf', 'name-asc');
    // page2 before page10, and case does not decide the order.
    expect(listed()).toEqual(['1.jpg', '2.jpg', '3.jpg', 'Page2.png', 'page10.png']);
    t.manager.sort('images-to-pdf', 'reverse');
    expect(listed()[0]).toBe('page10.png');
  });

  it('combines the whole list again after a re-order, not just what is new', async () => {
    pdfStart();
    t.runner.finish(done(5000));
    expect(t.statuses()).toEqual({ '1.jpg': 'done', '2.jpg': 'done', '3.jpg': 'done' });

    // Re-order the finished list, add one more, and create again.
    t.manager.moveTo('images-to-pdf', t.byName('3.jpg').id, 0);
    await t.manager.addInputs('images-to-pdf', files('4.jpg'), []);
    t.disk.add(win('C:\\in\\output\\combined.pdf'));
    expect(pdfStart()).toEqual({ ok: true });

    const task = t.runner.inFlight[0]!.task;
    expect(task.kind === 'aggregate' && task.inputs.map((i) => i.inputPath)).toEqual(
      files('3.jpg', '1.jpg', '2.jpg', '4.jpg'),
    );
    // The first PDF is not overwritten.
    expect(task.outputPath).toBe('C:\\in\\output\\combined (1).pdf');
  });

  it('leaves a failed input out when combining again', () => {
    pdfStart();
    const bad = t.byName('2.jpg');
    t.runner.finish({ status: 'failed', code: 'unsupported', detail: 'damaged', jobId: bad.id });
    pdfStart();
    const task = t.runner.inFlight[0]!.task;
    expect(task.kind === 'aggregate' && task.inputs.map((i) => i.inputPath)).toEqual(
      files('1.jpg', '3.jpg'),
    );
  });

  it('cannot be reordered or have inputs removed mid-combine', () => {
    pdfStart();
    const first = t.byName('1.jpg');
    t.manager.moveTo('images-to-pdf', first.id, 2);
    t.manager.sort('images-to-pdf', 'reverse');
    t.manager.remove('images-to-pdf', [first.id]);
    expect(t.jobs.has(first.id)).toBe(true);
    expect(t.runner.inFlight[0]!.aborted).toBe(false);
  });
});

describe('shutdown', () => {
  it('removes the partial outputs of everything in flight', async () => {
    await t.manager.addInputs('images', files('a.jpg'), []);
    t.start();
    await t.manager.shutdown();
    expect(t.removed).toEqual([partialPathFor('C:\\in\\output\\a.jpg')]);
  });
});
