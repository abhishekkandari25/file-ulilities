import { useEffect, useState } from 'react';
import { NavRail } from './app/NavRail';
import { TOOL_NAV, type PageId } from './app/nav';
import { AboutPage } from './pages/AboutPage';
import { AddOnsPage } from './pages/AddOnsPage';
import { PlannedPage } from './pages/PlannedPage';
import { useSettingsStore } from './store/settings';
import { ImagesPage } from './tools/images/ImagesPage';
import { PdfCompressPage } from './tools/pdf-compress/PdfCompressPage';
import { UnlockPage } from './tools/unlock/UnlockPage';
import { VideoPage } from './tools/video/VideoPage';

function Page({ page, onSelect }: { page: PageId; onSelect(page: PageId): void }) {
  switch (page) {
    case 'images':
      return <ImagesPage />;
    case 'unlock':
      return <UnlockPage />;
    case 'pdf-compress':
      return <PdfCompressPage />;
    case 'video':
      return <VideoPage onOpenAddOns={() => onSelect('add-ons')} />;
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
