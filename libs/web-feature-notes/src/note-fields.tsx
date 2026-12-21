import { getLocale } from '@c3/web-i18n';
import { Input } from '@c3/web-ui/input';
import { Label } from '@c3/web-ui/label';
import { Textarea } from '@c3/web-ui/textarea';
import type { ReactNode } from 'react';

import { codePointLength } from './create-note/note-draft';

export const TITLE_MAX_CODE_POINTS = 120;
export const BODY_MAX_CODE_POINTS = 5000;

/** The share of the limit from which on the count is worth the Owner's attention. */
const COUNT_FROM = 0.8;

/** The sheet a Note is written on: its fields share one frame, which shows the focus for them. */
export const NOTE_SHEET =
  'bg-card border-input has-[input:focus-visible,textarea:focus-visible]:border-ring has-[input:focus-visible,textarea:focus-visible]:ring-ring overflow-hidden rounded-2xl border has-[input:focus-visible,textarea:focus-visible]:ring-1';

export interface NoteFieldProps {
  readonly id: string;
  readonly errorId: string;
  readonly name: string;
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly errors: readonly string[];
  readonly countLabel: (values: { readonly count: string; readonly max: string }) => string;
  readonly className: string;
  readonly onBlur: () => void;
  readonly onChange: (value: string) => void;
}

/** The title of a Note, on its first line. */
export function NoteTitleField({ onChange, className, ...props }: NoteFieldProps) {
  return (
    <NoteField {...props} max={TITLE_MAX_CODE_POINTS}>
      <Input
        {...controlProps(props)}
        frame="flush"
        className={`h-auto font-semibold tracking-tight ${className}`}
        onChange={(event) => onChange(event.target.value)}
      />
    </NoteField>
  );
}

/** The body of a Note. It grows with its text. */
export function NoteBodyField({ onChange, className, ...props }: NoteFieldProps) {
  return (
    <NoteField {...props} max={BODY_MAX_CODE_POINTS}>
      <Textarea
        {...controlProps(props)}
        frame="flush"
        className={`resize-none ${className}`}
        onChange={(event) => onChange(event.target.value)}
      />
    </NoteField>
  );
}

type SharedProps = Omit<NoteFieldProps, 'onChange' | 'className'>;

function controlProps({ id, errorId, name, placeholder, value, errors, onBlur }: SharedProps) {
  const hasError = errors.length > 0;
  return {
    id,
    name,
    placeholder,
    value,
    onBlur,
    'aria-invalid': hasError,
    'aria-describedby': hasError ? errorId : undefined,
  };
}

function NoteField({
  id,
  errorId,
  label,
  value,
  errors,
  max,
  countLabel,
  children,
}: SharedProps & { readonly max: number; readonly children: ReactNode }) {
  const count = codePointLength(value);
  const showsCount = count > max * COUNT_FROM;
  const format = new Intl.NumberFormat(getLocale());

  return (
    <div className="flex flex-col">
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      {children}
      {errors.length > 0 || showsCount ? (
        <div className="flex items-baseline justify-between gap-4 px-5 pb-3 text-sm">
          {errors.length > 0 ? (
            <p id={errorId} role="alert" className="text-danger-foreground">
              {errors.join(' ')}
            </p>
          ) : null}
          {showsCount ? (
            <span
              className={`ml-auto shrink-0 font-mono text-xs ${count > max ? 'text-danger-foreground' : 'text-muted-foreground'}`}
            >
              {countLabel({ count: format.format(count), max: format.format(max) })}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
