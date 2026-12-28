import type { CardState, Deck, MediaIndexEntry, Note, NoteType } from '../schema';

export type ApkgCollectionFormat = 'anki2' | 'anki21' | 'anki21b';

export interface ApkgDeckPreview {
  ankiDeckId: string;
  name: string;
  path: string;
  noteCount: number;
  cardCount: number;
  duplicateNoteCount: number;
  mediaCount: number;
  mediaBytes: number;
}

export interface ApkgMediaEntry {
  zipKey: string;
  originalName: string;
  size: number;
}

export interface ApkgAnalyzeResult {
  format: ApkgCollectionFormat;
  decks: ApkgDeckPreview[];
  totalNotes: number;
  totalCards: number;
  totalDuplicates: number;
  totalMediaFiles: number;
  totalMediaBytes: number;
  warnings: string[];
}

export interface ApkgImportOptions {
  selectedAnkiDeckIds: string[];
  importProgress: boolean;
  existingNoteGuids: string[];
  existingDecks: Array<{ id: string; name: string; parentId: string | null }>;
  defaultPresetId: string;
  startingEase: number;
  rolloverHour: number;
  maxNewOrder: number;
  baseUrl: string;
  wasmBinary?: ArrayBuffer;
}

export interface ApkgImportBatchPayload {
  decks: Deck[];
  noteTypes: NoteType[];
  notes: Note[];
  cards: CardState[];
  mediaIndexEntries: MediaIndexEntry[];
  processedNotes: number;
  totalNotes: number;
  skippedDuplicates: number;
}

export interface ApkgMediaChunkPayload {
  sha256: string;
  ext: string;
  mimeType: string;
  size: number;
  path: string;
  originalNames: string[];
  bytes: ArrayBuffer;
}

export type ApkgWorkerRequest =
  | {
      type: 'analyze';
      file: File;
      existingNoteGuids: string[];
      baseUrl: string;
      wasmBinary?: ArrayBuffer;
    }
  | {
      type: 'import';
      file: File;
      options: ApkgImportOptions;
    };

export type ApkgWorkerResponse =
  | { type: 'stage'; message: string; percent?: number }
  | { type: 'analyze_done'; result: ApkgAnalyzeResult }
  | { type: 'media_blob'; payload: ApkgMediaChunkPayload; current: number; total: number }
  | { type: 'import_batch'; payload: ApkgImportBatchPayload; current: number; total: number }
  | {
      type: 'import_done';
      summary: {
        decksCreated: number;
        noteTypesCreated: number;
        notesImported: number;
        cardsImported: number;
        skippedDuplicates: number;
        mediaExtracted: number;
        mediaBytes: number;
      };
    }
  | { type: 'error'; message: string };
