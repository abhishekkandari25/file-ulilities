import type { ReactNode } from 'react';
import {
  SPREADSHEET_FORMAT_LABEL,
  SPREADSHEET_FORMATS,
  type SpreadsheetOptions,
} from '@shared/tools/spreadsheets';
import { Checkbox, Field, Select } from '../../components/ui';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="pt-1 text-[11.5px] font-medium uppercase tracking-wide text-muted">
        {label}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">{children}</div>
    </>
  );
}

const Hint = ({ children }: { children: ReactNode }) => (
  <span className="text-[12px] text-faint">{children}</span>
);

interface Props {
  value: SpreadsheetOptions;
  onChange(next: SpreadsheetOptions): void;
}

/** The format to save as, and the cleanups to make on the way. */
export function SpreadsheetsOptionsPanel({ value, onChange }: Props) {
  const patch = (changes: Partial<SpreadsheetOptions>): void => onChange({ ...value, ...changes });

  return (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-x-3 gap-y-2">
      <Row label="Format">
        <Field label="Save as">
          <Select
            label="Output format"
            value={value.format}
            options={SPREADSHEET_FORMATS.map((format) => ({
              value: format,
              label: SPREADSHEET_FORMAT_LABEL[format],
            }))}
            onChange={(format) => patch({ format })}
          />
        </Field>
        {value.format === 'csv' ? (
          <Hint>
            One CSV per sheet that holds something; a workbook with several becomes a folder of
            them. Formulas give the values they last showed.
          </Hint>
        ) : (
          <span role="note" data-testid="values-only-note" className="text-[12px] text-muted">
            Values only: formulas give the values they last showed; formatting, charts and macros
            are not kept.
          </span>
        )}
      </Row>

      {value.format === 'csv' && (
        <Row label="Safety">
          <Checkbox
            checked={value.guardFormulas}
            onChange={(guardFormulas) => patch({ guardFormulas })}
          >
            Stop text from running as a formula
          </Checkbox>
          <Hint>
            A cell that starts with = + - or @ gets an apostrophe in front, so Excel shows it
            instead of running it. Numbers such as -5 are left as they are.
          </Hint>
        </Row>
      )}

      <Row label="Cleanup">
        <Checkbox checked={value.trimSpaces} onChange={(trimSpaces) => patch({ trimSpaces })}>
          Trim spaces
        </Checkbox>
        <Checkbox
          checked={value.dropBlankRows}
          onChange={(dropBlankRows) => patch({ dropBlankRows })}
        >
          Drop blank rows
        </Checkbox>
        <Checkbox
          checked={value.removeDuplicates}
          onChange={(removeDuplicates) => patch({ removeDuplicates })}
        >
          Remove duplicate rows
        </Checkbox>
        <Hint>
          Spaces at either end of a cell. A duplicate is the same in every cell; the first is kept.
        </Hint>
      </Row>
    </div>
  );
}
