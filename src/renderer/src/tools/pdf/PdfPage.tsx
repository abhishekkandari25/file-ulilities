import { useState } from 'react';
import type { ToolId } from '@shared/tools';
import { PageHeader } from '../../app/PageHeader';
import { Segmented } from '../../components/ui';
import { ExtractTextWorkspace } from '../extract-text/ExtractTextWorkspace';
import { OfficeToPdfWorkspace } from '../office-to-pdf/OfficeToPdfWorkspace';
import { PdfCompressWorkspace } from '../pdf-compress/PdfCompressWorkspace';
import { PdfMergeWorkspace } from '../pdf-merge/PdfMergeWorkspace';
import { PdfNumberWorkspace } from '../pdf-number/PdfNumberWorkspace';
import { PdfOcrWorkspace } from '../pdf-ocr/PdfOcrWorkspace';
import { PdfPagesWorkspace } from '../pdf-pages/PdfPagesWorkspace';
import { PdfToImagesWorkspace } from '../pdf-to-images/PdfToImagesWorkspace';

type Tab = 'compress' | 'merge' | 'pages' | 'number' | 'images' | 'text' | 'office' | 'ocr';

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: 'compress', label: 'Compress' },
  { value: 'merge', label: 'Merge' },
  { value: 'pages', label: 'Pages' },
  { value: 'number', label: 'Page numbers' },
  { value: 'images', label: 'To images' },
  { value: 'text', label: 'To text' },
  { value: 'office', label: 'Office → PDF' },
  { value: 'ocr', label: 'Make searchable' },
];

const SUBTITLES: Record<Tab, string> = {
  compress: 'Makes smaller copies of PDFs. A copy that would not be smaller is never saved.',
  merge: 'Puts PDFs together into one, in the order of the list.',
  pages: 'Keeps, removes, turns or splits pages. Each PDF gets a new copy.',
  number: 'Adds page numbers, a date or other text at the top or bottom of every page, on copies.',
  images: 'Turns pages into PNG or JPEG images. The PDF is left as it is.',
  text: 'Saves the text of PDFs, scans and photos as plain text files.',
  office: 'Turns Word and PowerPoint files into PDFs, using LibreOffice.',
  ocr: 'Adds the text in scans and photos, so it can be searched and copied.',
};

/** The tool behind each tab, whose tour the header shows. */
const TOOLS: Record<Tab, ToolId> = {
  compress: 'pdf-compress',
  merge: 'pdf-merge',
  pages: 'pdf-pages',
  number: 'pdf-number',
  images: 'pdf-to-images',
  text: 'extract-text',
  office: 'office-to-pdf',
  ocr: 'pdf-ocr',
};

const isTab = (value: string | undefined): value is Tab => TABS.some((tab) => tab.value === value);

/** The PDF tools. Each keeps its own queue, so switching tabs loses nothing. */
export function PdfPage({
  initialTab,
  onOpenAddOns,
}: {
  initialTab?: string;
  onOpenAddOns(): void;
}) {
  const [tab, setTab] = useState<Tab>(isTab(initialTab) ? initialTab : 'compress');
  return (
    <>
      <PageHeader title="PDF" subtitle={SUBTITLES[tab]} tour={TOOLS[tab]} />
      {/* A row of their own: there are more tabs than fit beside the title. */}
      <div className="shrink-0 border-b border-line px-4 py-2">
        <Segmented<Tab> label="PDF tool" value={tab} options={TABS} onChange={setTab} />
      </div>
      {tab === 'compress' ? (
        <PdfCompressWorkspace />
      ) : tab === 'merge' ? (
        <PdfMergeWorkspace />
      ) : tab === 'pages' ? (
        <PdfPagesWorkspace />
      ) : tab === 'number' ? (
        <PdfNumberWorkspace />
      ) : tab === 'images' ? (
        <PdfToImagesWorkspace />
      ) : tab === 'text' ? (
        <ExtractTextWorkspace onOpenAddOns={onOpenAddOns} />
      ) : tab === 'office' ? (
        <OfficeToPdfWorkspace onOpenAddOns={onOpenAddOns} />
      ) : (
        <PdfOcrWorkspace onOpenAddOns={onOpenAddOns} />
      )}
    </>
  );
}
