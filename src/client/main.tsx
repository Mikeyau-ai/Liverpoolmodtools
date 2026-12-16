/** Web-view entry: shows the scoreboard or a single match centre depending on the post. */
import './index.css';

import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MatchCard, PostView } from '../shared/api.ts';
import { apiFetch, handedOverMatch } from './lib.ts';
import { MatchCenter } from './MatchCenter.tsx';
import { Scoreboard } from './Scoreboard.tsx';
import { Notice } from './ui.tsx';

/** Routes between scoreboard and match centre; match-thread posts open straight into their match. */
function App() {
  const [view, setView] = useState<PostView | null>(null);
  const [open, setOpen] = useState<MatchCard | null>(handedOverMatch);

  useEffect(() => {
    apiFetch<PostView>('/view')
      .then(setView)
      .catch(() => setView({ view: 'scoreboard' }));
  }, []);

  if (!view) return <Notice>Loading…</Notice>;
  if (view.view === 'match') {
    return <MatchCenter eventId={view.eventId} leagueSlug={view.leagueSlug} />;
  }
  if (open) {
    return <MatchCenter eventId={open.eventId} leagueSlug={open.leagueSlug} onBack={() => setOpen(null)} />;
  }
  return <Scoreboard onOpen={setOpen} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
