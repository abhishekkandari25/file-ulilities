import { Check, CircleAlert, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_SECRET_LENGTH } from '@shared/secrets';
import { protectPasswordProblem } from '@shared/tools/protect';
import { Checkbox, cx, IconButton } from '../../components/ui';
import { useProtectSession } from './session';

/** Whether the second typing has already gone wrong, without nagging while it is under way. */
export function confirmDiffers(password: string, confirm: string): boolean {
  if (confirm === '' || confirm === password) return false;
  return confirm.length >= password.length || !password.startsWith(confirm);
}

const BOX = cx(
  'h-8 w-56 rounded-md border border-line-strong bg-panel pl-2.5 pr-8 text-[13px] text-fg',
  'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
  'placeholder:text-faint disabled:opacity-60',
);

interface Props {
  onSubmit(): void;
  /** While a batch runs, the password it was started with must not change. */
  disabled: boolean;
  /** Why this password cannot go on the ZIP archives in the list, if it cannot. */
  zipProblem: string | null;
}

/**
 * The new password, typed twice. Nothing typed is altered: what commonly
 * goes wrong unseen (Caps Lock, a space picked up by a paste) is pointed out
 * instead, with a one-click fix.
 */
export function PasswordPair({ onSubmit, disabled, zipProblem }: Props) {
  const password = useProtectSession((state) => state.password);
  const confirm = useProtectSession((state) => state.confirm);
  const show = useProtectSession((state) => state.show);
  const { setPassword, setConfirm, setShow } = useProtectSession.getState();

  const first = useRef<HTMLInputElement>(null);
  const second = useRef<HTMLInputElement>(null);
  const [capsLock, setCapsLock] = useState(false);

  // Arriving on the page: the password is the first thing to type.
  useEffect(() => {
    if (useProtectSession.getState().password === '') first.current?.focus();
  }, []);

  const onKey = (event: KeyboardEvent<HTMLInputElement>, box: 'first' | 'second'): void => {
    setCapsLock(event.getModifierState('CapsLock'));
    if (event.type !== 'keydown' || event.key !== 'Enter') return;
    event.preventDefault();
    // Enter in the first box goes on to the second while that is still empty.
    if (box === 'first' && confirm === '') second.current?.focus();
    else onSubmit();
  };

  const type = show ? 'text' : 'password';
  const problem = password === '' ? null : protectPasswordProblem(password);
  const differs = confirmDiffers(password, confirm);
  const matches = password !== '' && confirm === password && !problem;
  const spaced = password !== password.trim() && password.trim() !== '';

  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="group"
        aria-label="New password"
        className="flex flex-wrap items-center gap-x-2 gap-y-1.5"
      >
        <span className="text-[12px] text-muted">Password</span>
        <div className="relative">
          <input
            ref={first}
            type={type}
            aria-label="Password"
            placeholder="Type a password"
            value={password}
            maxLength={MAX_SECRET_LENGTH}
            disabled={disabled}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={problem ? true : undefined}
            onChange={(event) => setPassword(event.target.value)}
            onKeyDown={(event) => onKey(event, 'first')}
            onKeyUp={(event) => onKey(event, 'first')}
            className={cx(
              BOX,
              show && password !== '' && 'font-mono',
              (spaced || problem) && 'border-warn',
            )}
          />
          {password !== '' && !disabled && (
            <IconButton
              label="Clear the password"
              className="absolute right-1 top-1"
              onClick={() => {
                setPassword('');
                setConfirm('');
                first.current?.focus();
              }}
            >
              <X size={14} />
            </IconButton>
          )}
        </div>
        <div className="relative">
          <input
            ref={second}
            type={type}
            aria-label="Type it again"
            placeholder="Type it again"
            value={confirm}
            maxLength={MAX_SECRET_LENGTH}
            disabled={disabled}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={differs ? true : undefined}
            onChange={(event) => setConfirm(event.target.value)}
            onKeyDown={(event) => onKey(event, 'second')}
            onKeyUp={(event) => onKey(event, 'second')}
            className={cx(BOX, show && confirm !== '' && 'font-mono', differs && 'border-warn')}
          />
          {matches && (
            <Check
              size={15}
              aria-hidden
              className="pointer-events-none absolute right-2 top-2 text-ok"
            />
          )}
        </div>
        <Checkbox checked={show} onChange={setShow}>
          Show password
        </Checkbox>
      </div>

      {(capsLock || spaced || differs || matches || problem || zipProblem) && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] font-medium"
        >
          {problem && (
            <span className="inline-flex items-center gap-1.5 text-bad">
              <CircleAlert size={13} aria-hidden />
              {problem}
            </span>
          )}
          {differs && (
            <span className="inline-flex items-center gap-1.5 text-warn">
              <TriangleAlert size={13} aria-hidden />
              The two passwords are not the same.
            </span>
          )}
          {matches && !differs && (
            <span className="inline-flex items-center gap-1.5 text-muted">
              <Check size={13} aria-hidden className="text-ok" />
              The passwords match.
            </span>
          )}
          {capsLock && (
            <span className="inline-flex items-center gap-1.5 text-warn">
              <TriangleAlert size={13} aria-hidden />
              Caps Lock is on.
            </span>
          )}
          {spaced && (
            <span className="inline-flex items-center gap-1.5 text-warn">
              <TriangleAlert size={13} aria-hidden />
              The password starts or ends with a space.
              {!disabled && (
                <button
                  type="button"
                  className="rounded underline underline-offset-2 outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                  onClick={() => {
                    setPassword(password.trim());
                    setConfirm(confirm.trim());
                  }}
                >
                  Remove the space
                </button>
              )}
            </span>
          )}
          {zipProblem && (
            <span className="flex items-start gap-1.5 text-warn">
              <TriangleAlert size={13} aria-hidden className="mt-[3px] shrink-0" />
              <span>
                {zipProblem} Use another password, or remove the ZIP archives from the list.
              </span>
            </span>
          )}
        </div>
      )}

      <p className="text-[12px] text-faint">
        Kept in memory only: never saved, and forgotten when you close the app. Without it, nobody
        can open the copies, not even this app, so keep it somewhere safe.
      </p>
    </div>
  );
}
