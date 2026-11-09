import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initApiClient } from './api/select';
import { App } from './App';
import { rememberBootPage } from './windows/codeLoad';
import { installUpdateNotice } from './windows/updateNotice';

// What this tab started from, before anything changes the page: a window whose
// code won't download compares it with the server's page to tell an update
// from a dropped connection.
rememberBootPage();
installUpdateNotice();

// The client first: fixture mode loads its books on demand.
void initApiClient().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
