import { useState } from 'react';
import { PageHeader } from '../../app/PageHeader';
import { Segmented } from '../../components/ui';
import { PdfCompressWorkspace } from '../pdf-compress/PdfCompressWorkspace';
import { PdfMergeWorkspace } from '../pdf-merge/PdfMergeWorkspace';
import { OfficeToPdfWorkspace } from '../office-to-pdf/OfficeToPdfWorkspace';
import { PdfOcrWorkspace } from '../pdf-ocr/PdfOcrWorkspace';
import { PdfPagesWorkspace } from '../pdf-pages/PdfPagesWorkspace';
import { PdfToImagesWorkspace } from '../pdf-to-images/PdfToImagesWorkspace';

type Tab = 'compress' | 'merge' | 'pages' | 'images' | 'office' | 'ocr';

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: 'compress', label: 'Compress' },
  { value: 'merge', label: 'Merge' },
  { value: 'pages', label: 'Pages' },
  { value: 'images', label: 'To images' },
  { value: 'office', label: 'Office → PDF' },
  { value: 'ocr', label: 'Make searchable' },
];

const SUBTITLES: Record<Tab, string> = {
  compress: 'Makes smaller copies of PDFs. A copy that would not be smaller is never saved.',
  merge: 'Puts PDFs together into one, in the order of the list.',
  pages: 'Keeps, removes, turns or splits pages. Each PDF gets a new copy.',
  images: 'Turns pages into PNG or JPEG images. The PDF is left as it is.',
  office: 'Turns Word and PowerPoint files into PDFs, using LibreOffice.',
  ocr: 'Adds the text in scans and photos, so it can be searched and copied.',
};

/** The PDF tools. Each keeps its own queue, so switching tabs loses nothing. */
export function PdfPage({ onOpenAddOns }: { onOpenAddOns(): void }) {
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
      ) : tab === 'pages' ? (
        <PdfPagesWorkspace />
      ) : tab === 'images' ? (
        <PdfToImagesWorkspace />
      ) : tab === 'office' ? (
        <OfficeToPdfWorkspace onOpenAddOns={onOpenAddOns} />
      ) : (
        <PdfOcrWorkspace onOpenAddOns={onOpenAddOns} />
      )}
    </>
  );
}
