import { ExternalLink, FolderOpen, Pause, Play, Square } from 'lucide-react';
import { useEffect, useMemo, type RefObject } from 'react';
import { formatBytes, formatReduction } from '@shared/format';
import type { OutputRules } from '@shared/output-rules';
import type { AnyToolManifest } from '@shared/tools';
import { computeStats, useQueueStore, type QueueStats } from '../store/queue';
import { lookOf } from '../tools/look';
import { plural, type BatchSituation, type NextStep, type RunPlan } from './batch';
import { startFailure } from './start-failure';
import { Button, cx } from './ui';

interface BatchBarProps {
  tool: AnyToolManifest;
  options: unknown;
  rules: OutputRules;
  /** The main button's words; given how many rows it would process. */
  startLabel: string | ((situation: BatchSituation) => string);
  plan?: RunPlan;
  /** The tool's advice for the current situation, if it has any. */
  nextStep?(situation: BatchSituation): NextStep | null;
  /** Whether sizes before and after mean anything for this tool. */
  showSizes: boolean;
  /** Lets the options panel start the batch, e.g. on Enter in a field. */
  startRef: RefObject<() => void>;
  onMessage(message: string | null): void;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

const STATUS_ORDER = { done: 0, skipped: 1, failed: 2, queued: 3, processing: 3 } as const;

/** "5 files · 3 unlocked · 2 wrong password", in the tool's own words. */
function summarise(stats: QueueStats, showSizes: boolean): string[] {
  if (stats.total === 0) return [];
  const parts = [plural(stats.total, 'file')];
  const words = new Map<string, number>();
  const groups = [...stats.outcomes].sort(
    (a, b) => STATUS_ORDER[a.sample.status] - STATUS_ORDER[b.sample.status],
  );
  for (const { sample, count } of groups) {
    const word = lookOf(sample).label.toLowerCase();
    words.set(word, (words.get(word) ?? 0) + count);
  }
  for (const [word, count] of words) parts.push(`${count} ${word}`);
  if (showSizes && stats.bytesBefore > 0) {
    const saved = stats.bytesBefore - stats.bytesAfter;
    parts.push(
      saved >= 0
        ? `saved ${formatBytes(saved)} (${formatReduction(stats.bytesBefore, stats.bytesAfter)})`
        : `grew by ${formatBytes(-saved)}`,
    );
  }
  return parts;
}

/**
 * Summary of the queue and what to do next on the left; the batch controls,
 * ending in the one main button, on the right.
 */
export function BatchBar({
  tool,
  options,
  rules,
  startLabel,
  plan,
  nextStep,
  showSizes,
  startRef,
  onMessage,
}: BatchBarProps) {
  const queue = useQueueStore((state) => state.tools[tool.id]);
  const stats = useMemo(() => computeStats(queue), [queue]);
  const { phase, result, error, waiting: heldBack } = queue.batch;
  const { api } = window;
  const aggregate = tool.mode === 'aggregate';
  const finished = stats.done + stats.skipped + stats.failed;
  const active = phase !== 'idle';

  // Finished rows that the settings as they are now could change the result of.
  const retryable = plan?.retryable;
  const retryIds = useMemo(() => {
    if (!retryable) return [];
    const ids: string[] = [];
    for (const id of queue.order) {
      const job = queue.jobs[id];
      if (job && (job.status === 'failed' || job.status === 'skipped') && retryable(job)) {
        ids.push(id);
      }
    }
    return ids;
  }, [queue, retryable]);

  // One output from the whole list: finished rows are combined again, so the
  // list can be re-ordered or added to and the output re-made.
  const waiting = aggregate ? stats.queued + stats.done : stats.queued;
  const situation: BatchSituation = {
    stats,
    active,
    startable: waiting + retryIds.length,
    retrying: retryIds.length,
  };
  // Options that are valid but would change nothing, or that the tool cannot
  // carry out on this computer: say why instead of running.
  const blocker = plan?.blocker ?? null;
  const problem = useMemo(() => tool.validate?.(options) ?? blocker, [tool, options, blocker]);
  const canStart = phase === 'idle' && situation.startable > 0 && problem === null;

  const start = async (): Promise<void> => {
    if (!canStart) return;
    onMessage(null);
    try {
      await plan?.prepare?.();
      if (retryIds.length > 0) await api.queue.retry(tool.id, retryIds);
      const response = await api.batch.start(tool.id, options, rules, plan?.tag);
      if (!response.ok) onMessage(response.error);
    } catch (error) {
      // Otherwise the click would seem to do nothing at all.
      onMessage(startFailure(error));
    }
  };
  // Always the latest closure, so a caller never starts with stale options.
  useEffect(() => {
    startRef.current = () => void start();
  });

  const summary = summarise(stats, showSizes);
  const advice = error || (problem && situation.startable > 0) ? null : nextStep?.(situation);
  const label = typeof startLabel === 'function' ? startLabel(situation) : startLabel;
  const doneId = !aggregate && !active ? stats.firstDoneId : undefined;

  return (
    <footer className="shrink-0 border-t border-line bg-panel">
      <div className="h-0.5 bg-sunken" aria-hidden>
        {active && stats.total > 0 && (
          <div
            className="h-full bg-accent transition-[width]"
            style={{ width: `${(finished / stats.total) * 100}%` }}
          />
        )}
      </div>
      <div className="flex items-center gap-3 px-4 py-2.5">
        <div className="min-w-0 flex-1" aria-live="polite">
          <div className="truncate text-[13px] text-muted" data-testid="summary">
            {phase === 'pausing'
              ? `Pausing… ${stats.processing} still finishing`
              : phase === 'paused'
                ? `Paused · ${stats.queued} waiting`
                : summary.length > 0
                  ? summary.join(' · ')
                  : 'Nothing added yet'}
          </div>
          {aggregate && result && (
            <div className="mt-0.5 flex items-center gap-2 text-[13px]">
              <span className="truncate font-medium" title={result.outputPath}>
                {fileName(result.outputPath)}
              </span>
              <span className="tabular-nums text-muted">{formatBytes(result.outputBytes)}</span>
              {result.detail && (
                <span
                  data-testid="result-detail"
                  className="min-w-0 truncate text-muted"
                  title={result.detail}
                >
                  {result.detail}
                </span>
              )}
              <Button
                variant="ghost"
                className="h-6 px-2"
                icon={<FolderOpen size={13} />}
                onClick={() => void api.output.revealResult(tool.id)}
              >
                Show in folder
              </Button>
            </div>
          )}
          {error && <div className="mt-0.5 truncate text-[13px] text-bad">{error}</div>}
          {/* Another tool holds a slot this one shares (a video encode). */}
          {heldBack && (
            <div
              data-testid="slot-wait"
              title={heldBack}
              className="mt-0.5 truncate text-[13px] text-fg"
            >
              {heldBack}
            </div>
          )}
          {problem && !active && situation.startable > 0 && (
            <div className="mt-0.5 truncate text-[13px] text-warn">{problem}</div>
          )}
          {advice && (
            <div
              data-testid="next-step"
              title={advice.text}
              className={cx(
                // The one instruction on the screen: allowed a second line, never cut short.
                'mt-0.5 line-clamp-2 text-[13px] leading-snug',
                advice.tone === 'warn' ? 'font-medium text-warn' : 'text-fg',
              )}
            >
              {advice.text}
            </div>
          )}
        </div>

        <Button
          variant="ghost"
          disabled={active || stats.done + stats.skipped === 0}
          onClick={() => void api.queue.clearCompleted(tool.id)}
        >
          Clear completed
        </Button>

        {doneId && stats.done === 1 && (
          <Button
            icon={<ExternalLink size={13} />}
            title="Open the finished file"
            onClick={() => void api.output.open(tool.id, doneId)}
          >
            Open
          </Button>
        )}
        {doneId && (
          <Button
            icon={<FolderOpen size={14} />}
            onClick={() => void api.output.reveal(tool.id, doneId)}
          >
            Show in folder
          </Button>
        )}

        {active && (
          <Button
            variant="danger"
            icon={<Square size={13} />}
            onClick={() => void api.batch.cancel(tool.id)}
          >
            Cancel
          </Button>
        )}

        {phase === 'running' && !aggregate && (
          <Button icon={<Pause size={14} />} onClick={() => void api.batch.pause(tool.id)}>
            Pause
          </Button>
        )}

        {(phase === 'paused' || phase === 'pausing') && (
          <Button
            variant="primary"
            icon={<Play size={14} />}
            onClick={() => void api.batch.resume(tool.id)}
          >
            Resume
          </Button>
        )}

        {phase === 'idle' && (
          <Button
            variant="primary"
            icon={<Play size={14} />}
            data-tour="start"
            disabled={!canStart}
            onClick={() => void start()}
          >
            {label}
          </Button>
        )}
      </div>
    </footer>
  );
}
