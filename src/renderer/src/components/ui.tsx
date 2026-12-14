import {
  useEffect,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
} from 'react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent outline-none';
const CONTROL =
  'h-7 rounded-md border border-line-strong bg-panel px-2 text-[13px] text-fg disabled:opacity-45';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-fg hover:brightness-110',
  secondary: 'border border-line-strong bg-panel text-fg hover:bg-sunken',
  ghost: 'text-muted hover:bg-sunken hover:text-fg',
  danger: 'border border-line-strong bg-panel text-bad hover:bg-bad-soft',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  icon?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ variant = 'secondary', icon, children, className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium',
        'transition-colors disabled:pointer-events-none disabled:opacity-40',
        FOCUS,
        BUTTON_VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
}

export function IconButton({ label, children, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex h-6 w-6 items-center justify-center rounded text-muted transition-colors',
        'hover:bg-sunken hover:text-fg disabled:pointer-events-none disabled:opacity-30',
        FOCUS,
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** A caption above (or beside) one or more controls. */
export function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cx('flex items-center gap-2', className)}>
      <span className="text-[12px] text-muted">{label}</span>
      {children}
    </div>
  );
}

interface SelectProps<T extends string> extends Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  'value' | 'onChange'
> {
  value: T;
  /** `disabled`: shown, but cannot be chosen (the label should say why). */
  options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>;
  onChange(value: T): void;
  label: string;
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
  ...rest
}: SelectProps<T>) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
      className={cx(CONTROL, FOCUS, 'pr-1', className)}
      {...rest}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

interface NumberFieldProps {
  /** null renders as empty; only allowed when `allowEmpty` is set. */
  value: number | null;
  onCommit(value: number | null): void;
  min: number;
  max: number;
  label: string;
  allowEmpty?: boolean;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Number input that lets the user type freely and commits on blur or Enter:
 * out-of-range values are clamped, nonsense reverts to the last good value.
 */
export function NumberField({
  value,
  onCommit,
  min,
  max,
  label,
  allowEmpty = false,
  placeholder,
  disabled,
  className,
}: NumberFieldProps) {
  const [draft, setDraft] = useState(value === null ? '' : String(value));
  useEffect(() => setDraft(value === null ? '' : String(value)), [value]);

  const commit = (): void => {
    const text = draft.trim();
    if (text === '' && allowEmpty) {
      if (value !== null) onCommit(null);
      return;
    }
    const parsed = Number(text);
    if (text === '' || !Number.isFinite(parsed)) {
      setDraft(value === null ? '' : String(value));
      return;
    }
    const next = Math.min(max, Math.max(min, Math.round(parsed)));
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label={label}
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
      className={cx(CONTROL, FOCUS, 'w-16 text-right tabular-nums', className)}
    />
  );
}

interface TextFieldProps {
  value: string;
  onCommit(value: string): void;
  /** Returns true when the text may be committed. */
  validate?(value: string): boolean;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

/** Text input that commits on blur or Enter and refuses invalid values. */
export function TextField({
  value,
  onCommit,
  validate,
  label,
  placeholder,
  disabled,
  className,
}: TextFieldProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const valid = validate ? validate(draft) : true;

  const commit = (): void => {
    if (!valid) {
      setDraft(value);
      return;
    }
    if (draft !== value) onCommit(draft);
  };

  return (
    <input
      type="text"
      aria-label={label}
      aria-invalid={!valid}
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
      className={cx(CONTROL, FOCUS, !valid && 'border-bad text-bad', className)}
    />
  );
}

export function Checkbox({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange(checked: boolean): void;
  children: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={cx('inline-flex items-center gap-1.5 text-[13px]', disabled && 'opacity-45')}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className={cx('h-3.5 w-3.5 accent-(--accent)', FOCUS)}
      />
      {children}
    </label>
  );
}

/** Two-or-more-way switch used for sub-tabs. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange(value: T): void;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      // Wraps onto a second row where a narrow window has no room for every tab.
      className="inline-flex flex-wrap rounded-lg bg-sunken p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === value}
          onClick={() => onChange(option.value)}
          className={cx(
            'h-7 rounded-md px-3 text-[13px] transition-colors',
            FOCUS,
            option.value === value
              ? 'bg-panel font-medium text-fg shadow-sm'
              : 'text-muted hover:text-fg',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
