import { useCallback, useEffect, useState } from 'react';

export type AppRoute =
  | { name: 'decks' }
  | { name: 'library' }
  | { name: 'study'; deckId: string }
  | { name: 'add'; noteId?: string; presetDeckId?: string }
  | { name: 'stats' }
  | { name: 'settings' };

function parseHash(rawHash: string): AppRoute {
  const cleaned = rawHash.replace(/^#/, '') || '/decks';
  const [pathPart, queryPart] = cleaned.split('?');
  const segments = pathPart.split('/').filter(Boolean);

  if (segments[0] === 'library') {
    return { name: 'library' };
  }
  if (segments[0] === 'study' && segments[1]) {
    return { name: 'study', deckId: decodeURIComponent(segments[1]) };
  }
  if (segments[0] === 'add') {
    const params = new URLSearchParams(queryPart ?? '');
    const presetDeckId = params.get('deck') ?? undefined;
    const noteId = segments[1] ? decodeURIComponent(segments[1]) : undefined;
    return { name: 'add', noteId, presetDeckId };
  }
  if (segments[0] === 'stats') {
    return { name: 'stats' };
  }
  if (segments[0] === 'settings') {
    return { name: 'settings' };
  }
  return { name: 'decks' };
}

export function routeToHash(route: AppRoute): string {
  switch (route.name) {
    case 'decks':
      return '#/decks';
    case 'library':
      return '#/library';
    case 'study':
      return `#/study/${encodeURIComponent(route.deckId)}`;
    case 'add': {
      const base = route.noteId ? `#/add/${encodeURIComponent(route.noteId)}` : '#/add';
      return route.presetDeckId ? `${base}?deck=${encodeURIComponent(route.presetDeckId)}` : base;
    }
    case 'stats':
      return '#/stats';
    case 'settings':
      return '#/settings';
  }
}

export function useHashRoute(): {
  route: AppRoute;
  navigate: (next: AppRoute) => void;
} {
  const [route, setRoute] = useState<AppRoute>(() => {
    if (typeof window === 'undefined') return { name: 'decks' };
    return parseHash(window.location.hash);
  });

  useEffect(() => {
    if (!window.location.hash) {
      window.history.replaceState(null, '', '#/decks');
    }
    const handleHashChange = () => {
      setRoute(parseHash(window.location.hash));
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigate = useCallback((next: AppRoute) => {
    const hash = routeToHash(next);
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    } else {
      setRoute(next);
    }
  }, []);

  return { route, navigate };
}
