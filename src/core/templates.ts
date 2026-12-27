import type { Note, NoteType } from './schema';

const CLOZE_REGEX = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
const SOUND_REGEX = /\[sound:([^\]]+)\]/g;
const FIELD_REGEX = /\{\{([a-zA-Z0-9_]+)\}\}/g;

export interface ClozeMatch {
  ordinal: number;
  answer: string;
  hint?: string;
}

/**
 * Извлекает уникальные отсортированные номера пропусков {{c1::...}}, {{c2::...}} (0-индексированные ординалы).
 */
export function extractClozeOrdinals(text: string): number[] {
  const set = new Set<number>();
  let match: RegExpExecArray | null;
  const regex = new RegExp(CLOZE_REGEX.source, 'g');
  while ((match = regex.exec(text)) !== null) {
    const idx = parseInt(match[1], 10);
    if (Number.isFinite(idx) && idx >= 1) {
      set.add(idx - 1);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Возвращает список ординалов карточек, которые должны существовать для заметки.
 */
export function expectedCardOrdinals(note: Note, noteType: NoteType): number[] {
  if (noteType.kind === 'cloze') {
    const textField = noteType.fields[0] ?? 'Text';
    const text = note.fields[textField] ?? '';
    const ordinals = extractClozeOrdinals(text);
    return ordinals.length > 0 ? ordinals : [];
  }
  if (noteType.kind === 'basic_reversed') {
    const front = (note.fields.Front ?? '').trim();
    const back = (note.fields.Back ?? '').trim();
    if (!front && !back) return [];
    if (!back) return [0];
    return [0, 1];
  }
  // basic
  return (note.fields.Front ?? '').trim() ? [0] : [];
}

/**
 * Извлекает ссылки на аудиофайлы вида [sound:filename.mp3].
 */
export function extractAudioRefs(text: string): string[] {
  const refs: string[] = [];
  let match: RegExpExecArray | null;
  const regex = new RegExp(SOUND_REGEX.source, 'g');
  while ((match = regex.exec(text)) !== null) {
    const name = match[1].trim();
    if (name) refs.push(name);
  }
  return refs;
}

function stripAudioTags(text: string): string {
  return text.replace(SOUND_REGEX, '').trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatClozeText(raw: string, activeOrdinal: number, reveal: boolean): string {
  const targetNumber = activeOrdinal + 1;
  return stripAudioTags(raw).replace(
    new RegExp(CLOZE_REGEX.source, 'g'),
    (_full, numStr: string, answer: string, hint?: string) => {
      const num = parseInt(numStr, 10);
      if (num === targetNumber) {
        if (reveal) {
          return `<mark class="cloze-reveal">${answer}</mark>`;
        }
        const placeholder = hint && hint.trim() ? hint.trim() : '...';
        return `<span class="cloze-blank">[${escapeHtml(placeholder)}]</span>`;
      }
      return answer;
    },
  );
}

function interpolateTemplate(template: string, fields: Record<string, string>): string {
  return template.replace(FIELD_REGEX, (_full, fieldName: string) => {
    return stripAudioTags(fields[fieldName] ?? '');
  });
}

export interface RenderedCard {
  frontHtml: string;
  backHtml: string;
  extraHtml: string;
  noteHtml: string;
  audioFront: string[];
  audioBack: string[];
  isCloze: boolean;
  isReversed: boolean;
}

/**
 * Рендерит HTML стороны вопроса и ответа для карточки.
 * Санитизация выполняется на слое отображения через DOMPurify.
 */
export function renderCardContent(
  note: Note,
  noteType: NoteType,
  ordinal: number,
): RenderedCard {
  if (noteType.kind === 'cloze') {
    const rawText = note.fields.Text ?? '';
    const extra = stripAudioTags(note.fields.Extra ?? '');
    const audio = extractAudioRefs(rawText);
    return {
      frontHtml: formatClozeText(rawText, ordinal, false),
      backHtml: formatClozeText(rawText, ordinal, true),
      extraHtml: extra,
      noteHtml: '',
      audioFront: audio,
      audioBack: extractAudioRefs(note.fields.Extra ?? ''),
      isCloze: true,
      isReversed: false,
    };
  }

  const template =
    noteType.templates.find((t) => t.ordinal === ordinal) ?? noteType.templates[0];
  const rawFront = interpolateTemplate(template?.front ?? '{{Front}}', note.fields);
  const rawBack = interpolateTemplate(template?.back ?? '{{Back}}', note.fields);
  const example = stripAudioTags(note.fields.Example ?? '');
  const extraNote = stripAudioTags(note.fields.Note ?? '');

  const frontFieldKey = template?.front.includes('Back') ? 'Back' : 'Front';
  const backFieldKey = template?.back.includes('Front') ? 'Front' : 'Back';

  return {
    frontHtml: rawFront,
    backHtml: rawBack,
    extraHtml: example,
    noteHtml: extraNote,
    audioFront: extractAudioRefs(note.fields[frontFieldKey] ?? ''),
    audioBack: [
      ...extractAudioRefs(note.fields[backFieldKey] ?? ''),
      ...extractAudioRefs(note.fields.Example ?? ''),
    ],
    isCloze: false,
    isReversed: ordinal > 0,
  };
}

/**
 * Удаляет HTML-теги и синтаксис [sound:...], возвращая плоский текст для поиска и превью.
 */
export function stripHtml(input: string): string {
  return input
    .replace(SOUND_REGEX, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getNoteSummaryText(note: Note, noteType: NoteType): {
  primary: string;
  secondary: string;
} {
  if (noteType.kind === 'cloze') {
    const raw = note.fields.Text ?? '';
    const cleaned = stripHtml(
      raw.replace(new RegExp(CLOZE_REGEX.source, 'g'), (_f, _n, ans: string) => ans),
    );
    return {
      primary: cleaned || 'Пустая cloze-заметка',
      secondary: stripHtml(note.fields.Extra ?? ''),
    };
  }
  return {
    primary: stripHtml(note.fields.Front ?? '') || 'Без текста',
    secondary: stripHtml(note.fields.Back ?? ''),
  };
}

export function buildDeckPathMap(
  decks: Array<{ id: string; name: string; parentId: string | null }>,
): Map<string, string> {
  const byId = new Map(decks.map((d) => [d.id, d]));
  const result = new Map<string, string>();

  for (const deck of decks) {
    const parts: string[] = [deck.name];
    let current = deck.parentId ? byId.get(deck.parentId) : undefined;
    let guard = 0;
    while (current && guard < 16) {
      parts.unshift(current.name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
      guard++;
    }
    result.set(deck.id, parts.join(' / '));
  }
  return result;
}

export function getSubtreeDeckIds(
  decks: Array<{ id: string; parentId: string | null }>,
  rootDeckId: string,
): Set<string> {
  const ids = new Set<string>([rootDeckId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const d of decks) {
      if (d.parentId && ids.has(d.parentId) && !ids.has(d.id)) {
        ids.add(d.id);
        changed = true;
      }
    }
  }
  return ids;
}
