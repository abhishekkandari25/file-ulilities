import { FolderOpen, Pause, Play, Square } from 'lucide-react';
import { useMemo } from 'react';
import { formatBytes, formatReduction } from '@shared/format';
import type { OutputRules } from '@shared/output-rules';
import type { AnyToolManifest } from '@shared/tools';
import { computeStats, useQueueStore } from '../store/queue';
import { Button } from './ui';

interface BatchBarProps {
  tool: AnyToolManifest;
  options: unknown;
  rules: OutputRules;
  startLabel: string;
  onMessage(message: string | null): void;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Summary of the queue on the left, batch controls on the right. */
export function BatchBar({ tool, options, rules, startLabel, onMessage }: BatchBarProps) {
  const queue = useQueueStore((state) => state.tools[tool.id]);
  const stats = useMemo(() => computeStats(queue), [queue]);
  const { phase, result, error } = queue.batch;
  const { api } = window;
  const aggregate = tool.mode === 'aggregate';
  const finished = stats.done + stats.skipped + stats.failed;
  const active = phase !== 'idle';
  // One output from the whole list: finished rows are combined again, so the
  // list can be re-ordered or added to and the output re-made.
  const startable = aggregate ? stats.queued + stats.done : stats.queued;
  // Options that are valid but would change nothing: say why instead of running.
  const problem = useMemo(() => tool.validate?.(options) ?? null, [tool, options]);

  const start = async (): Promise<void> => {
    onMessage(null);
    const response = await api.batch.start(tool.id, options, rules);
    if (!response.ok) onMessage(response.error);
  };

  const parts: string[] = [];
  if (stats.total > 0) {
    parts.push(`${stats.total} ${stats.total === 1 ? 'file' : 'files'}`);
    if (stats.done > 0) parts.push(`${stats.done} done`);
    if (stats.skipped > 0) parts.push(`${stats.skipped} skipped`);
    if (stats.failed > 0) parts.push(`${stats.failed} failed`);
    if (stats.bytesBefore > 0) {
      const saved = stats.bytesBefore - stats.bytesAfter;
      parts.push(
        saved >= 0
          ? `saved ${formatBytes(saved)} (${formatReduction(stats.bytesBefore, stats.bytesAfter)})`
          : `grew by ${formatBytes(-saved)}`,
      );
    }
  }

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
          <div className="truncate text-[13px] text-muted">
            {phase === 'pausing'
              ? `Pausing… ${stats.processing} still finishing`
              : phase === 'paused'
                ? `Paused · ${stats.queued} waiting`
                : parts.length > 0
                  ? parts.join(' · ')
                  : 'Queue is empty'}
          </div>
          {aggregate && result && (
            <div className="mt-0.5 flex items-center gap-2 text-[13px]">
              <span className="truncate font-medium" title={result.outputPath}>
                {fileName(result.outputPath)}
              </span>
              <span className="tabular-nums text-muted">{formatBytes(result.outputBytes)}</span>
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
          {problem && !active && startable > 0 && (
            <div className="mt-0.5 truncate text-[13px] text-warn">{problem}</div>
          )}
        </div>

        <Button
          variant="ghost"
          disabled={active || stats.done + stats.skipped === 0}
          onClick={() => void api.queue.clearCompleted(tool.id)}
        >
          Clear completed
        </Button>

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
            disabled={startable === 0 || problem !== null}
            onClick={() => void start()}
          >
            {startLabel}
          </Button>
        )}
      </div>
    </footer>
  );
}
