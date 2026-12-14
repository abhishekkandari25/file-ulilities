import {
  ArrowDownAZ,
  ArrowDownUp,
  ArrowDownZA,
  FilePlus,
  FolderPlus,
  Trash2,
  Upload,
} from 'lucide-react';
import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { AddResult } from '@shared/jobs';
import type { AnyToolManifest } from '@shared/tools';
import { useQueueStore } from '../store/queue';
import { useOutputRules } from '../store/settings';
import {
  plural,
  type BatchControls,
  type BatchSituation,
  type NextStep,
  type RunPlan,
} from './batch';
import { BatchBar } from './BatchBar';
import { OutputRulesBar } from './OutputRulesBar';
import { QueueTable } from './QueueTable';
import { Button, cx, IconButton } from './ui';

interface ToolWorkspaceProps {
  tool: AnyToolManifest;
  /**
   * The tool's own presets and options. Given as a function, it also receives
   * the means to start the batch (for Enter in a field).
   */
  optionsPanel: ReactNode | ((batch: BatchControls) => ReactNode);
  options: unknown;
  /** The main button's words, fixed or depending on what it would process. */
  startLabel: string | ((situation: BatchSituation) => string);
  /** What to drop, e.g. "images or folders". */
  dropHint: string;
  /** The kinds of file the tool takes, in plain words, for the empty state. */
  kinds?: string;
  /** Re-tries and run tags; see `RunPlan`. */
  plan?: RunPlan;
  /** The sentence beside the main button that says what to do next. */
  nextStep?(situation: BatchSituation): NextStep | null;
  /** False where the size of the output is beside the point (an unlocked copy). */
  showSizes?: boolean;
  /** Heading of an aggregate list's position column; "Page" by default. */
  orderLabel?: string;
}

interface Notice {
  text: string;
  /** `warn`: something the user expected to happen did not. */
  tone: 'info' | 'warn';
}

/** Says what an add did, and when it did nothing, why. */
export function describeAdd(result: AddResult): Notice {
  const left = `${plural(result.skippedFolders, 'output folder')} left out (add it directly to include it)`;

  if (result.added === 0) {
    const reasons: string[] = [];
    if (result.duplicates > 0)
      reasons.push(`${plural(result.duplicates, 'file')} already in the list`);
    if (result.unsupported > 0)
      reasons.push(`${plural(result.unsupported, 'file')} of a type this tool cannot read`);
    if (result.skippedFolders > 0) reasons.push(left);
    return {
      tone: 'warn',
      text:
        reasons.length > 0
          ? `Nothing added: ${reasons.join(', ')}.`
          : 'Nothing added: no supported files were found there.',
    };
  }

  const parts = [`Added ${plural(result.added, 'file')}`];
  if (result.duplicates > 0) parts.push(`${result.duplicates} already in the list`);
  if (result.unsupported > 0) parts.push(`${result.unsupported} not supported`);
  if (result.skippedFolders > 0) parts.push(left);
  if (result.truncated) parts.push('stopped at the file limit');
  return { tone: 'info', text: parts.join(' · ') };
}

/**
 * The workspace every tool shares: drop target, options, output rules, queue
 * and batch bar. A tool supplies only its manifest and its options panel.
 */
export function ToolWorkspace({
  tool,
  optionsPanel,
  options,
  startLabel,
  dropHint,
  kinds,
  plan,
  nextStep,
  showSizes = true,
  orderLabel,
}: ToolWorkspaceProps) {
  const count = useQueueStore((state) => state.tools[tool.id].order.length);
  const phase = useQueueStore((state) => state.tools[tool.id].batch.phase);
  const [rules] = useOutputRules();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dragging, setDragging] = useState(false);
  // dragenter/dragleave fire for every child element; count them to know when
  // the pointer has really left.
  const dragDepth = useRef(0);
  // Filled in by the batch bar, which knows whether there is anything to start.
  const startRef = useRef<() => void>(() => undefined);
  const controls = useMemo<BatchControls>(() => ({ start: () => startRef.current() }), []);
  const { api } = window;
  const idle = phase === 'idle';
  // Order only matters, and can only be changed, where it decides the output.
  const sortable = tool.mode === 'aggregate';

  const report = (result: AddResult | null): void => {
    if (result) setNotice(describeAdd(result));
  };

  // Only files coming from outside the window; dragging a queue row is not one.
  const hasFiles = (event: DragEvent): boolean => event.dataTransfer.types.includes('Files');

  const onDrop = async (event: DragEvent): Promise<void> => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => api.pathForFile(file))
      .filter((path) => path !== '');
    if (paths.length > 0) report(await api.queue.add(tool.id, paths));
  };

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!hasFiles(event)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDragOver={(event) => {
        if (hasFiles(event)) event.preventDefault();
      }}
      onDrop={(event) => void onDrop(event)}
    >
      <section
        aria-label="Options"
        data-tour="options"
        className="shrink-0 border-b border-line px-4 py-2.5"
      >
        {typeof optionsPanel === 'function' ? optionsPanel(controls) : optionsPanel}
      </section>
      <OutputRulesBar />

      <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2">
        <div data-tour="add" className="flex shrink-0 items-center gap-2">
          <Button
            icon={<FilePlus size={14} />}
            onClick={() => void api.dialog.addFiles(tool.id).then(report)}
          >
            Add files
          </Button>
          <Button
            icon={<FolderPlus size={14} />}
            onClick={() => void api.dialog.addFolder(tool.id).then(report)}
          >
            Add folder
          </Button>
        </div>
        <span
          role="status"
          title={notice?.text}
          className={cx(
            'min-w-0 flex-1 truncate px-1',
            notice?.tone === 'warn'
              ? 'text-[13px] font-medium text-warn'
              : 'text-[12px] text-muted',
          )}
        >
          {notice?.text ?? (count > 0 ? `Drop more ${dropHint} anywhere in this window.` : '')}
        </span>

        {sortable && (
          <div
            role="group"
            aria-label="Order"
            className="flex shrink-0 items-center gap-0.5 border-r border-line pr-2"
          >
            <span className="pr-1 text-[12px] text-muted">Order</span>
            <IconButton
              label="Sort by name, A to Z"
              disabled={!idle || count < 2}
              onClick={() => void api.queue.sort(tool.id, 'name-asc')}
            >
              <ArrowDownAZ size={15} />
            </IconButton>
            <IconButton
              label="Sort by name, Z to A"
              disabled={!idle || count < 2}
              onClick={() => void api.queue.sort(tool.id, 'name-desc')}
            >
              <ArrowDownZA size={15} />
            </IconButton>
            <IconButton
              label="Reverse the order"
              disabled={!idle || count < 2}
              onClick={() => void api.queue.sort(tool.id, 'reverse')}
            >
              <ArrowDownUp size={15} />
            </IconButton>
          </div>
        )}

        <Button
          variant="ghost"
          icon={<Trash2 size={13} />}
          disabled={count === 0 || !idle}
          onClick={() => {
            setNotice(null);
            void api.queue.clearAll(tool.id);
          }}
        >
          Clear all
        </Button>
      </div>

      {/* The list, or the place to drop files while it is empty. */}
      <div data-tour="list" className="flex min-h-0 flex-1 flex-col">
        {count === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center bg-panel p-6">
            <div className="flex w-full max-w-md flex-col items-center rounded-xl border border-dashed border-line-strong px-8 py-10 text-center">
              <Upload size={28} className="text-faint" aria-hidden />
              <p className="mt-3 text-[15px] font-medium">Drop {dropHint} here</p>
              {kinds && <p className="mt-1 text-[13px] text-fg">{kinds}</p>}
              <p className="mt-1 text-[13px] text-muted">
                Folders are scanned recursively. Everything is processed on this computer.
              </p>
              <div className="mt-4 flex gap-2">
                <Button
                  icon={<FilePlus size={14} />}
                  onClick={() => void api.dialog.addFiles(tool.id).then(report)}
                >
                  Choose files
                </Button>
                <Button
                  icon={<FolderPlus size={14} />}
                  onClick={() => void api.dialog.addFolder(tool.id).then(report)}
                >
                  Choose folder
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <QueueTable
            toolId={tool.id}
            mode={tool.mode}
            showSizes={showSizes}
            orderLabel={orderLabel}
          />
        )}
      </div>

      <BatchBar
        tool={tool}
        options={options}
        rules={rules}
        startLabel={startLabel}
        plan={plan}
        nextStep={nextStep}
        showSizes={showSizes}
        startRef={startRef}
        onMessage={(text) => setNotice(text === null ? null : { text, tone: 'warn' })}
      />

      <div
        aria-hidden
        className={cx(
          'pointer-events-none absolute inset-2 z-10 items-center justify-center rounded-xl',
          'border-2 border-dashed border-accent bg-accent-soft/80 text-[15px] font-medium text-accent',
          dragging ? 'flex' : 'hidden',
        )}
      >
        Drop to add to the queue
      </div>
    </div>
  );
}
