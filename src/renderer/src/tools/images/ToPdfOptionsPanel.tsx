import { FILE_NAME_PART } from '@shared/output-rules';
import { imagesToPdfManifest, type ImagesToPdfOptions } from '@shared/tools/images-to-pdf';
import { Checkbox, Field, NumberField, Select, TextField } from '../../components/ui';
import { deepEqual } from '../../lib/deep-equal';

const PAGE_SIZES: ReadonlyArray<{ value: ImagesToPdfOptions['pageSize']; label: string }> = [
  { value: 'fit', label: 'Same as each image' },
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'US Letter' },
];

const ORIENTATIONS: ReadonlyArray<{ value: ImagesToPdfOptions['orientation']; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'portrait', label: 'Portrait' },
  { value: 'landscape', label: 'Landscape' },
];

const CUSTOM = 'custom';
const presets = imagesToPdfManifest.presets;

const isFileName = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 120 && FILE_NAME_PART.test(trimmed);
};

interface Props {
  value: ImagesToPdfOptions;
  onChange(next: ImagesToPdfOptions): void;
}

export function ToPdfOptionsPanel({ value, onChange }: Props) {
  const patch = (changes: Partial<ImagesToPdfOptions>): void => onChange({ ...value, ...changes });
  // The file name is the user's own; presets only differ in layout and quality.
  const preset = presets.find((candidate) =>
    deepEqual({ ...candidate.options, fileName: value.fileName }, value),
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Field label="Preset">
          <Select
            label="Preset"
            value={preset?.id ?? CUSTOM}
            options={[
              ...presets.map((p) => ({ value: p.id, label: p.label })),
              ...(preset ? [] : [{ value: CUSTOM, label: 'Custom' }]),
            ]}
            onChange={(id) => {
              const chosen = presets.find((p) => p.id === id);
              if (chosen) onChange({ ...chosen.options, fileName: value.fileName });
            }}
          />
        </Field>

        <Field label="File name">
          <TextField
            label="PDF file name"
            value={value.fileName}
            validate={isFileName}
            onCommit={(fileName) => patch({ fileName: fileName.trim() })}
            className="w-40"
          />
          <span className="text-[12px] text-muted">.pdf</span>
        </Field>

        <Field label="Page">
          <Select
            label="Page size"
            value={value.pageSize}
            options={PAGE_SIZES}
            onChange={(pageSize) => patch({ pageSize })}
          />
          <Select
            label="Page orientation"
            value={value.orientation}
            options={ORIENTATIONS}
            disabled={value.pageSize === 'fit'}
            onChange={(orientation) => patch({ orientation })}
          />
        </Field>

        <Field label="Margin">
          <NumberField
            label="Page margin in millimetres"
            value={value.marginMm}
            min={0}
            max={50}
            onCommit={(marginMm) => patch({ marginMm: marginMm ?? 0 })}
            className="w-14"
          />
          <span className="text-[12px] text-muted">mm</span>
        </Field>

        <Field label="Images">
          <Checkbox checked={value.recompress} onChange={(recompress) => patch({ recompress })}>
            Re-encode as JPEG
          </Checkbox>
          <NumberField
            label="JPEG quality"
            value={value.quality}
            min={1}
            max={100}
            disabled={!value.recompress}
            onCommit={(quality) => patch({ quality: quality ?? 80 })}
            className="w-12"
          />
        </Field>
      </div>
      <p className="text-[12px] text-faint">
        One image per page, in the order shown below. Drag a row by its handle to reorder, or sort
        the list.
        {value.recompress
          ? ' Re-encoding shrinks the PDF and loses a little quality.'
          : ' JPEG and PNG images are embedded untouched.'}
      </p>
    </div>
  );
}
