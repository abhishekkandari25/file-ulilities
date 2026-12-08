import {
  Activity,
  AppWindow,
  Cog,
  Cpu,
  Gpu,
  Layers,
  SquareTerminal,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { formatBytes } from '@shared/format';
import type { MonitorPartKind, MonitorPoint, MonitorSnapshot } from '@shared/monitor';
import { cx, IconButton } from '../components/ui';
import {
  ago,
  formatShare,
  MEMORY_MEANING,
  nearest,
  partLabel,
  plot,
  shareCeiling,
} from './resource-meter';

const FOCUS =
  'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent';

const KIND_ICON: Record<MonitorPartKind, LucideIcon> = {
  window: AppWindow,
  core: Cpu,
  graphics: Gpu,
  worker: Cog,
  helper: SquareTerminal,
  services: Layers,
};

/** The last minute, which is what the monitor keeps. */
const SPAN_MS = 60_000;
const CHART_WIDTH = 160;
const CHART_HEIGHT = 36;

/**
 * One measure over the last minute: its value now, a small line chart, and
 * the peak. Hovering the chart reads out any earlier moment.
 */
function Trend({
  title,
  value,
  points,
  now,
  top,
  format,
  peak,
}: {
  title: string;
  value: string;
  points: Array<{ at: number; value: number | null }>;
  now: number;
  top: number;
  format(value: number): string;
  peak: number | null;
}) {
  const [hover, setHover] = useState<{ x: number; y: number; at: number; value: number } | null>(
    null,
  );
  const plotted = plot(points, {
    width: CHART_WIDTH,
    height: CHART_HEIGHT,
    now,
    spanMs: SPAN_MS,
    top,
  });
  const onMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const x = ((event.clientX - box.left) / box.width) * CHART_WIDTH;
    setHover(nearest(plotted.dots, x));
  };
  const caption = hover
    ? `${format(hover.value)} · ${ago(now - hover.at)}`
    : peak === null
      ? 'Last minute'
      : `Last minute · peak ${format(peak)}`;

  return (
    <div className="min-w-0 flex-1 rounded-md border border-line px-2.5 pt-2 pb-1.5">
      <div className="text-[11.5px] text-muted">{title}</div>
      <div className="text-[15px] leading-tight font-semibold tabular-nums">{value}</div>
      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        preserveAspectRatio="none"
        className="mt-1 block h-9 w-full overflow-visible"
        role="img"
        aria-label={`${title} over the last minute${peak === null ? '' : `, peak ${format(peak)}`}`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <line
          x1={0}
          x2={CHART_WIDTH}
          y1={CHART_HEIGHT - 0.5}
          y2={CHART_HEIGHT - 0.5}
          className="stroke-line"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        {plotted.area && <path d={plotted.area} className="fill-accent/10" />}
        {plotted.line && (
          <path
            d={plotted.line}
            fill="none"
            className="stroke-accent"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {hover && (
          <line
            x1={hover.x}
            x2={hover.x}
            y1={0}
            y2={CHART_HEIGHT}
            className="stroke-line-strong"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <div className="mt-0.5 truncate text-[11px] text-faint tabular-nums">{caption}</div>
    </div>
  );
}

const peakOf = (values: Array<number | null>): number | null =>
  values.reduce<number | null>(
    (max, value) => (value === null ? max : Math.max(max ?? 0, value)),
    null,
  );

function ResourcePanel({
  id,
  titleId,
  snapshot,
  panelRef,
  onClose,
}: {
  id: string;
  titleId: string;
  snapshot: MonitorSnapshot | null;
  panelRef: RefObject<HTMLDivElement | null>;
  onClose(): void;
}) {
  const history: MonitorPoint[] = snapshot?.history ?? [];
  const now = snapshot?.at ?? 0;
  const cpuPeak = peakOf(history.map((point) => point.cpuPercent));
  const memoryPeak = peakOf(history.map((point) => point.memoryBytes));

  return (
    <div
      ref={panelRef}
      id={id}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="resource-panel"
      className="absolute bottom-0 left-full z-50 ml-4 w-[23rem] rounded-lg border border-line-strong bg-panel p-3 text-fg shadow-lg outline-none"
    >
      <div className="flex items-center justify-between">
        <h2 id={titleId} className="text-[13.5px] font-semibold">
          Resource use
        </h2>
        <IconButton label="Close" onClick={onClose}>
          <X size={14} aria-hidden />
        </IconButton>
      </div>

      <div className="mt-2 flex gap-2">
        <Trend
          title="Processor"
          value={formatShare(snapshot?.cpuPercent ?? null)}
          points={history.map((point) => ({ at: point.at, value: point.cpuPercent }))}
          now={now}
          top={shareCeiling(cpuPeak ?? 0)}
          format={formatShare}
          peak={cpuPeak}
        />
        <Trend
          title="Memory"
          value={snapshot ? formatBytes(snapshot.memoryBytes) : '—'}
          points={history.map((point) => ({ at: point.at, value: point.memoryBytes }))}
          now={now}
          // Some room above the peak, from zero: memory moves slowly, and a
          // chart cut off below would make a small change look like a leap.
          top={(memoryPeak ?? 0) * 1.15}
          format={formatBytes}
          peak={memoryPeak}
        />
      </div>

      <table className="mt-3 w-full table-fixed text-[12.5px] tabular-nums">
        <colgroup>
          <col />
          <col className="w-16" />
          <col className="w-[4.75rem]" />
        </colgroup>
        <thead>
          <tr className="border-b border-line text-[11.5px] text-muted">
            <th scope="col" className="pb-1 text-left font-medium">
              Part
            </th>
            <th scope="col" className="pb-1 text-right font-medium">
              CPU
            </th>
            <th
              scope="col"
              className="pb-1 text-right font-medium"
              title={snapshot ? MEMORY_MEANING[snapshot.memoryKind] : undefined}
            >
              Memory
            </th>
          </tr>
        </thead>
        <tbody>
          {(snapshot?.parts ?? []).map((part) => {
            const Icon = KIND_ICON[part.kind];
            const label = partLabel(part);
            return (
              <tr key={part.id} className="border-b border-line last:border-b-0">
                <th scope="row" className="py-1 pr-2 text-left font-normal">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Icon size={13} className="shrink-0 text-faint" aria-hidden />
                    <span className="truncate" title={label}>
                      {label}
                    </span>
                  </span>
                </th>
                <td className="py-1 text-right">{formatShare(part.cpuPercent)}</td>
                <td className="py-1 text-right">{formatBytes(part.memoryBytes)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!snapshot && <p className="mt-2 text-[12px] text-muted">Measuring…</p>}

      <p className="mt-2.5 text-[11.5px] leading-snug text-muted">
        Share of this computer&rsquo;s processor and the memory this app holds. Helper programs like
        ffmpeg are included.
      </p>
    </div>
  );
}

/**
 * Processor and memory use of the whole app, in the side bar, with the
 * breakdown a click away. Readings are taken only while this is on screen;
 * nothing is kept beyond the last minute or sent anywhere.
 */
export function ResourceMeter() {
  const [snapshot, setSnapshot] = useState<MonitorSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const titleId = useId();
  const valuesId = useId();

  useEffect(() => window.api.on.monitorSnapshot(setSnapshot), []);
  // The open panel is refreshed every second, the readout alone every two.
  useEffect(() => {
    void window.api.monitor.watch(open ? 'detail' : 'summary');
  }, [open]);
  useEffect(
    () => () => {
      void window.api.monitor.watch('off');
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      const inside = panelRef.current?.contains(document.activeElement) ?? false;
      setOpen(false);
      if (inside) buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const cpu = formatShare(snapshot?.cpuPercent ?? null);
  const memory = snapshot ? formatBytes(snapshot.memoryBytes) : '—';

  return (
    <div
      className="relative"
      onBlur={(event) => {
        // Tabbing out of the panel closes it; switching to another app does not.
        const next = event.relatedTarget as Node | null;
        if (open && next && !event.currentTarget.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label="CPU and memory use"
        aria-describedby={valuesId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
        className={cx(
          'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[12px] transition-colors',
          FOCUS,
          open ? 'bg-sunken text-fg' : 'text-muted hover:bg-sunken hover:text-fg',
        )}
      >
        <Activity size={16} aria-hidden className="shrink-0" />
        {/* Fixed widths and tabular digits, so the readout does not shift as it changes. */}
        <span
          data-testid="resource-readout"
          className="flex min-w-0 items-baseline whitespace-nowrap tabular-nums"
        >
          <span>CPU</span>
          <span className="inline-block w-[4.5ch] text-right">{cpu}</span>
          <span className="px-1.5 text-faint">·</span>
          <span className="inline-block w-[7.5ch] text-right">{memory}</span>
        </span>
      </button>
      {/* Read with the button when it is focused; never announced on its own. */}
      <span id={valuesId} hidden>
        {snapshot
          ? `Processor ${snapshot.cpuPercent === null ? 'measuring' : cpu}, memory ${memory}`
          : 'Measuring'}
      </span>
      {open && (
        <ResourcePanel
          id={panelId}
          titleId={titleId}
          snapshot={snapshot}
          panelRef={panelRef}
          onClose={() => {
            setOpen(false);
            buttonRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
