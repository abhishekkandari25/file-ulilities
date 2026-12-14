import { X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, IconButton } from '../components/ui';
import { useSettingsStore } from '../store/settings';
import { useTourStore } from './tour-store';
import { placeCard, type Box, type TourTarget } from './tours';

/** How far the highlight stands off what it is around. */
const HALO = 4;

const find = (target: TourTarget): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-tour="${target}"]`);

/**
 * Where a step's target is in the window, kept up to date while the step is
 * shown: options panels grow and shrink, and the window can be resized.
 */
function useTargetBox(target: TourTarget): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useLayoutEffect(() => {
    let frame = 0;
    let last = '';
    const measure = (): void => {
      const rect = find(target)?.getBoundingClientRect();
      const next =
        rect && rect.width > 0 && rect.height > 0
          ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
          : null;
      const key = next ? `${next.top}|${next.left}|${next.width}|${next.height}` : '';
      if (key !== last) {
        last = key;
        setBox(next);
      }
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return box;
}

function useWindowSize(): { width: number; height: number } {
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const update = (): void => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return size;
}

/**
 * The tour being shown, if any: everything but the part being explained is
 * dimmed and cannot be clicked, and a card beside that part says what it is.
 */
export function TourLayer() {
  const active = useTourStore((state) => state.active);
  if (!active) return null;
  // A new card for every step, so that each one takes the focus as it appears.
  return <TourCard key={`${active.id}:${active.index}`} />;
}

function TourCard() {
  const active = useTourStore((state) => state.active)!;
  const go = useTourStore((state) => state.go);
  const stop = useTourStore((state) => state.stop);
  const step = active.steps[active.index]!;
  const last = active.index === active.steps.length - 1;

  const box = useTargetBox(step.target);
  const view = useWindowSize();
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const rect = card.current?.getBoundingClientRect();
    if (rect) setSize({ width: rect.width, height: rect.height });
  }, [step, view.width]);

  useEffect(() => {
    next.current?.focus();
    // When the tour ends, the focus goes back to the button that shows it again.
    return () => {
      if (useTourStore.getState().active === null) find('restart')?.focus();
    };
  }, []);

  const end = (): void => stop();

  const turnOff = (): void => {
    useSettingsStore.getState().update({ autoTours: false });
    stop();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        end();
        break;
      case 'ArrowRight':
        event.preventDefault();
        go(1);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        go(-1);
        break;
      case 'Tab': {
        // The rest of the window is out of reach while the tour is shown.
        const buttons = Array.from(
          card.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
        );
        if (buttons.length === 0) break;
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const to = event.shiftKey
          ? (at <= 0 ? buttons.length : at) - 1
          : at === buttons.length - 1
            ? 0
            : at + 1;
        event.preventDefault();
        buttons[to]?.focus();
        break;
      }
      default:
    }
  };

  const place = size ? placeCard(box, size, view) : null;

  return (
    <div className="fixed inset-0 z-50" data-testid="tour">
      {/* Takes every click meant for the window behind. */}
      <div className={box ? 'absolute inset-0' : 'absolute inset-0 bg-black/50'} aria-hidden />
      {box && (
        <div
          aria-hidden
          data-testid="tour-highlight"
          className="pointer-events-none absolute rounded-lg outline-2 outline-accent"
          style={{
            top: box.top - HALO,
            left: box.left - HALO,
            width: box.width + HALO * 2,
            height: box.height + HALO * 2,
            boxShadow: '0 0 0 100vmax rgb(0 0 0 / 0.5)',
          }}
        />
      )}
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        onKeyDown={onKeyDown}
        className="absolute w-[340px] max-w-[calc(100vw-24px)] rounded-xl border border-line-strong bg-panel p-4 shadow-xl"
        // Measured first, then shown where it fits.
        style={place ? { top: place.top, left: place.left } : { top: 0, left: 0, opacity: 0 }}
      >
        <div className="flex items-start gap-2">
          <h2 id="tour-title" className="min-w-0 flex-1 text-[14px] font-semibold leading-snug">
            {step.title}
          </h2>
          <IconButton label="Close the tour" onClick={end}>
            <X size={14} />
          </IconButton>
        </div>
        <p id="tour-body" className="mt-1.5 text-[13px] leading-relaxed text-fg">
          {step.body}
        </p>
        <div className="mt-3.5 flex items-center gap-2">
          <span className="flex-1 text-[12px] tabular-nums text-muted" aria-live="polite">
            Step {active.index + 1} of {active.steps.length}
          </span>
          {active.index > 0 && <Button onClick={() => go(-1)}>Back</Button>}
          <Button ref={next} variant="primary" onClick={() => go(1)}>
            {last ? 'Done' : 'Next'}
          </Button>
        </div>
        {active.auto && (
          <div className="mt-3 border-t border-line pt-2.5 text-[12px] text-muted">
            Tours start the first time you open a tool.{' '}
            <button
              type="button"
              onClick={turnOff}
              className="rounded text-accent underline-offset-2 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            >
              Do not show them by themselves
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
