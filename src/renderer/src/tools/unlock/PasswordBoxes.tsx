import { Plus, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { MAX_SECRET_LENGTH, MAX_SECRETS } from '@shared/secrets';
import type { ToolId } from '@shared/tools';
import { Button, Checkbox, cx, IconButton } from '../../components/ui';
import { useQueueStore } from '../../store/queue';
import type { PasswordSessionStore } from './session';

interface Focus {
  index: number;
  /** Select what is there, so that typing replaces it. */
  select: boolean;
}

/**
 * The passwords to try, one per box. They are shown as typed unless the user
 * hides them: a mistyped password is the usual reason a file stays locked,
 * and these are files on the user's own computer.
 *
 * Nothing typed here is ever altered or varied; the two things that commonly
 * go wrong without being seen (Caps Lock, a space picked up by a paste) are
 * pointed out instead, with a one-click fix.
 */
export function PasswordBoxes({
  session,
  toolId,
  onSubmit,
  autoFocus = true,
  placeholder = 'Type the password',
}: {
  /** The tool's own passwords. */
  session: PasswordSessionStore;
  /** The tool whose rows are watched, to put the caret back after a run. */
  toolId: ToolId;
  onSubmit(): void;
  /** Put the caret in the first box on arrival: where a password is the first thing to type. */
  autoFocus?: boolean;
  /** What the first box says while empty. */
  placeholder?: string;
}) {
  const boxes = session((state) => state.boxes);
  const show = session((state) => state.show);
  const { setBox, addBox, removeBox, fill, setShow } = session.getState();
  const phase = useQueueStore((state) => state.tools[toolId].batch.phase);

  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const [capsLock, setCapsLock] = useState(false);
  // A box to move the caret to that has not been drawn yet.
  const pending = useRef<Focus | null>(null);

  const setFocus = (focus: Focus): void => {
    const input = inputs.current[focus.index];
    if (!input) {
      pending.current = focus;
      return;
    }
    pending.current = null;
    input.focus();
    if (focus.select) input.select();
  };
  // After every draw: a box asked for before it existed can be focused now.
  useEffect(() => {
    if (pending.current) setFocus(pending.current);
  });
  // Arriving on the page: the password is the first thing to type.
  useEffect(() => {
    if (!autoFocus) return;
    const empty = session.getState().boxes.indexOf('');
    if (empty >= 0) setFocus({ index: empty, select: false });
    // Both are fixed for the page's life, so this runs once, on arrival.
  }, [autoFocus, session]);

  // When a batch ends with files still locked, put the caret where the next
  // password goes, so the user can simply type it and press Enter.
  const wasActive = useRef(false);
  useEffect(() => {
    const active = phase !== 'idle';
    const ended = wasActive.current && !active;
    wasActive.current = active;
    if (!ended) return;

    const queue = useQueueStore.getState().tools[toolId];
    let locked = 0;
    let unlocked = 0;
    for (const id of queue.order) {
      const job = queue.jobs[id];
      if (job?.code === 'wrong-password' || job?.code === 'password-needed') locked += 1;
      else if (job?.status === 'done') unlocked += 1;
    }
    if (locked === 0) return;

    const current = session.getState().boxes;
    const empty = current.indexOf('');
    if (empty >= 0) {
      setFocus({ index: empty, select: false });
    } else if (unlocked > 0 && current.length < MAX_SECRETS) {
      // That password was right for some files: the others have a different one.
      setFocus({ index: addBox(), select: false });
    } else {
      setFocus({ index: current.length - 1, select: true });
    }
  }, [phase, addBox, session, toolId]);

  const add = (): void => {
    const empty = boxes.indexOf('');
    // An empty box is already waiting; use it rather than piling up more.
    const index = empty >= 0 ? empty : addBox();
    if (index >= 0) setFocus({ index, select: false });
  };

  const remove = (index: number): void => {
    removeBox(index);
    setFocus({ index: Math.max(0, Math.min(index, boxes.length - 2)), select: false });
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    setCapsLock(event.getModifierState('CapsLock'));
    if (event.type === 'keydown' && event.key === 'Enter') {
      event.preventDefault();
      onSubmit();
    }
  };

  // A pasted list, one password per line, fills one box per line.
  const onPaste = (index: number, event: ClipboardEvent<HTMLInputElement>): void => {
    const text = event.clipboardData.getData('text');
    if (!/[\r\n]/.test(text)) return;
    const lines = text.split(/[\r\n]+/).filter((line) => line !== '');
    if (lines.length < 2) return;
    event.preventDefault();
    const room = MAX_SECRETS - boxes.length + 1;
    fill(index, lines.slice(0, room));
    setFocus({ index: Math.min(index + lines.length, MAX_SECRETS) - 1, select: false });
  };

  const spaced = boxes.findIndex((box) => box !== box.trim() && box.trim() !== '');
  const many = boxes.length > 1;

  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="group"
        aria-label="Passwords"
        className="flex flex-wrap items-center gap-x-2 gap-y-1.5"
      >
        <span className="text-[12px] text-muted">{many ? 'Passwords' : 'Password'}</span>
        {boxes.map((box, index) => (
          // Boxes are told apart by position; the list only changes at its ends
          // or by an explicit remove, which re-focuses.
          <div key={index} className="relative">
            <input
              ref={(element) => {
                inputs.current[index] = element;
              }}
              type={show ? 'text' : 'password'}
              aria-label={many ? `Password ${index + 1}` : 'Password'}
              placeholder={index === 0 ? placeholder : 'Another password'}
              value={box}
              maxLength={MAX_SECRET_LENGTH}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => setBox(index, event.target.value)}
              onKeyDown={onKey}
              onKeyUp={onKey}
              onPaste={(event) => onPaste(index, event)}
              className={cx(
                'h-8 w-56 rounded-md border border-line-strong bg-panel pl-2.5 pr-8 text-[13px] text-fg',
                'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                'placeholder:text-faint',
                show && box !== '' && 'font-mono',
                index === spaced && 'border-warn',
              )}
            />
            {(many || box !== '') && (
              <IconButton
                label={many ? `Remove password ${index + 1}` : 'Clear the password'}
                className="absolute right-1 top-1"
                onClick={() => (many ? remove(index) : setBox(index, ''))}
              >
                <X size={14} />
              </IconButton>
            )}
          </div>
        ))}
        <Button
          variant="ghost"
          icon={<Plus size={14} />}
          disabled={boxes.length >= MAX_SECRETS && !boxes.includes('')}
          title={
            boxes.length >= MAX_SECRETS ? `Up to ${MAX_SECRETS} passwords at a time` : undefined
          }
          onClick={add}
        >
          Add another password
        </Button>
        <Checkbox checked={show} onChange={setShow}>
          Show {many ? 'passwords' : 'password'}
        </Checkbox>
      </div>

      {(capsLock || spaced >= 0) && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] font-medium text-warn"
        >
          {capsLock && (
            <span className="inline-flex items-center gap-1.5">
              <TriangleAlert size={13} aria-hidden />
              Caps Lock is on.
            </span>
          )}
          {spaced >= 0 && (
            <span className="inline-flex items-center gap-1.5">
              <TriangleAlert size={13} aria-hidden />
              {many ? `Password ${spaced + 1}` : 'The password'} starts or ends with a space.
              <button
                type="button"
                className="rounded underline underline-offset-2 outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                onClick={() => setBox(spaced, (boxes[spaced] ?? '').trim())}
              >
                Remove the space
              </button>
            </span>
          )}
        </div>
      )}

      <p className="text-[12px] text-faint">
        {many
          ? 'Every file is tried with each password, exactly as typed. '
          : 'Tried exactly as typed. '}
        Kept in memory only: never saved, and forgotten when you close the app.
      </p>
    </div>
  );
}
