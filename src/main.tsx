import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './pwa';
import App from './App';
import { ensureBuiltIns } from './db/db';
import { startSync } from './sync/controller';
import { finishSplash } from './splash';
import { DEMO } from './demo/mode';

const root = createRoot(document.getElementById('root')!);

ensureBuiltIns()
  .catch((e) => console.error('Could not prepare built-in templates', e))
  .finally(() => {
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    finishSplash();
    // The demo never syncs.
    if (!DEMO) void startSync();
    // Ask the browser not to clear the library (and unsent changes) when the device runs low on space.
    if (!DEMO) void navigator.storage?.persist?.().catch(() => undefined);
  });
