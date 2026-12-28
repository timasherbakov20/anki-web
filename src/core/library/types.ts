import type { SCHEMA_VERSION, CardState, Deck, Note, NoteType } from '../schema';

export interface LibraryCatalogDeck {
  id: string;
  title: string;
  description: string;
  language?: string;
  version: string;
  cardCount: number;
  noteCount: number;
  hasAudio: boolean;
  deckUrl: string;
  tags?: string[];
  updatedAt?: number;
}

export interface LibraryCatalog {
  schemaVersion: typeof SCHEMA_VERSION;
  libraryId: string;
  title: string;
  description?: string;
  updatedAt?: number;
  decks: LibraryCatalogDeck[];
}

export interface LibraryNoteEntry {
  remoteId: string;
  noteTypeId: string;
  fields: Record<string, string>;
  tags?: string[];
}

export interface LibraryMediaEntry {
  sha256: string;
  url: string;
  ext: string;
  mimeType: string;
  size: number;
  originalName?: string;
}

export interface LibraryDeckDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  libraryId: string;
  deckId: string;
  version: string;
  title: string;
  description?: string;
  hasAudio?: boolean;
  noteTypes?: NoteType[];
  notes: LibraryNoteEntry[];
  media?: LibraryMediaEntry[];
  updatedAt?: number;
}

export type LibraryInstallMode = 'copy' | 'subscribe';

export interface LibraryInstallBatch {
  deck: Deck;
  noteTypes: NoteType[];
  notes: Note[];
  cards: CardState[];
}

export interface LibrarySubscriptionUpdateResult {
  updatedDeck: Deck;
  noteTypesToUpsert: NoteType[];
  notesToUpdate: Note[];
  newNotes: Note[];
  newCards: CardState[];
  updatedCount: number;
  addedCount: number;
  unchangedCount: number;
}
