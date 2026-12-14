import { useEffect, useState } from 'react';
import { NavRail } from './app/NavRail';
import { TOOL_NAV, type PageId, type View } from './app/nav';
import type { Feature } from './help/features';
import { TourLayer } from './help/TourLayer';
import { useTourStore } from './help/tour-store';
import { AboutPage } from './pages/AboutPage';
import { AddOnsPage } from './pages/AddOnsPage';
import { HelpPage } from './pages/HelpPage';
import { PlannedPage } from './pages/PlannedPage';
import { useSettingsStore } from './store/settings';
import { ArchivesPage } from './tools/archives/ArchivesPage';
import { AudioPage } from './tools/audio/AudioPage';
import { ImagesPage } from './tools/images/ImagesPage';
import { MetadataPage } from './tools/metadata/MetadataPage';
import { PdfPage } from './tools/pdf/PdfPage';
import { ProtectPage } from './tools/protect/ProtectPage';
import { SpreadsheetsPage } from './tools/spreadsheets/SpreadsheetsPage';
import { UnlockPage } from './tools/unlock/UnlockPage';
import { VideoPage } from './tools/video/VideoPage';
import { WatermarkPage } from './tools/watermark/WatermarkPage';

function Page({
  view,
  onSelect,
  onOpenFeature,
}: {
  view: View;
  onSelect(page: PageId): void;
  onOpenFeature(feature: Feature, tour: boolean): void;
}) {
  const { page, tab } = view;
  switch (page) {
    case 'images':
      return <ImagesPage initialTab={tab} />;
    case 'unlock':
      return <UnlockPage />;
    case 'protect':
      return <ProtectPage />;
    case 'watermark':
      return <WatermarkPage />;
    case 'metadata':
      return <MetadataPage />;
    case 'pdf':
      return <PdfPage initialTab={tab} onOpenAddOns={() => onSelect('add-ons')} />;
    case 'video':
      return <VideoPage initialTab={tab} onOpenAddOns={() => onSelect('add-ons')} />;
    case 'archives':
      return <ArchivesPage initialTab={tab} />;
    case 'audio':
      return <AudioPage onOpenAddOns={() => onSelect('add-ons')} />;
    case 'spreadsheets':
      return <SpreadsheetsPage />;
    case 'help':
      return <HelpPage onOpen={onOpenFeature} onOpenPage={onSelect} />;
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
  const [view, setView] = useState<View>({ page: 'images' });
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

  const select = (page: PageId): void => {
    // A tour asked for on the way to another tool is no longer wanted.
    useTourStore.getState().want(null);
    // Going to the page already open keeps the tab it is on.
    setView((current) => (current.page === page ? current : { page }));
  };

  const openFeature = (feature: Feature, tour: boolean): void => {
    useTourStore.getState().want(tour ? feature.id : null);
    setView({ page: feature.page, tab: feature.tab });
  };

  return (
    <div className="flex h-full">
      <NavRail page={view.page} onSelect={select} />
      <main className="flex min-w-0 flex-1 flex-col">
        <Page view={view} onSelect={select} onOpenFeature={openFeature} />
      </main>
      <TourLayer />
    </div>
  );
}
