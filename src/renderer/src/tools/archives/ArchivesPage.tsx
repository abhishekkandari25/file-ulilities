import { useState } from 'react';
import { PageHeader } from '../../app/PageHeader';
import { Segmented } from '../../components/ui';
import { CreateZipWorkspace } from './CreateZipWorkspace';
import { ExtractWorkspace } from './ExtractWorkspace';

type Tab = 'create' | 'extract';

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: 'create', label: 'Create ZIP' },
  { value: 'extract', label: 'Extract' },
];

const SUBTITLES: Record<Tab, string> = {
  create: 'Puts files and folders together into one ZIP archive.',
  extract: 'Unpacks ZIP, 7z, RAR, TAR and other archives, each into a folder of its own.',
};

/** The archive tools. Each keeps its own queue, so switching tabs loses nothing. */
export function ArchivesPage({ initialTab }: { initialTab?: string }) {
  const [tab, setTab] = useState<Tab>(initialTab === 'extract' ? 'extract' : 'create');
  return (
    <>
      <PageHeader
        title="Archives"
        subtitle={SUBTITLES[tab]}
        tour={tab === 'create' ? 'archive-create' : 'archive-extract'}
      >
        <Segmented<Tab> label="Archive tool" value={tab} options={TABS} onChange={setTab} />
      </PageHeader>
      {tab === 'create' ? <CreateZipWorkspace /> : <ExtractWorkspace />}
    </>
  );
}
