export const SCHEMA_VERSION = 1;

export type ThemeMode = 'auto' | 'light' | 'dark';
export type SchedulerKind = 'sm2' | 'fsrs';
export type CardStateKind = 'new' | 'learning' | 'review' | 'relearning';
export type Rating = 1 | 2 | 3 | 4; // 1: Снова, 2: Трудно, 3: Хорошо, 4: Легко

export type NoteTypeKind = 'basic' | 'basic_reversed' | 'cloze';

export interface CardTemplate {
  ordinal: number;
  name: string;
  front: string;
  back: string;
}

export interface NoteType {
  id: string;
  name: string;
  kind: NoteTypeKind;
  fields: string[];
  templates: CardTemplate[];
  updatedAt: number;
}

export interface Sm2Preset {
  id: string;
  name: string;
  /** Шаги обучения новых карточек (в минутах) */
  learningSteps: number[];
  /** Шаги переучивания после забывания (в минутах) */
  relearningSteps: number[];
  /** Интервал выпуска карточки после последнего шага обучения (дни) */
  graduatingInterval: number;
  /** Интервал при нажатии «Легко» на новой/учебной карточке (дни) */
  easyInterval: number;
  /** Начальный коэффициент лёгкости */
  startingEase: number;
  /** Множитель при нажатии «Легко» на повторении */
  easyBonus: number;
  /** Множитель при нажатии «Трудно» на повторении */
  hardIntervalMultiplier: number;
  /** Общий модификатор интервала */
  intervalModifier: number;
  /** Максимальный интервал (дни) */
  maximumInterval: number;
  /** Доля прежнего интервала при забывании карточки (0..1) */
  lapseNewInterval: number;
  /** Минимальный интервал после забывания (дни) */
  minimumInterval: number;
  /** Лимит новых карточек в день */
  newCardsPerDay: number;
  /** Лимит повторов в день */
  maxReviewsPerDay: number;
  /** Усыплять новые соседние карточки той же заметки */
  buryNewSiblings: boolean;
  /** Усыплять повторяемые соседние карточки той же заметки */
  buryReviewSiblings: boolean;
  /** Небольшой случайный разброс интервалов */
  fuzzEnabled: boolean;
  updatedAt: number;
}

export interface DeckSource {
  libraryId: string;
  /** URL каталога index.json (относительный ./library/index.json или https://...) */
  libraryUrl: string;
  remoteDeckId: string;
  remoteVersion: string;
  subscribedAt: number;
  lastCheckedAt?: number;
}

export interface Deck {
  id: string;
  name: string;
  parentId: string | null;
  presetId: string;
  description?: string;
  sortOrder: number;
  /** Признак подписки на колоду из публичной библиотеки */
  source?: DeckSource;
  createdAt: number;
  updatedAt: number;
}

export interface Note {
  id: string;
  deckId: string;
  noteTypeId: string;
  fields: Record<string, string>;
  /** Временные метки изменения по каждому полю для будущего field-level 3-way merge */
  fieldUpdatedAt: Record<string, number>;
  tags: string[];
  /** Устойчивый идентификатор Anki для дедупликации повторного импорта .apkg */
  guid?: string;
  createdAt: number;
  updatedAt: number;
}

/** Задел для будущего подключения FSRS */
export interface FsrsState {
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  lastReviewTs: number | null;
}

export interface CardState {
  id: string;
  noteId: string;
  deckId: string;
  templateOrdinal: number;
  state: CardStateKind;
  /** Порядковый номер в очереди новых карточек */
  newOrder: number | null;
  /** Unix ms для карточек в состоянии learning / relearning */
  learningDueTs: number | null;
  /** Номер учебного дня от epoch для карточек в состоянии review */
  reviewDueDay: number | null;
  stepIndex: number;
  intervalDays: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  suspended: boolean;
  /** Если карточка усыплена (bury), храним учебный день, до которого она скрыта */
  buriedUntilDay: number | null;
  scheduler: SchedulerKind;
  fsrs?: FsrsState;
  lastReviewTs: number | null;
  updatedAt: number;
}

export interface RevlogEntry {
  id: string;
  cardId: string;
  noteId: string;
  deckId: string;
  rating: Rating;
  prevState: CardStateKind;
  nextState: CardStateKind;
  prevIntervalDays: number;
  nextIntervalDays: number;
  prevEaseFactor: number;
  nextEaseFactor: number;
  elapsedMs: number;
  studyDay: number;
  timestamp: number;
  scheduler: SchedulerKind;
}

export type TombstoneEntity = 'deck' | 'note' | 'card' | 'preset' | 'noteType';

export interface Tombstone {
  entity: TombstoneEntity;
  id: string;
  deletedAt: number;
}

export interface AppSettings {
  theme: ThemeMode;
  /** Час смены учебного дня по локальному времени (0..23, по умолчанию 4) */
  rolloverHour: number;
  showKeyboardHints: boolean;
  defaultPresetId: string;
  autoPlayAudio: boolean;
  /** Автовоспроизведение аудио при показе обратной стороны карточки */
  autoPlayAudioBack?: boolean;
  /** Пользовательские URL публичных каталогов index.json (https://...) */
  customLibraryUrls?: string[];
  updatedAt: number;
}

export interface MediaRef {
  sha256: string;
  /** Относительный путь в репозитории GitHub: media/{h0h1}/{sha256}.{ext} */
  path: string;
  mimeType: string;
  size: number;
  originalName: string;
  createdAt: number;
}

export interface MediaIndexEntry {
  sha256: string;
  path: string;
  ext: string;
  mimeType: string;
  size: number;
  originalNames: string[];
  createdAt: number;
}

export type MediaQueueStatus = 'pending' | 'blob_uploaded' | 'committed' | 'error';

export interface MediaQueueItem {
  sha256: string;
  path: string;
  ext: string;
  mimeType: string;
  size: number;
  status: MediaQueueStatus;
  gitBlobSha?: string;
  retries: number;
  lastError?: string | null;
  updatedAt: number;
}

// === Шардированная структура JSON v1 для GitHub-синхронизации (Этап 2/3) ===

export interface MetaDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  /** Уникальный идентификатор коллекции для защиты от случайного смешивания разных баз */
  collectionId?: string;
  /** Признак нетронутой демо-коллекции (для плавного первого подключения второго устройства) */
  isDemoSeed?: boolean;
  /** Карта шардов заметок: deckId -> список путей (data/decks/{deckId}.json или p000.json...) */
  shards?: Record<string, string[]>;
  /** Реестр медиафайлов по SHA-256 (метаданные без бинарных Blob) */
  mediaIndex?: Record<string, MediaIndexEntry>;
  decks: Deck[];
  noteTypes: NoteType[];
  presets: Sm2Preset[];
  pinnedDeckIds: string[];
  settings: AppSettings;
  updatedAt: number;
}

export interface DeckNotesDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  deckId: string;
  notes: Note[];
  updatedAt: number;
}

export interface DeckSrsDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  deckId: string;
  cards: CardState[];
  updatedAt: number;
}

export interface RevlogShardDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  /** Ключ шарда вида YYYY-MM */
  month: string;
  entries: RevlogEntry[];
  updatedAt: number;
}

export interface TombstonesDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  items: Tombstone[];
  updatedAt: number;
}

export interface FullBackupDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  exportedAt: number;
  meta: MetaDocument;
  decks: Record<string, DeckNotesDocument>;
  srs: Record<string, DeckSrsDocument>;
  revlog: Record<string, RevlogShardDocument>;
  tombstones: TombstonesDocument;
}

export interface UndoRecord {
  cardBefore: CardState;
  buriedSiblingsBefore: CardState[];
  revlogId: string | null;
  deckId: string;
  studyDay: number;
  action: 'review' | 'bury' | 'suspend';
  createdAt: number;
}

export const DEFAULT_SM2_PRESET: Sm2Preset = {
  id: 'preset-default',
  name: 'Основной SM-2',
  learningSteps: [1, 10],
  relearningSteps: [10],
  graduatingInterval: 1,
  easyInterval: 4,
  startingEase: 2.5,
  easyBonus: 1.3,
  hardIntervalMultiplier: 1.2,
  intervalModifier: 1.0,
  maximumInterval: 3650,
  lapseNewInterval: 0.2,
  minimumInterval: 1,
  newCardsPerDay: 20,
  maxReviewsPerDay: 200,
  buryNewSiblings: true,
  buryReviewSiblings: true,
  fuzzEnabled: true,
  updatedAt: 0,
};

export const DEFAULT_NOTE_TYPES: NoteType[] = [
  {
    id: 'nt-basic',
    name: 'Базовая',
    kind: 'basic',
    fields: ['Front', 'Back', 'Example', 'Note'],
    templates: [
      {
        ordinal: 0,
        name: 'Прямая',
        front: '{{Front}}',
        back: '{{Back}}',
      },
    ],
    updatedAt: 0,
  },
  {
    id: 'nt-basic-reversed',
    name: 'Двусторонняя',
    kind: 'basic_reversed',
    fields: ['Front', 'Back', 'Example', 'Note'],
    templates: [
      {
        ordinal: 0,
        name: 'Прямая → Обратная',
        front: '{{Front}}',
        back: '{{Back}}',
      },
      {
        ordinal: 1,
        name: 'Обратная → Прямая',
        front: '{{Back}}',
        back: '{{Front}}',
      },
    ],
    updatedAt: 0,
  },
  {
    id: 'nt-cloze',
    name: 'Пропуски (Cloze)',
    kind: 'cloze',
    fields: ['Text', 'Extra'],
    templates: [
      {
        ordinal: 0,
        name: 'Cloze',
        front: '{{cloze:Text}}',
        back: '{{cloze:Text}}',
      },
    ],
    updatedAt: 0,
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'auto',
  rolloverHour: 4,
  showKeyboardHints: true,
  defaultPresetId: DEFAULT_SM2_PRESET.id,
  autoPlayAudio: true,
  autoPlayAudioBack: false,
  updatedAt: 0,
};
