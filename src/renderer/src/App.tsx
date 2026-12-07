import { useEffect, useState } from 'react';
import { NavRail } from './app/NavRail';
import { TOOL_NAV, type PageId } from './app/nav';
import { AboutPage } from './pages/AboutPage';
import { AddOnsPage } from './pages/AddOnsPage';
import { PlannedPage } from './pages/PlannedPage';
import { useSettingsStore } from './store/settings';
import { ArchivesPage } from './tools/archives/ArchivesPage';
import { AudioPage } from './tools/audio/AudioPage';
import { ImagesPage } from './tools/images/ImagesPage';
import { PdfPage } from './tools/pdf/PdfPage';
import { ProtectPage } from './tools/protect/ProtectPage';
import { SpreadsheetsPage } from './tools/spreadsheets/SpreadsheetsPage';
import { UnlockPage } from './tools/unlock/UnlockPage';
import { VideoPage } from './tools/video/VideoPage';
import { WatermarkPage } from './tools/watermark/WatermarkPage';

function Page({ page, onSelect }: { page: PageId; onSelect(page: PageId): void }) {
  switch (page) {
    case 'images':
      return <ImagesPage />;
    case 'unlock':
      return <UnlockPage />;
    case 'protect':
      return <ProtectPage />;
    case 'watermark':
      return <WatermarkPage />;
    case 'pdf':
      return <PdfPage onOpenAddOns={() => onSelect('add-ons')} />;
    case 'video':
      return <VideoPage onOpenAddOns={() => onSelect('add-ons')} />;
    case 'archives':
      return <ArchivesPage />;
    case 'audio':
      return <AudioPage onOpenAddOns={() => onSelect('add-ons')} />;
    case 'spreadsheets':
      return <SpreadsheetsPage />;
    case 'add-ons':
      return <AddOnsPage />;
    case 'about':
      return <AboutPage />;
    default: {
      const item = TOOL_NAV.find((candidate) => candidate.id === page);
      return item ? <PlannedPage page={page} icon={item.icon} /> : null;
    }
  }
}

export function App() {
  const [page, setPage] = useState<PageId>('images');
  const loaded = useSettingsStore((state) => state.loaded);

  // A file dropped outside a drop target must not make the window navigate to it.
  useEffect(() => {
    const block = (event: DragEvent): void => event.preventDefault();
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  if (!loaded) return null;

  return (
    <div className="flex h-full">
      <NavRail page={page} onSelect={setPage} />
      <main className="flex min-w-0 flex-1 flex-col">
        <Page page={page} onSelect={setPage} />
      </main>
    </div>
  );
}
