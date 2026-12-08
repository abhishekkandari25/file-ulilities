import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronDown, ChevronUp, FolderOpen, GripVertical, RotateCcw, X } from 'lucide-react';
import { memo, useCallback, useRef, useState, type DragEvent } from 'react';
import { formatBytes, formatReduction } from '@shared/format';
import type { ToolId } from '@shared/tools';
import { useQueueStore } from '../store/queue';
import { StatusBadge } from './StatusBadge';
import { cx, IconButton } from './ui';

const ROW_HEIGHT = 36;
/** Marks a drag as "a queue row being re-ordered", as opposed to files from outside. */
const ROW_DRAG_TYPE = 'application/x-file-utilities-row';

type Mode = 'per-file' | 'aggregate';
/**
 * Which columns a list has:
 * - `sizes`: one output per file, and its size against the original matters
 * - `plain`: one output per file, but size is not the point (an unlocked copy)
 * - `pages`: every file is a page of one output, in the order shown
 */
type Layout = 'sizes' | 'plain' | 'pages';

// One grid template per layout, shared by the header and every row so columns
// line up. Status gets the room: it carries the reason, and the progress bar.
const COLUMNS: Record<Layout, string> = {
  sizes: 'minmax(150px,1fr) 80px 80px 60px minmax(280px,2.2fr) 64px',
  plain: 'minmax(150px,1fr) 80px minmax(300px,2.2fr) 64px',
  pages: '58px minmax(170px,1.2fr) 80px minmax(220px,1.3fr) 108px',
};

const HEADERS: Record<Layout, Array<{ label: string; align?: 'right' }>> = {
  sizes: [
    { label: 'File' },
    { label: 'Original', align: 'right' },
    { label: 'Output', align: 'right' },
    { label: 'Change', align: 'right' },
    { label: 'Status' },
    { label: 'Actions', align: 'right' },
  ],
  plain: [
    { label: 'File' },
    { label: 'Size', align: 'right' },
    { label: 'Status' },
    { label: 'Actions', align: 'right' },
  ],
  pages: [
    { label: 'Page' },
    { label: 'File' },
    { label: 'Size', align: 'right' },
    { label: 'Status' },
    { label: 'Actions', align: 'right' },
  ],
};

interface RowProps {
  toolId: ToolId;
  id: string;
  index: number;
  count: number;
  mode: Mode;
  layout: Layout;
  /** Order may be changed: an aggregate list with nothing running. */
  reorderable: boolean;
  /** This row is the one being dragged. */
  lifted: boolean;
  top: number;
  onGrab(id: string, event: DragEvent<HTMLElement>): void;
  onRelease(): void;
}

const QueueRow = memo(function QueueRow({
  toolId,
  id,
  index,
  count,
  mode,
  layout,
  reorderable,
  lifted,
  top,
  onGrab,
  onRelease,
}: RowProps) {
  const job = useQueueStore((state) => state.tools[toolId].jobs[id]);
  if (!job) return null;

  const { api } = window;
  const processing = job.status === 'processing';
  const canRetry = job.status === 'failed' || job.status === 'skipped';
  // An input cannot be pulled out of a combined PDF while it is being written.
  const canRemove = !(mode === 'aggregate' && processing);

  const name = (
    <div role="cell" className="flex min-w-0 items-baseline gap-2" title={job.inputPath}>
      <span className="truncate">{job.name}</span>
      {job.relDir && (
        <span className="min-w-0 shrink-[3] truncate text-[12px] text-faint">{job.relDir}</span>
      )}
    </div>
  );
  const status = (
    <div role="cell" className="min-w-0">
      <StatusBadge job={job} />
    </div>
  );

  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      className={cx(
        'absolute left-0 grid w-full items-center gap-x-3 border-b border-line px-4 hover:bg-sunken/60',
        lifted && 'opacity-40',
      )}
      style={{ top, height: ROW_HEIGHT, gridTemplateColumns: COLUMNS[layout] }}
    >
      {mode === 'aggregate' && (
        <div role="cell" className="flex items-center gap-1 tabular-nums text-muted">
          {/* Mouse users drag this handle; keyboard users have the arrow buttons. */}
          <span
            draggable={reorderable}
            onDragStart={(event) => onGrab(id, event)}
            onDragEnd={onRelease}
            title={reorderable ? 'Drag to reorder' : undefined}
            aria-hidden
            data-testid="drag-handle"
            className={cx(
              '-ml-1 flex h-7 w-4 items-center justify-center rounded',
              reorderable
                ? 'cursor-grab text-faint hover:text-fg active:cursor-grabbing'
                : 'text-line-strong',
            )}
          >
            <GripVertical size={14} />
          </span>
          {index + 1}
        </div>
      )}
      {name}
      <div role="cell" className="text-right tabular-nums text-muted">
        {formatBytes(job.inputBytes)}
      </div>
      {layout === 'sizes' && (
        <>
          <div role="cell" className="text-right tabular-nums">
            {job.outputBytes !== undefined ? formatBytes(job.outputBytes) : '—'}
          </div>
          <div
            role="cell"
            className={cx(
              'text-right tabular-nums',
              job.outputBytes === undefined
                ? 'text-faint'
                : job.outputBytes < job.inputBytes
                  ? 'text-ok'
                  : 'text-warn',
            )}
          >
            {job.outputBytes !== undefined ? formatReduction(job.inputBytes, job.outputBytes) : '—'}
          </div>
        </>
      )}
      {status}
      <div role="cell" className="flex items-center justify-end gap-0.5">
        {mode === 'aggregate' && (
          <>
            <IconButton
              label="Move up"
              disabled={!reorderable || index === 0}
              onClick={() => void api.queue.moveTo(toolId, id, index - 1)}
            >
              <ChevronUp size={15} />
            </IconButton>
            <IconButton
              label="Move down"
              disabled={!reorderable || index === count - 1}
              onClick={() => void api.queue.moveTo(toolId, id, index + 1)}
            >
              <ChevronDown size={15} />
            </IconButton>
          </>
        )}
        {job.status === 'done' && (
          <IconButton label="Show in folder" onClick={() => void api.output.reveal(toolId, id)}>
            <FolderOpen size={14} />
          </IconButton>
        )}
        {canRetry && (
          <IconButton label="Try again" onClick={() => void api.queue.retry(toolId, [id])}>
            <RotateCcw size={14} />
          </IconButton>
        )}
        <IconButton
          label="Remove from queue"
          disabled={!canRemove}
          onClick={() => void api.queue.remove(toolId, [id])}
        >
          <X size={15} />
        </IconButton>
      </div>
    </div>
  );
});

const isRowDrag = (event: DragEvent): boolean => event.dataTransfer.types.includes(ROW_DRAG_TYPE);

/**
 * The batch queue. Virtualised, so tens of thousands of rows cost the same as
 * a screenful; each row subscribes to its own job and re-renders alone.
 *
 * Aggregate lists (one output from many inputs) can be re-ordered by dragging
 * a row's handle or with its arrow buttons, since their order is the output's.
 */
export function QueueTable({
  toolId,
  mode,
  showSizes = true,
  orderLabel = 'Page',
}: {
  toolId: ToolId;
  mode: Mode;
  /** Whether a per-file tool's output size is worth its own columns. */
  showSizes?: boolean;
  /** What a row's place in an aggregate list stands for in the output. */
  orderLabel?: string;
}) {
  const layout: Layout = mode === 'aggregate' ? 'pages' : showSizes ? 'sizes' : 'plain';
  const order = useQueueStore((state) => state.tools[toolId].order);
  const phase = useQueueStore((state) => state.tools[toolId].batch.phase);
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: order.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  const reorderable = mode === 'aggregate' && phase === 'idle';
  const [liftedId, setLiftedId] = useState<string | null>(null);
  /** Gap the dragged row would land in: 0 = before the first row, n = after the last. */
  const [dropSlot, setDropSlot] = useState<number | null>(null);

  const onGrab = useCallback((id: string, event: DragEvent<HTMLElement>) => {
    event.dataTransfer.setData(ROW_DRAG_TYPE, id);
    event.dataTransfer.effectAllowed = 'move';
    // Show the whole row under the pointer, not just the little handle.
    const row = event.currentTarget.closest('[role="row"]');
    if (row) event.dataTransfer.setDragImage(row, 24, ROW_HEIGHT / 2);
    setLiftedId(id);
  }, []);

  const onRelease = useCallback(() => {
    setLiftedId(null);
    setDropSlot(null);
  }, []);

  const slotAt = (event: DragEvent<HTMLDivElement>): number => {
    const box = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - box.top + event.currentTarget.scrollTop;
    return Math.min(order.length, Math.max(0, Math.round(y / ROW_HEIGHT)));
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (!isRowDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const id = event.dataTransfer.getData(ROW_DRAG_TYPE);
    const slot = slotAt(event);
    onRelease();
    const from = order.indexOf(id);
    if (from < 0 || !reorderable) return;
    // Taking the row out shifts every later position up by one.
    const to = slot > from ? slot - 1 : slot;
    if (to !== from) void window.api.queue.moveTo(toolId, id, to);
  };

  return (
    <div
      role="table"
      aria-label="Batch queue"
      aria-rowcount={order.length + 1}
      className="flex min-h-0 flex-1 flex-col bg-panel text-[13px]"
    >
      <div
        role="row"
        aria-rowindex={1}
        className="grid shrink-0 items-center gap-x-3 border-b border-line bg-sunken/50 px-4 py-1.5 text-[11.5px] font-medium uppercase tracking-wide text-muted"
        style={{ gridTemplateColumns: COLUMNS[layout] }}
      >
        {HEADERS[layout].map((header, column) => (
          <div
            key={header.label}
            role="columnheader"
            className={header.align === 'right' ? 'text-right' : undefined}
          >
            {layout === 'pages' && column === 0 ? orderLabel : header.label}
          </div>
        ))}
      </div>
      <div
        ref={scrollRef}
        role="rowgroup"
        className="min-h-0 flex-1 overflow-y-auto"
        onDragOver={(event) => {
          if (!reorderable || !isRowDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          const slot = slotAt(event);
          setDropSlot((current) => (current === slot ? current : slot));
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropSlot(null);
        }}
        onDrop={onDrop}
      >
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const id = order[item.index];
            if (id === undefined) return null;
            return (
              <QueueRow
                key={id}
                toolId={toolId}
                id={id}
                index={item.index}
                count={order.length}
                mode={mode}
                layout={layout}
                reorderable={reorderable}
                lifted={id === liftedId}
                top={item.start}
                onGrab={onGrab}
                onRelease={onRelease}
              />
            );
          })}
          {dropSlot !== null && (
            <div
              aria-hidden
              data-testid="drop-indicator"
              className="pointer-events-none absolute left-0 right-0 z-10 h-0.5 bg-accent"
              style={{ top: Math.max(0, dropSlot * ROW_HEIGHT - 1) }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
