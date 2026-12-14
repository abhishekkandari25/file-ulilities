import { useState } from 'react';
import { imagesManifest } from '@shared/tools/images';
import { imagesToPdfManifest } from '@shared/tools/images-to-pdf';
import { PageHeader } from '../../app/PageHeader';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Segmented } from '../../components/ui';
import { useToolOptions } from '../../store/settings';
import { ImageOptionsPanel } from './ImageOptionsPanel';
import { ToPdfOptionsPanel } from './ToPdfOptionsPanel';

type Tab = 'convert' | 'pdf';

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: 'convert', label: 'Compress & convert' },
  { value: 'pdf', label: 'Combine into PDF' },
];

function ConvertWorkspace() {
  const [options, setOptions] = useToolOptions(imagesManifest);
  return (
    <ToolWorkspace
      tool={imagesManifest}
      options={options}
      optionsPanel={<ImageOptionsPanel value={options} onChange={setOptions} />}
      startLabel="Start"
      dropHint="images or folders"
    />
  );
}

function PdfWorkspace() {
  const [options, setOptions] = useToolOptions(imagesToPdfManifest);
  return (
    <ToolWorkspace
      tool={imagesToPdfManifest}
      options={options}
      optionsPanel={<ToPdfOptionsPanel value={options} onChange={setOptions} />}
      startLabel="Create PDF"
      dropHint="images or folders"
    />
  );
}

/** Both image tools. Each keeps its own queue, so switching tabs loses nothing. */
export function ImagesPage({ initialTab }: { initialTab?: string }) {
  const [tab, setTab] = useState<Tab>(initialTab === 'pdf' ? 'pdf' : 'convert');
  return (
    <>
      <PageHeader
        title="Images"
        subtitle="Compress, resize, crop and convert in bulk, or combine images into one PDF."
        tour={tab === 'convert' ? 'images' : 'images-to-pdf'}
      >
        <Segmented<Tab> label="Image tool" value={tab} options={TABS} onChange={setTab} />
      </PageHeader>
      {tab === 'convert' ? <ConvertWorkspace /> : <PdfWorkspace />}
    </>
  );
}
