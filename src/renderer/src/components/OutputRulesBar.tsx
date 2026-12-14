import { FolderOpen } from 'lucide-react';
import { FILE_NAME_PART, type OutputRules } from '@shared/output-rules';
import { useOutputRules } from '../store/settings';
import { Button, Checkbox, Field, Select, TextField } from './ui';

const MODES: ReadonlyArray<{ value: OutputRules['mode']; label: string }> = [
  { value: 'subfolder', label: 'Subfolder next to originals' },
  { value: 'beside', label: 'Same folder as originals' },
  { value: 'folder', label: 'A folder I choose' },
];

const COLLISIONS: ReadonlyArray<{ value: OutputRules['collision']; label: string }> = [
  { value: 'number', label: 'Keep both (add a number)' },
  { value: 'skip', label: 'Skip the file' },
  { value: 'overwrite', label: 'Replace the earlier output' },
];

const isNamePart = (value: string): boolean => value.length <= 64 && FILE_NAME_PART.test(value);
const isFolderName = (value: string): boolean =>
  isNamePart(value) && value.trim() === value && value !== '' && value !== '.' && value !== '..';

/** Where outputs go and how they are named. Shared by every tool. */
export function OutputRulesBar() {
  const [rules, setRules] = useOutputRules();

  const chooseFolder = async (): Promise<void> => {
    const folder = await window.api.dialog.pickOutputFolder();
    if (folder) setRules({ folder, mode: 'folder' });
  };

  return (
    <section
      aria-label="Output"
      data-tour="output"
      className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-4 py-2.5"
    >
      <Field label="Save to">
        <Select
          label="Save to"
          value={rules.mode}
          options={MODES}
          onChange={(mode) => setRules({ mode })}
        />
        {rules.mode === 'subfolder' && (
          <TextField
            label="Subfolder name"
            value={rules.subfolderName}
            validate={isFolderName}
            onCommit={(subfolderName) => setRules({ subfolderName })}
            className="w-28"
          />
        )}
        {rules.mode === 'folder' && (
          <>
            <span
              className="max-w-64 truncate text-[12px] text-muted"
              title={rules.folder ?? undefined}
            >
              {rules.folder ?? 'No folder chosen'}
            </span>
            <Button
              className="h-7 px-2"
              icon={<FolderOpen size={13} />}
              onClick={() => void chooseFolder()}
            >
              Browse
            </Button>
          </>
        )}
      </Field>

      <Field label="Name">
        <TextField
          label="File name prefix"
          placeholder="prefix"
          value={rules.prefix}
          validate={isNamePart}
          onCommit={(prefix) => setRules({ prefix })}
          className="w-24"
        />
        <span className="text-[12px] text-faint">name</span>
        <TextField
          label="File name suffix"
          placeholder="suffix"
          value={rules.suffix}
          validate={isNamePart}
          onCommit={(suffix) => setRules({ suffix })}
          className="w-24"
        />
      </Field>

      <Field label="If it exists">
        <Select
          label="If the output already exists"
          value={rules.collision}
          options={COLLISIONS}
          onChange={(collision) => setRules({ collision })}
        />
      </Field>

      {rules.mode === 'folder' && (
        <Checkbox
          checked={rules.mirrorStructure}
          onChange={(mirrorStructure) => setRules({ mirrorStructure })}
        >
          Keep folder structure
        </Checkbox>
      )}

      <p className="basis-full text-[12px] text-faint">
        Originals are never modified or replaced
        {rules.mode === 'beside' && !rules.prefix && !rules.suffix
          ? '. With no prefix or suffix, outputs that would clash with an original get a number or are refused.'
          : '.'}
      </p>
    </section>
  );
}
