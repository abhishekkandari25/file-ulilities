import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { connectAddonsStore } from './store/addons';
import { connectDataPacksStore } from './store/data-packs';
import { connectQueueStore } from './store/queue';
import { useSettingsStore } from './store/settings';
import './styles.css';

// Outside React on purpose: these must run exactly once per page load.
void connectQueueStore();
void connectAddonsStore();
void connectDataPacksStore();
void useSettingsStore.getState().load();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
