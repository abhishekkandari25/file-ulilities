import { beforeEach, describe, expect, it } from 'vitest';
import { CANCELLED, type EngineTask, type Outcome } from '@shared/engine-protocol';
import type { BatchState, Job, JobsUpdate } from '@shared/jobs';
import { DEFAULT_OUTPUT_RULES, partialPathFor, type OutputRules } from '@shared/output-rules';
import { archiveCreateManifest } from '@shared/tools/archives';
import { imagesManifest } from '@shared/tools/images';
import { imagesToPdfManifest } from '@shared/tools/images-to-pdf';
import { pdfToImagesManifest } from '@shared/tools/pdf-to-images';
import type { ToolId } from '@shared/tools';
import { videoManifest } from '@shared/tools/video';
import { videoJoinManifest } from '@shared/tools/video-join';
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
  /** The folder a path was found in, below the folder the user added. */
  const relDirs = new Map<string, string>();
  let orders: Partial<Record<ToolId, string[]>> = {};
  let nextId = 0;

  const manager = new JobManager({
    runner,
    expand: async (paths, accepts) => {
      const accepted = paths.filter(
        (p) => accepts === 'any' || accepts.some((ext) => p.toLowerCase().endsWith(ext)),
      );
      return {
        files: accepted.map((path) => ({ path, size: 1000, relDir: relDirs.get(path) ?? '' })),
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
    relDirs,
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

describe('one video encode at a time, across Convert and Join', () => {
  const WAIT_FOR_JOIN = 'Waiting for the join to finish, so the two do not share the processor.';
  const WAIT_FOR_CONVERT =
    'Waiting for the video being converted to finish, so the two do not share the processor.';
  const isEncode = (task: EngineTask): boolean =>
    task.toolId === 'video' || task.toolId === 'video-join';

  const convert = (rules: Partial<OutputRules> = {}) =>
    t.manager.start('video', videoManifest.defaults, { ...DEFAULT_OUTPUT_RULES, ...rules });
  const join = (rules: Partial<OutputRules> = {}) =>
    t.manager.start('video-join', videoJoinManifest.defaults, {
      ...DEFAULT_OUTPUT_RULES,
      ...rules,
    });
  /** What is being encoded: a video's name, or "join". */
  const encodes = (): string[] =>
    t.runner.inFlight
      .filter((entry) => isEncode(entry.task))
      .map((entry) =>
        entry.task.kind === 'single' ? entry.task.inputPath.split('\\').pop()! : 'join',
      );
  const finishEncode = (outcome: Outcome = done()) => t.runner.finish(outcome, isEncode);
  const waiting = (toolId: ToolId) => t.batches.get(toolId)?.waiting;
  const detail = (name: string) => t.byName(name).detail;

  beforeEach(async () => {
    await t.manager.addInputs('video', files('a.mp4', 'b.mp4', 'c.mp4'), []);
    await t.manager.addInputs('video-join', files('x.mov', 'y.mov'), []);
  });

  it('keeps a join waiting while a video is converted, though a worker is free', () => {
    expect(convert()).toEqual({ ok: true });
    expect(join()).toEqual({ ok: true });
    expect(t.runner.busy).toBe(1);
    expect(encodes()).toEqual(['a.mp4']);
    expect(t.statuses()).toMatchObject({ 'x.mov': 'queued', 'y.mov': 'queued' });
    expect(t.batches.get('video-join')).toMatchObject({
      phase: 'running',
      waiting: WAIT_FOR_CONVERT,
    });
    // The join is one task: the batch says why, not each of its rows.
    expect(detail('x.mov')).toBeUndefined();
    // Convert's own rows wait for its own video, not for another tool.
    expect(waiting('video')).toBeUndefined();
    expect(detail('b.mp4')).toBeUndefined();

    // The join starts by itself once that one video is done.
    finishEncode();
    expect(encodes()).toEqual(['join']);
    expect(waiting('video-join')).toBeUndefined();
    expect(t.statuses()).toMatchObject({
      'a.mp4': 'done',
      'b.mp4': 'queued',
      'x.mov': 'processing',
    });
  });

  it('takes turns, so a join waits for one video, not for the whole batch', () => {
    convert();
    join();
    finishEncode();
    expect(encodes()).toEqual(['join']);
    // Only the next video in line says why it waits.
    expect(detail('b.mp4')).toBe(WAIT_FOR_JOIN);
    expect(detail('c.mp4')).toBeUndefined();
    expect(waiting('video')).toBe(WAIT_FOR_JOIN);

    finishEncode(); // the join
    expect(t.batches.get('video-join')).toMatchObject({
      phase: 'idle',
      result: { outputPath: 'C:\\in\\output\\joined.mp4' },
    });
    expect(encodes()).toEqual(['b.mp4']);
    expect(detail('b.mp4')).toBeUndefined();
    expect(waiting('video')).toBeUndefined();

    // Joined again while b.mp4 is converted: once more, one video, then the join.
    expect(join()).toEqual({ ok: true });
    expect(encodes()).toEqual(['b.mp4']);
    expect(waiting('video-join')).toBe(WAIT_FOR_CONVERT);
    finishEncode();
    expect(encodes()).toEqual(['join']);
    expect(detail('c.mp4')).toBe(WAIT_FOR_JOIN);
    finishEncode();
    expect(encodes()).toEqual(['c.mp4']);
    finishEncode();
    expect(encodes()).toEqual([]);
    expect([t.phase('video'), t.phase('video-join')]).toEqual(['idle', 'idle']);
    expect(Object.values(t.statuses())).toEqual(['done', 'done', 'done', 'done', 'done']);
  });

  it('lets a join started first finish, then converts every video', () => {
    join();
    convert();
    expect(encodes()).toEqual(['join']);
    expect(detail('a.mp4')).toBe(WAIT_FOR_JOIN);
    expect(detail('b.mp4')).toBeUndefined();
    expect(waiting('video')).toBe(WAIT_FOR_JOIN);
    expect(waiting('video-join')).toBeUndefined();

    finishEncode();
    expect(encodes()).toEqual(['a.mp4']);
    // The row has started: it no longer says it waits.
    expect(t.byName('a.mp4')).toMatchObject({ status: 'processing', detail: undefined });
    expect(waiting('video')).toBeUndefined();
    finishEncode();
    expect(encodes()).toEqual(['b.mp4']);
  });

  it('moves the sentence to the next row when the row in line is removed', () => {
    join();
    convert();
    t.manager.remove('video', [t.byName('a.mp4').id]);
    expect(detail('b.mp4')).toBe(WAIT_FOR_JOIN);
    expect(detail('c.mp4')).toBeUndefined();
  });

  it('says nothing while a batch only waits for a free worker', async () => {
    t.runner.size = 1;
    await t.manager.addInputs('images', files('p.jpg'), []);
    t.start();
    join();
    convert();
    expect(encodes()).toEqual([]);
    expect(detail('a.mp4')).toBeUndefined();
    expect(waiting('video')).toBeUndefined();
    expect(waiting('video-join')).toBeUndefined();

    t.runner.finish(done(), (task) => task.toolId === 'images');
    // The join was waiting first, so it goes first.
    expect(encodes()).toEqual(['join']);
    expect(waiting('video')).toBe(WAIT_FOR_JOIN);
    expect(detail('a.mp4')).toBe(WAIT_FOR_JOIN);
  });

  it('starts the join once a paused conversion has finished its video', () => {
    convert();
    join();
    t.manager.pause('video');
    expect(t.phase('video')).toBe('pausing');
    expect(waiting('video-join')).toBe(WAIT_FOR_CONVERT);

    finishEncode();
    expect(t.phase('video')).toBe('paused');
    expect(encodes()).toEqual(['join']);
    // Paused rows wait for Resume, not for the join.
    expect(detail('b.mp4')).toBeUndefined();
    expect(waiting('video')).toBeUndefined();

    t.manager.resume('video');
    expect(t.phase('video')).toBe('running');
    expect(detail('b.mp4')).toBe(WAIT_FOR_JOIN);
    finishEncode();
    expect(encodes()).toEqual(['b.mp4']);
    expect(detail('b.mp4')).toBeUndefined();
  });

  it('pausing a waiting conversion clears its wait and gives up its turn', () => {
    join();
    convert();
    t.manager.pause('video');
    expect(t.phase('video')).toBe('paused');
    expect(detail('a.mp4')).toBeUndefined();
    expect(waiting('video')).toBeUndefined();

    finishEncode(); // the join
    expect(encodes()).toEqual([]);
    t.manager.resume('video');
    expect(encodes()).toEqual(['a.mp4']);
  });

  it('cancelling a waiting join removes its wait, and the conversion carries on', () => {
    convert();
    join();
    t.manager.cancel('video-join');
    expect(t.phase('video-join')).toBe('idle');
    expect(waiting('video-join')).toBeUndefined();

    finishEncode();
    expect(encodes()).toEqual(['b.mp4']);
    expect(t.statuses()).toMatchObject({ 'x.mov': 'queued', 'y.mov': 'queued' });
    expect(detail('b.mp4')).toBeUndefined();
  });

  it('cancelling a waiting conversion clears its row', () => {
    join();
    convert();
    expect(detail('a.mp4')).toBe(WAIT_FOR_JOIN);
    t.manager.cancel('video');
    expect(detail('a.mp4')).toBeUndefined();
    expect(waiting('video')).toBeUndefined();
    finishEncode();
    expect(encodes()).toEqual([]);
  });

  it('starts the join only once a cancelled video has really stopped', () => {
    convert();
    join();
    t.manager.cancel('video');
    // The aborted encode still uses the processor until it has stopped.
    expect(t.runner.inFlight.find((entry) => isEncode(entry.task))?.aborted).toBe(true);
    expect(waiting('video-join')).toBe(WAIT_FOR_CONVERT);

    finishEncode(CANCELLED);
    expect(encodes()).toEqual(['join']);
    expect(waiting('video-join')).toBeUndefined();
    expect(t.statuses()).toMatchObject({ 'a.mp4': 'queued', 'b.mp4': 'queued' });
    expect(detail('a.mp4')).toBeUndefined();
  });

  it('removing every clip of a waiting join ends its wait', () => {
    convert();
    join();
    t.manager.remove('video-join', [t.byName('x.mov').id, t.byName('y.mov').id]);
    expect(t.phase('video-join')).toBe('idle');
    expect(waiting('video-join')).toBeUndefined();
    finishEncode();
    expect(encodes()).toEqual(['b.mp4']);
  });

  it('carries on converting when the join it gave way to cannot be named', () => {
    convert();
    // The joined file exists and must not be replaced: the join stops when its turn comes.
    t.disk.add(win('C:\\in\\output\\joined.mp4'));
    join({ collision: 'skip' });
    expect(waiting('video-join')).toBe(WAIT_FOR_CONVERT);

    finishEncode();
    expect(t.batches.get('video-join')).toMatchObject({ phase: 'idle' });
    expect(t.batches.get('video-join')?.error).toBeTruthy();
    expect(waiting('video-join')).toBeUndefined();
    expect(encodes()).toEqual(['b.mp4']);
  });

  it('leaves other tools their workers', async () => {
    t.runner.size = 4;
    await t.manager.addInputs('images', files('p.jpg', 'q.jpg', 'r.jpg', 's.jpg'), []);
    convert();
    join();
    t.start();
    const images = () => t.runner.inFlight.filter((entry) => entry.task.toolId === 'images');
    expect(encodes()).toEqual(['a.mp4']);
    expect(images()).toHaveLength(3);
    expect(waiting('images')).toBeUndefined();

    t.runner.finish(done(), (task) => task.toolId === 'images');
    expect(images()).toHaveLength(3);
    expect(t.statuses()['s.jpg']).toBe('processing');
    expect(['p.jpg', 'q.jpg', 'r.jpg', 's.jpg'].map(detail)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(encodes()).toEqual(['a.mp4']);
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

describe('archives', () => {
  it('zips any kind of file, keeping the folders they were found in', async () => {
    const [notes, tool, bare] = files('Trip\\notes.txt', 'setup.exe', 'README');
    t.relDirs.set(notes!, 'Trip');
    const result = await t.manager.addInputs('archive-create', [notes!, tool!, bare!], []);
    expect(result).toMatchObject({ added: 3, unsupported: 0 });

    const options = { ...archiveCreateManifest.defaults, fileName: 'backup' };
    expect(t.manager.start('archive-create', options, DEFAULT_OUTPUT_RULES)).toEqual({ ok: true });
    const task = t.runner.inFlight[0]!.task;
    expect(task).toMatchObject({
      kind: 'aggregate',
      outputPath: 'C:\\in\\Trip\\output\\backup.zip',
    });
    expect(task.kind === 'aggregate' && task.inputs.map((i) => [i.inputPath, i.relDir])).toEqual([
      [notes, 'Trip'],
      [tool, ''],
      [bare, ''],
    ]);
  });

  it('shows on its own row why a file has another name in the ZIP', async () => {
    // Two folders: the same name in one folder is the same file on Windows.
    await t.manager.addInputs('archive-create', files('x\\a.txt', 'y\\A.TXT'), []);
    t.manager.start('archive-create', archiveCreateManifest.defaults, DEFAULT_OUTPUT_RULES);
    const second = t.byName('A.TXT');
    t.runner.finish({
      status: 'done',
      outputBytes: 10,
      notes: [{ jobId: second.id, detail: 'Numbered.' }],
    });
    expect(t.byName('A.TXT')).toMatchObject({ status: 'done', detail: 'Numbered.' });
    expect(t.byName('a.txt').detail).toBeUndefined();
  });

  it('unpacks a compressed tar into a folder named without both extensions', async () => {
    await t.manager.addInputs('archive-extract', files('photos.tar.gz', 'notes.txt'), []);
    expect(t.statuses()).toEqual({ 'photos.tar.gz': 'queued' });
    expect(t.manager.start('archive-extract', {}, DEFAULT_OUTPUT_RULES)).toEqual({ ok: true });
    expect(t.runner.inFlight[0]!.task).toMatchObject({
      kind: 'single',
      outputPath: 'C:\\in\\output\\photos',
    });
  });
});

describe('a file or a folder as the output', () => {
  const options = pdfToImagesManifest.defaults;

  it('keeps both names free, and records the folder only when that was written', async () => {
    await t.manager.addInputs('pdf-to-images', files('one.pdf', 'many.pdf'), []);
    t.disk.add(win('C:\\in\\output\\many'));
    expect(t.manager.start('pdf-to-images', options, DEFAULT_OUTPUT_RULES)).toEqual({ ok: true });
    // A folder already named like the second output pushes it to a number.
    expect(t.runner.inFlight.map((entry) => entry.task.outputPath)).toEqual([
      'C:\\in\\output\\one.png',
      'C:\\in\\output\\many (1).png',
    ]);

    t.runner.finish({ status: 'done', outputBytes: 10 });
    t.runner.finish({ status: 'done', outputBytes: 30, outputPath: 'C:\\in\\output\\many (1)' });
    expect(t.byName('one.pdf').outputPath).toBe('C:\\in\\output\\one.png');
    expect(t.byName('many.pdf').outputPath).toBe('C:\\in\\output\\many (1)');
  });

  it('ignores any other path a worker sends back', async () => {
    await t.manager.addInputs('pdf-to-images', files('a.pdf'), []);
    t.manager.start('pdf-to-images', options, DEFAULT_OUTPUT_RULES);
    t.runner.finish({ status: 'done', outputBytes: 10, outputPath: 'C:\\Windows' });
    expect(t.byName('a.pdf').outputPath).toBe('C:\\in\\output\\a.png');
  });

  it('frees both names, and removes the partial, when a run fails', async () => {
    // Two files of one name, sent to one folder, one at a time.
    await t.manager.addInputs('pdf-to-images', files('x\\a.pdf', 'y\\a.pdf'), []);
    t.runner.size = 1;
    const rules = { ...DEFAULT_OUTPUT_RULES, mode: 'folder', folder: 'D:\\out' } as const;
    t.manager.start('pdf-to-images', options, rules);
    expect(t.runner.inFlight[0]!.task.outputPath).toBe('D:\\out\\a.png');
    t.runner.finish({ status: 'failed', code: 'read-error', detail: 'Damaged.' });
    expect(t.removed).toEqual([partialPathFor('D:\\out\\a.png')]);
    expect(t.runner.inFlight[0]!.task.outputPath).toBe('D:\\out\\a.png');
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
