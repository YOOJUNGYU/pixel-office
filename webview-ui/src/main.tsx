import './index.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from './App.tsx';
import { startWardrobe } from './characters/outfit.js';
import { ReplacedPanel } from './lan/ReplacedPanel.js';
import { ServerPanel } from './lan/ServerPanel.js';
import { TranscriptWindow } from './lan/TranscriptWindow.js';
import { popoutFind, popoutId } from './lan/transcriptWindows.js';
import { Composer } from './mobile/Composer.js';
import { initPwa } from './pwa.js';
import { isBrowserRuntime } from './runtime';

async function main() {
  initPwa();
  // browserMock is for Vite dev mode only (UI prototyping without a server).
  // In standalone server mode, assets are loaded server-side and sent over WebSocket.
  if (isBrowserRuntime && import.meta.env.DEV) {
    const { initBrowserMock } = await import('./browserMock.js');
    await initBrowserMock();
  }
  const popout = popoutId();
  if (popout !== null) {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <TranscriptWindow id={popout} find={popoutFind()} footer={<Composer id={popout} />} />
      </StrictMode>,
    );
    return;
  }
  startWardrobe(); // the office page only: decodes the wardrobe art in the background
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
      {/* Dev has no server (browserMock): the transport never connects. */}
      {!import.meta.env.DEV && <ServerPanel />}
      {!import.meta.env.DEV && <ReplacedPanel />}
    </StrictMode>,
  );
}

main().catch(console.error);
