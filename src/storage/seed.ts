import {
  DEFAULT_NOTE_TYPES,
  DEFAULT_SETTINGS,
  DEFAULT_SM2_PRESET,
  SCHEMA_VERSION,
  createId,
  createInitialCardState,
  expectedCardOrdinals,
  getStudyDay,
  type CardState,
  type Deck,
  type Note,
  type RevlogEntry,
  type Tombstone,
} from '../core';

export interface SeedPayload {
  decks: Deck[];
  pinnedDeckIds: string[];
  notes: Note[];
  cards: CardState[];
  revlog: RevlogEntry[];
  tombstones: Tombstone[];
  metaUpdatedAt: number;
  noteTypes: typeof DEFAULT_NOTE_TYPES;
  presets: Array<typeof DEFAULT_SM2_PRESET>;
  settings: typeof DEFAULT_SETTINGS;
  schemaVersion: typeof SCHEMA_VERSION;
}

const DAY_MS = 86_400_000;

export function buildDemoSeed(nowMs = Date.now()): SeedPayload {
  const rolloverHour = DEFAULT_SETTINGS.rolloverHour;
  const today = getStudyDay(nowMs, rolloverHour);

  const decks: Deck[] = [
    {
      id: 'deck-en',
      name: 'Английский',
      parentId: null,
      presetId: DEFAULT_SM2_PRESET.id,
      description: 'Базовая лексика и живые конструкции для ежедневной практики',
      sortOrder: 0,
      createdAt: nowMs - 21 * DAY_MS,
      updatedAt: nowMs - 2 * DAY_MS,
    },
    {
      id: 'deck-en-vocab',
      name: 'Разговорная лексика',
      parentId: 'deck-en',
      presetId: DEFAULT_SM2_PRESET.id,
      description: 'Двусторонние англо-русские карточки с примерами контекста',
      sortOrder: 1,
      createdAt: nowMs - 21 * DAY_MS,
      updatedAt: nowMs - DAY_MS,
    },
    {
      id: 'deck-en-idioms',
      name: 'Фразовые и Cloze',
      parentId: 'deck-en',
      presetId: DEFAULT_SM2_PRESET.id,
      description: 'Пропуски для запоминания предлогов, идиом и устойчивых фраз',
      sortOrder: 2,
      createdAt: nowMs - 14 * DAY_MS,
      updatedAt: nowMs - DAY_MS,
    },
    {
      id: 'deck-cs',
      name: 'Память и алгоритмы',
      parentId: null,
      presetId: DEFAULT_SM2_PRESET.id,
      description: 'Короткие карточки по интервальным повторениям и устройству веба',
      sortOrder: 3,
      createdAt: nowMs - 10 * DAY_MS,
      updatedAt: nowMs - DAY_MS,
    },
  ];

  const vocabItems: Array<[string, string, string, string, string[]]> = [
    [
      'resilient',
      'устойчивый, жизнестойкий',
      'Our offline-first app stays <b>resilient</b> even without a signal.',
      'Обычно о системах, людях или привычках.',
      ['en', 'adj'],
    ],
    [
      'concise',
      'лаконичный, краткий и точный',
      'Keep card prompts <b>concise</b> so reviews feel effortless.',
      'Антоним: verbose.',
      ['en', 'adj'],
    ],
    [
      'effortless',
      'лёгкий, без усилий',
      'Daily spaced repetition makes recall feel almost <b>effortless</b>.',
      '',
      ['en', 'adj'],
    ],
    [
      'threshold',
      'порог, предел',
      'Lowering the difficulty <b>threshold</b> helps build a habit.',
      'Часто в выражениях: pain threshold, threshold of certainty.',
      ['en', 'noun'],
    ],
    [
      'subtle',
      'тонкий, едва заметный',
      'There is a <b>subtle</b> shift between light and dark surfaces.',
      'Буква b не произносится: /ˈsʌt.əl/.',
      ['en', 'adj'],
    ],
    [
      'tangible',
      'осязаемый, реальный',
      'Seeing a 14-day streak gives <b>tangible</b> motivation.',
      '',
      ['en', 'adj'],
    ],
    [
      'leverage',
      'эффективно использовать, рычаг',
      'We <b>leverage</b> IndexedDB to store notes directly on the device.',
      'В бизнесе и разработке часто как глагол.',
      ['en', 'verb'],
    ],
    [
      'reluctant',
      'неохотный, колеблющийся',
      'He was <b>reluctant</b> to skip his morning review session.',
      'После прилагательного обычно идёт to + V.',
      ['en', 'adj'],
    ],
  ];

  const clozeEnglish: Array<[string, string, string[]]> = [
    [
      'To {{c1::run out of::фразовый глагол}} time means to have no time left.',
      'Пример: We ran out of coffee before the call.',
      ['en', 'phrasal'],
    ],
    [
      'She decided to {{c1::put off::отложить}} the meeting until Friday.',
      'Синоним: postpone.',
      ['en', 'phrasal'],
    ],
    [
      'Good design is as much about what you {{c1::leave out::исключаете}} as what you include.',
      'Фразовый глагол leave out — не включать, опускать.',
      ['en', 'cloze'],
    ],
    [
      'If you {{c1::look up}} a word in context, you remember it {{c2::twice as fast::как быстро?}}.',
      'Два независимых пропуска создают две карточки.',
      ['en', 'cloze'],
    ],
  ];

  const csNotes: Array<{
    kind: 'basic' | 'cloze';
    front?: string;
    back?: string;
    example?: string;
    text?: string;
    extra?: string;
    tags: string[];
  }> = [
    {
      kind: 'cloze',
      text: 'В алгоритме SM-2 минимальный коэффициент лёгкости (ease factor) ограничен значением {{c1::1.3::число}}.',
      extra: 'Ниже 1.3 интервалы практически перестают расти («ease hell»).',
      tags: ['srs', 'sm2'],
    },
    {
      kind: 'cloze',
      text: 'Смена учебного дня в {{c1::04:00}} локального времени помогает не рвать {{c2::серию повторений}} при позднем обучении.',
      extra: 'Параметр rolloverHour можно изменить в разделе «Настройки».',
      tags: ['srs', 'ux'],
    },
    {
      kind: 'basic',
      front: 'Зачем отделять <code>Note</code> от <code>CardState</code>?',
      back: 'Из одной заметки генерируются несколько карточек (прямая, обратная, cloze), у каждой — собственное расписание повторений.',
      example: 'Правка текста заметки не сбрасывает историю интервалов.',
      tags: ['architecture'],
    },
  ];

  const notes: Note[] = [];
  const cards: CardState[] = [];
  let newOrder = 1;

  const pushNote = (
    deckId: string,
    noteTypeId: string,
    fields: Record<string, string>,
    tags: string[],
    createdOffsetDays: number,
  ) => {
    const createdAt = nowMs - createdOffsetDays * DAY_MS;
    const fieldUpdatedAt: Record<string, number> = {};
    for (const k of Object.keys(fields)) {
      fieldUpdatedAt[k] = createdAt;
    }
    const note: Note = {
      id: `note_${createId('n').slice(2, 10)}`,
      deckId,
      noteTypeId,
      fields,
      fieldUpdatedAt,
      tags,
      createdAt,
      updatedAt: createdAt,
    };
    notes.push(note);

    const noteType = DEFAULT_NOTE_TYPES.find((nt) => nt.id === noteTypeId)!;
    const ordinals = expectedCardOrdinals(note, noteType);
    for (const ord of ordinals) {
      cards.push(
        createInitialCardState({
          id: `card_${createId('c').slice(2, 10)}`,
          noteId: note.id,
          deckId,
          templateOrdinal: ord,
          newOrder: newOrder++,
          startingEase: DEFAULT_SM2_PRESET.startingEase,
          nowMs: createdAt,
        }),
      );
    }
    return note;
  };

  vocabItems.forEach(([front, back, example, noteText, tags], idx) => {
    pushNote(
      'deck-en-vocab',
      'nt-basic-reversed',
      { Front: front, Back: back, Example: example, Note: noteText },
      tags,
      14 - idx,
    );
  });

  clozeEnglish.forEach(([text, extra, tags], idx) => {
    pushNote('deck-en-idioms', 'nt-cloze', { Text: text, Extra: extra }, tags, 10 - idx);
  });

  csNotes.forEach((item, idx) => {
    if (item.kind === 'cloze') {
      pushNote(
        'deck-cs',
        'nt-cloze',
        { Text: item.text ?? '', Extra: item.extra ?? '' },
        item.tags,
        8 - idx,
      );
    } else {
      pushNote(
        'deck-cs',
        'nt-basic',
        { Front: item.front ?? '', Back: item.back ?? '', Example: item.example ?? '', Note: '' },
        item.tags,
        5 - idx,
      );
    }
  });

  // Распределяем часть карточек по состояниям review / learning, чтобы сразу был живой экран
  const reviewConfigs: Array<{ index: number; dueOffset: number; ivl: number; ease: number; reps: number }> = [
    { index: 0, dueOffset: 0, ivl: 6, ease: 2.5, reps: 4 },
    { index: 1, dueOffset: -1, ivl: 4, ease: 2.35, reps: 3 },
    { index: 2, dueOffset: 0, ivl: 3, ease: 2.5, reps: 3 },
    { index: 4, dueOffset: 1, ivl: 8, ease: 2.65, reps: 5 },
    { index: 5, dueOffset: 2, ivl: 12, ease: 2.5, reps: 5 },
    { index: 6, dueOffset: 4, ivl: 15, ease: 2.65, reps: 6 },
    { index: 16, dueOffset: 0, ivl: 2, ease: 2.5, reps: 2 },
    { index: 18, dueOffset: 3, ivl: 7, ease: 2.5, reps: 4 },
  ];

  for (const cfg of reviewConfigs) {
    const c = cards[cfg.index];
    if (!c) continue;
    c.state = 'review';
    c.newOrder = null;
    c.learningDueTs = null;
    c.reviewDueDay = today + cfg.dueOffset;
    c.intervalDays = cfg.ivl;
    c.easeFactor = cfg.ease;
    c.reps = cfg.reps;
    c.lastReviewTs = nowMs - Math.max(1, cfg.ivl - cfg.dueOffset) * DAY_MS;
    c.updatedAt = c.lastReviewTs;
  }

  // Одна карточка на этапе обучения (готова к повтору прямо сейчас)
  if (cards[3]) {
    cards[3].state = 'learning';
    cards[3].newOrder = null;
    cards[3].stepIndex = 1;
    cards[3].learningDueTs = nowMs - 2 * 60_000;
    cards[3].reviewDueDay = null;
    cards[3].reps = 1;
    cards[3].lastReviewTs = nowMs - 12 * 60_000;
    cards[3].updatedAt = cards[3].lastReviewTs;
  }

  // Синтетический revlog за последние 18 дней для красивого графика активности и retention
  const revlog: RevlogEntry[] = [];
  const dailyVolumes = [
    { offset: -17, count: 6 },
    { offset: -16, count: 4 },
    { offset: -14, count: 9 },
    { offset: -13, count: 5 },
    { offset: -12, count: 7 },
    { offset: -10, count: 11 },
    { offset: -9, count: 6 },
    { offset: -8, count: 4 },
    { offset: -6, count: 12 },
    { offset: -5, count: 8 },
    { offset: -4, count: 10 },
    { offset: -3, count: 5 },
    { offset: -2, count: 9 },
    { offset: -1, count: 7 },
    { offset: 0, count: 4 },
  ];

  const ratingPattern: Array<1 | 2 | 3 | 4> = [3, 3, 4, 3, 2, 3, 3, 1, 3, 4, 3, 3];
  let p = 0;

  for (const dayEntry of dailyVolumes) {
    const studyDay = today + dayEntry.offset;
    for (let i = 0; i < dayEntry.count; i++) {
      const card = cards[(p * 3 + i) % cards.length];
      const rating = ratingPattern[p % ratingPattern.length];
      const prevState = i === 0 && dayEntry.offset < -5 ? 'new' : 'review';
      const ts = nowMs + dayEntry.offset * DAY_MS - i * 45_000;
      revlog.push({
        id: `rev_seed_${p}`,
        cardId: card.id,
        noteId: card.noteId,
        deckId: card.deckId,
        rating,
        prevState,
        nextState: rating === 1 ? 'relearning' : 'review',
        prevIntervalDays: prevState === 'new' ? 0 : 4,
        nextIntervalDays: rating === 1 ? 1 : rating === 4 ? 12 : 8,
        prevEaseFactor: 2.5,
        nextEaseFactor: rating === 1 ? 2.3 : rating === 4 ? 2.65 : 2.5,
        elapsedMs: 3200 + (p % 7) * 900,
        studyDay,
        timestamp: ts,
        scheduler: 'sm2',
      });
      p++;
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    decks,
    pinnedDeckIds: ['deck-en-vocab'],
    noteTypes: DEFAULT_NOTE_TYPES.map((nt) => ({ ...nt, updatedAt: nowMs })),
    presets: [{ ...DEFAULT_SM2_PRESET, updatedAt: nowMs }],
    settings: { ...DEFAULT_SETTINGS, updatedAt: nowMs },
    notes,
    cards,
    revlog,
    tombstones: [],
    metaUpdatedAt: nowMs,
  };
}
