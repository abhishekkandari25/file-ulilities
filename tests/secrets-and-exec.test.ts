import { describe, expect, it } from 'vitest';
import type { AddonPrograms } from '@shared/addons';
import { CANCELLED, type EngineTask, type Outcome } from '@shared/engine-protocol';
import { DEFAULT_OUTPUT_RULES } from '@shared/output-rules';
import { candidatePasswords, MAX_SECRET_LENGTH, MAX_SECRETS } from '@shared/secrets';
import { TOOLS, type ToolId } from '@shared/tools';
import { AbortError } from '../src/engine/lib/errors';
import { exec } from '../src/engine/lib/exec';
import { Args } from '../src/main/ipc/schemas';
import { JobManager, type Activity } from '../src/main/jobs/job-manager';
import type { TaskEvents, TaskRunner } from '../src/main/jobs/task-runner';
import { SecretVault } from '../src/main/secrets';

// The session-password path end to end, short of the engines themselves:
// vault → job manager → task, plus the helper that runs command-line engines.

const secretTools = (Object.keys(TOOLS) as ToolId[]).filter((id) => TOOLS[id].usesSecrets);

describe('candidatePasswords', () => {
  it('tries exactly what was typed, never a variation of it', () => {
    expect(candidatePasswords(['hunter2', ' spaced ', 'in side'])).toEqual([
      'hunter2',
      ' spaced ',
      'in side',
    ]);
  });

  it('drops only what cannot be part of a password: pasted line breaks, blanks, repeats', () => {
    expect(candidatePasswords(['pasted\r\n', 'a', 'a', '', '\n', 'b'])).toEqual([
      'pasted',
      'a',
      'b',
    ]);
    expect(candidatePasswords([])).toEqual([]);
  });
});

describe('SecretVault', () => {
  it('holds the list last given, in order', () => {
    const vault = new SecretVault();
    expect(vault.set('unlock', ['first', 'second'])).toBe(2);
    expect(vault.list('unlock')).toEqual(['first', 'second']);
    expect(vault.set('unlock', ['only'])).toBe(1);
    expect(vault.list('unlock')).toEqual(['only']);
  });

  it('keeps a password exactly as given, spaces included', () => {
    const vault = new SecretVault();
    vault.set('unlock', ['  spaced out  ']);
    expect(vault.list('unlock')).toEqual(['  spaced out  ']);
  });

  it('drops blanks and over-long values, and stops at the cap', () => {
    const vault = new SecretVault();
    const many = Array.from({ length: MAX_SECRETS + 5 }, (_, i) => `p${i}`);
    expect(vault.set('unlock', ['', 'x'.repeat(MAX_SECRET_LENGTH + 1), ...many])).toBe(MAX_SECRETS);
    expect(vault.list('unlock')[0]).toBe('p0');
  });

  it('forgets everything on clear, including a list already handed out', () => {
    const vault = new SecretVault();
    vault.set('unlock', ['secret']);
    const handedOut = vault.list('unlock');
    vault.clear('unlock');
    expect(vault.list('unlock')).toEqual([]);
    expect(handedOut).toEqual([]);
    vault.set('unlock', ['again']);
    vault.clearAll();
    expect(vault.list('unlock')).toEqual([]);
  });

  it('replacing the list also empties the one handed out before', () => {
    const vault = new SecretVault();
    vault.set('unlock', ['old']);
    const handedOut = vault.list('unlock');
    vault.set('unlock', ['new']);
    expect(handedOut).toEqual([]);
  });

  it('takes nothing for a tool that has no passwords', () => {
    const vault = new SecretVault();
    expect(vault.set('images', ['secret'])).toBe(0);
    expect(vault.list('images')).toEqual([]);
  });
});

describe('IPC schema for passwords', () => {
  it('accepts a list for a known tool and nothing else', () => {
    expect(Args.secretsSet.safeParse(['unlock', ['pw', 'another']]).success).toBe(true);
    expect(Args.secretsSet.safeParse(['unlock', []]).success).toBe(true);
    expect(Args.secretsSet.safeParse(['nope', ['pw']]).success).toBe(false);
    expect(Args.secretsSet.safeParse(['unlock', 'pw']).success).toBe(false);
    expect(Args.secretsSet.safeParse(['unlock', [42]]).success).toBe(false);
    const tooMany = Array.from({ length: MAX_SECRETS + 1 }, (_, i) => `p${i}`);
    expect(Args.secretsSet.safeParse(['unlock', tooMany]).success).toBe(false);
  });

  it('lets a batch be started with or without a run tag', () => {
    expect(Args.batchStart.safeParse(['unlock', {}, DEFAULT_OUTPUT_RULES]).success).toBe(true);
    expect(Args.batchStart.safeParse(['unlock', {}, DEFAULT_OUTPUT_RULES, 'pw:3']).success).toBe(
      true,
    );
    expect(Args.batchStart.safeParse(['unlock', {}, DEFAULT_OUTPUT_RULES, 7]).success).toBe(false);
  });
});

class RecordingRunner implements TaskRunner {
  size = 2;
  tasks: Array<{ task: EngineTask; events: TaskEvents }> = [];
  get busy(): number {
    return this.tasks.length;
  }
  run(task: EngineTask, events: TaskEvents) {
    this.tasks.push({ task, events });
    return { abort: () => undefined };
  }
  finish(outcome: Outcome): void {
    this.tasks.shift()!.events.onResult(outcome);
  }
  shutdown(): void {
    this.tasks = [];
  }
}

function manager(secrets: Partial<Record<ToolId, string[]>> = {}, installed: AddonPrograms = {}) {
  const runner = new RecordingRunner();
  const activity: Activity[] = [];
  let id = 0;
  const jobs = new JobManager({
    runner,
    expand: async (paths) => ({
      files: paths.map((path) => ({ path, size: 10, relDir: '' })),
      unsupported: 0,
      truncated: false,
      skippedFolders: 0,
    }),
    exists: () => false,
    isDirectory: () => false,
    removeFile: async () => undefined,
    onJobs: () => undefined,
    onBatch: () => undefined,
    newId: () => `id-${(id += 1)}`,
    platform: 'win32',
    flushMs: 0,
    secretsFor: (toolId) => secrets[toolId] ?? [],
    programsOf: (id) => installed[id] ?? null,
    onActivity: (a) => activity.push(a),
  });
  return { jobs, runner, activity };
}

describe('JobManager and session passwords', () => {
  it('gives no passwords to a tool that does not take them', async () => {
    const { jobs, runner } = manager({ images: ['should-never-travel'] });
    await jobs.addInputs('images', ['C:\\in\\a.jpg'], []);
    jobs.start('images', TOOLS.images.defaults, DEFAULT_OUTPUT_RULES);
    expect(runner.tasks[0]!.task.secrets).toBeUndefined();
    expect(JSON.stringify(runner.tasks[0]!.task)).not.toContain('should-never-travel');
  });

  it.skipIf(secretTools.length === 0)(
    'hands a tool that takes passwords the list as it stands when each file starts',
    async () => {
      const tool = secretTools[0]!;
      const list = ['first'];
      const { jobs, runner } = manager({ [tool]: list });
      const ext = TOOLS[tool].accepts[0]!;
      await jobs.addInputs(tool, [`C:\\in\\a${ext}`, `C:\\in\\b${ext}`, `C:\\in\\c${ext}`], []);
      jobs.start(tool, TOOLS[tool].defaults, DEFAULT_OUTPUT_RULES);
      expect(runner.tasks.map((t) => t.task.secrets)).toEqual([['first'], ['first']]);

      // A password added mid-batch applies to files that start afterwards…
      list.push('second');
      runner.finish({ status: 'done', outputBytes: 1 });
      expect(runner.tasks.at(-1)!.task.secrets).toEqual(['first', 'second']);
      // …and a task holds its own copy, so clearing the vault cannot change a running one.
      list.length = 0;
      expect(runner.tasks.at(-1)!.task.secrets).toEqual(['first', 'second']);
    },
  );
});

describe('JobManager and add-ons', () => {
  const sevenZip = { '7z': 'C:\\addons\\7zip\\7z.exe' };

  it('tells a tool where its add-on is, and no other tool', async () => {
    const installed = { '7zip': sevenZip, ffmpeg: { ffmpeg: 'C:\\addons\\ffmpeg.exe' } };
    const unlocking = manager({}, installed);
    await unlocking.jobs.addInputs('unlock', ['C:\\in\\a.rar'], []);
    unlocking.jobs.start('unlock', TOOLS.unlock.defaults, DEFAULT_OUTPUT_RULES);
    // Only the add-on this tool uses, though another is installed.
    expect(unlocking.runner.tasks[0]!.task.addons).toEqual({ '7zip': sevenZip });

    const images = manager({}, installed);
    await images.jobs.addInputs('images', ['C:\\in\\a.jpg'], []);
    images.jobs.start('images', TOOLS.images.defaults, DEFAULT_OUTPUT_RULES);
    expect(images.runner.tasks[0]!.task.addons).toBeUndefined();
    expect(JSON.stringify(images.runner.tasks[0]!.task)).not.toContain('addons');
  });

  it('looks the add-on up as each file starts, so one installed mid-batch is used', async () => {
    const installed: AddonPrograms = {};
    const { jobs, runner } = manager({}, installed);
    await jobs.addInputs('unlock', ['C:\\in\\a.7z', 'C:\\in\\b.7z', 'C:\\in\\c.7z'], []);
    jobs.start('unlock', TOOLS.unlock.defaults, DEFAULT_OUTPUT_RULES);
    expect(runner.tasks.map((t) => t.task.addons)).toEqual([{}, {}]);

    installed['7zip'] = sevenZip;
    runner.finish({ status: 'failed', code: 'addon-missing', detail: 'x' });
    expect(runner.tasks.at(-1)!.task.addons).toEqual({ '7zip': sevenZip });
  });

  it('plans the copy of a RAR as a ZIP', async () => {
    const { jobs, runner } = manager({}, { '7zip': sevenZip });
    await jobs.addInputs('unlock', ['C:\\in\\a.rar', 'C:\\in\\b.7z'], []);
    jobs.start('unlock', TOOLS.unlock.defaults, DEFAULT_OUTPUT_RULES);
    const outputs = runner.tasks.map((t) => (t.task.kind === 'single' ? t.task.outputPath : ''));
    expect(outputs[0]).toMatch(/a[^\\]*\.zip$/);
    expect(outputs[1]).toMatch(/b[^\\]*\.7z$/);
  });
});

describe('JobManager extras', () => {
  it('retries every failed item at once and leaves the rest alone', async () => {
    const { jobs, runner } = manager();
    await jobs.addInputs('images', ['C:\\in\\a.jpg', 'C:\\in\\b.jpg', 'C:\\in\\c.jpg'], []);
    jobs.start('images', TOOLS.images.defaults, DEFAULT_OUTPUT_RULES);
    runner.finish({ status: 'failed', code: 'error', detail: 'x' });
    runner.finish({ status: 'done', outputBytes: 5 });
    runner.finish({ status: 'skipped', code: 'not-smaller', detail: 'y' });

    jobs.retryFailed('images');
    const statuses = jobs.snapshot().images.jobs.map((job) => [job.name, job.status]);
    expect(statuses).toEqual([
      ['a.jpg', 'queued'],
      ['b.jpg', 'done'],
      ['c.jpg', 'skipped'],
    ]);
  });

  it('reports overall activity for the taskbar and goes quiet when done', async () => {
    const { jobs, runner, activity } = manager();
    await jobs.addInputs('images', ['C:\\in\\a.jpg', 'C:\\in\\b.jpg'], []);
    expect(activity).toEqual([]);

    jobs.start('images', TOOLS.images.defaults, DEFAULT_OUTPUT_RULES);
    expect(activity.at(-1)).toEqual({ active: true, total: 2, finished: 0 });
    runner.finish({ status: 'done', outputBytes: 5 });
    expect(activity.at(-1)).toEqual({ active: true, total: 2, finished: 1 });
    runner.finish(CANCELLED);
    expect(activity.at(-1)).toEqual({ active: false, total: 0, finished: 0 });
    // Nothing is repeated when nothing changed.
    const signatures = activity.map((a) => `${a.active}:${a.finished}/${a.total}`);
    expect(new Set(signatures).size).toBe(signatures.length);
  });
});

describe('exec', () => {
  const node = process.execPath;

  it('returns the exit code and output without throwing on failure', async () => {
    const result = await exec(node, [
      '-e',
      'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)',
    ]);
    expect(result).toEqual({ code: 3, stdout: 'out', stderr: 'err' });
  });

  it('passes arguments verbatim, with no shell in between', async () => {
    const awkward = ['a b', '"quoted"', '$HOME', '%PATH%', '&& echo hi', 'ünïcödé 密码'];
    const result = await exec(node, [
      '-e',
      'console.log(JSON.stringify(process.argv.slice(1)))',
      ...awkward,
    ]);
    expect(JSON.parse(result.stdout)).toEqual(awkward);
  });

  it('delivers standard input exactly, which is how secrets travel', async () => {
    const secret = 'pässwörd "with" spaces\n@leading & 密码';
    const result = await exec(
      node,
      ['-e', 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write(d))'],
      { stdin: secret },
    );
    expect(result.stdout).toBe(secret);
  });

  it('kills the child and rejects when aborted', async () => {
    const controller = new AbortController();
    const seen: Array<[number, boolean]> = [];
    const running = exec(node, ['-e', 'setInterval(() => {}, 1000)'], {
      signal: controller.signal,
      onChild: (pid, alive) => seen.push([pid, alive]),
    });
    setTimeout(() => controller.abort(), 150);
    await expect(running).rejects.toBeInstanceOf(AbortError);
    // The parent was told when the child started and when it ended.
    expect(seen.map(([, alive]) => alive)).toEqual([true, false]);
    expect(seen[0]![0]).toBe(seen[1]![0]);
  });

  it('rejects at once if already aborted, without starting anything', async () => {
    const controller = new AbortController();
    controller.abort();
    let started = false;
    await expect(
      exec(node, ['-e', '0'], { signal: controller.signal, onChild: () => (started = true) }),
    ).rejects.toBeInstanceOf(AbortError);
    expect(started).toBe(false);
  });

  it('rejects with the system error when the program does not exist', async () => {
    await expect(exec('definitely-not-a-real-program-xyz', [])).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('caps what it keeps of a noisy child', async () => {
    const result = await exec(node, ['-e', 'process.stdout.write("x".repeat(100000))'], {
      maxOutputBytes: 1000,
    });
    expect(result.stdout.length).toBe(1000);
    expect(result.code).toBe(0);
  });
});
