import { useState } from 'react';
import { PageHeader } from '../../app/PageHeader';
import { Segmented } from '../../components/ui';
import { PdfCompressWorkspace } from '../pdf-compress/PdfCompressWorkspace';
import { PdfMergeWorkspace } from '../pdf-merge/PdfMergeWorkspace';
import { PdfPagesWorkspace } from '../pdf-pages/PdfPagesWorkspace';

type Tab = 'compress' | 'merge' | 'pages';

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: 'compress', label: 'Compress' },
  { value: 'merge', label: 'Merge' },
  { value: 'pages', label: 'Pages' },
];

const SUBTITLES: Record<Tab, string> = {
  compress: 'Makes smaller copies of PDFs. A copy that would not be smaller is never saved.',
  merge: 'Puts PDFs together into one, in the order of the list.',
  pages: 'Keeps, removes, turns or splits pages. Each PDF gets a new copy.',
};

/** The PDF tools. Each keeps its own queue, so switching tabs loses nothing. */
export function PdfPage() {
  const [tab, setTab] = useState<Tab>('compress');
  return (
    <>
      <PageHeader title="PDF" subtitle={SUBTITLES[tab]}>
        <Segmented<Tab> label="PDF tool" value={tab} options={TABS} onChange={setTab} />
      </PageHeader>
      {tab === 'compress' ? (
        <PdfCompressWorkspace />
      ) : tab === 'merge' ? (
        <PdfMergeWorkspace />
      ) : (
        <PdfPagesWorkspace />
      )}
    </>
  );
}
