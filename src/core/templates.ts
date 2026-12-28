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

const ANKI_FIELD_REGEX = /\{\{(?:[a-zA-Z0-9_-]+:)*([^}#^/]+?)\}\}/g;

function getFieldCaseInsensitive(fields: Record<string, string>, name: string): string {
  if (name in fields) return fields[name] ?? '';
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(fields)) {
    if (k.toLowerCase() === lower) return v ?? '';
  }
  return '';
}

function collectAudioFromTemplate(template: string, fields: Record<string, string>): string[] {
  const refs: string[] = [];
  const seen = new Set<string>();
  const regex = new RegExp(ANKI_FIELD_REGEX.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(template)) !== null) {
    const rawKey = match[1].trim();
    if (!rawKey || rawKey === 'FrontSide' || rawKey === 'Deck' || rawKey === 'Subdeck' || rawKey === 'Tags') {
      continue;
    }
    const fieldVal = getFieldCaseInsensitive(fields, rawKey);
    for (const ref of extractAudioRefs(fieldVal)) {
      if (!seen.has(ref)) {
        seen.add(ref);
        refs.push(ref);
      }
    }
  }
  return refs;
}

function formatFurigana(raw: string): string {
  return raw.replace(
    /([^\s\[\]<>]+)\[([^\]]+)\]/g,
    (_m, base: string, reading: string) => `<ruby>${base}<rt>${reading}</rt></ruby>`,
  );
}

function formatKanjiOnly(raw: string): string {
  return raw.replace(/\[[^\]]+\]/g, '');
}

function formatKanaOnly(raw: string): string {
  return raw.replace(/([^\s\[\]<>]+)\[([^\]]+)\]/g, (_m, _base: string, reading: string) => reading);
}

function evaluateConditionals(template: string, fields: Record<string, string>): string {
  let out = template;
  // Итеративно раскрываем вложенные {{#Field}}...{{/Field}} и {{^Field}}...{{/Field}}
  for (let pass = 0; pass < 6; pass++) {
    const prev = out;
    out = out.replace(
      /\{\{#([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
      (_full, fieldName: string, body: string) => {
        const val = getFieldCaseInsensitive(fields, fieldName.trim()).trim();
        return val ? body : '';
      },
    );
    out = out.replace(
      /\{\{\^([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
      (_full, fieldName: string, body: string) => {
        const val = getFieldCaseInsensitive(fields, fieldName.trim()).trim();
        return !val ? body : '';
      },
    );
    if (out === prev) break;
  }
  return out;
}

function interpolateTemplate(
  template: string,
  fields: Record<string, string>,
  opts?: { activeClozeOrdinal?: number; revealCloze?: boolean; frontSideHtml?: string },
): string {
  let out = evaluateConditionals(template, fields);
  out = out.replace(/\{\{FrontSide\}\}/g, () => opts?.frontSideHtml ?? '');
  out = out.replace(
    /\{\{cloze:([^}]+)\}\}/gi,
    (_full, fieldName: string) => {
      const val = getFieldCaseInsensitive(fields, fieldName.trim());
      return formatClozeText(val, opts?.activeClozeOrdinal ?? 0, Boolean(opts?.revealCloze));
    },
  );
  out = out.replace(/\{\{furigana:([^}]+)\}\}/gi, (_full, fieldName: string) => {
    return formatFurigana(stripAudioTags(getFieldCaseInsensitive(fields, fieldName.trim())));
  });
  out = out.replace(/\{\{kanji:([^}]+)\}\}/gi, (_full, fieldName: string) => {
    return formatKanjiOnly(stripAudioTags(getFieldCaseInsensitive(fields, fieldName.trim())));
  });
  out = out.replace(/\{\{kana:([^}]+)\}\}/gi, (_full, fieldName: string) => {
    return formatKanaOnly(stripAudioTags(getFieldCaseInsensitive(fields, fieldName.trim())));
  });
  out = out.replace(/\{\{text:([^}]+)\}\}/gi, (_full, fieldName: string) => {
    return stripHtml(getFieldCaseInsensitive(fields, fieldName.trim()));
  });
  out = out.replace(/\{\{type:([^}]+)\}\}/gi, () => '');
  out = out.replace(/\{\{hint:([^}]+)\}\}/gi, (_full, fieldName: string) => {
    const val = stripAudioTags(getFieldCaseInsensitive(fields, fieldName.trim()));
    return val ? `<div class="card-hint">${val}</div>` : '';
  });
  out = out.replace(/\{\{(?:Tags|Deck|Subdeck|Card|Type)\}\}/gi, () => '');
  // Цепочки модификаторов вида {{edit:text:Field}}
  out = out.replace(/\{\{(?:[a-zA-Z0-9_-]+:)+([^{}]+?)\}\}/g, (_full, fieldName: string) => {
    return stripAudioTags(getFieldCaseInsensitive(fields, fieldName.trim()));
  });
  out = out.replace(FIELD_REGEX, (_full, fieldName: string) => {
    return stripAudioTags(getFieldCaseInsensitive(fields, fieldName));
  });
  // Имена полей с пробелами, кириллицей или Unicode
  out = out.replace(/\{\{([^{}:#/]+)\}\}/g, (_full, fieldName: string) => {
    return stripAudioTags(getFieldCaseInsensitive(fields, fieldName.trim()));
  });
  // Убираем любые оставшиеся нераскрытые {{...}} / {{/Field}} / {{#Field}}, чтобы сырые теги не торчали на карточке
  out = out.replace(/\{\{[#^/]?[^{}]*\}\}/g, '');
  return out;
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
    const textFieldKey = noteType.fields[0] ?? 'Text';
    const extraFieldKey = noteType.fields[1] ?? 'Extra';
    const rawText = note.fields[textFieldKey] ?? note.fields.Text ?? '';
    const rawExtra = note.fields[extraFieldKey] ?? note.fields.Extra ?? '';
    const extra = stripAudioTags(rawExtra);
    const audio = extractAudioRefs(rawText);
    return {
      frontHtml: formatClozeText(rawText, ordinal, false),
      backHtml: formatClozeText(rawText, ordinal, true),
      extraHtml: extra,
      noteHtml: '',
      audioFront: audio,
      audioBack: extractAudioRefs(rawExtra),
      isCloze: true,
      isReversed: false,
    };
  }

  const template =
    noteType.templates.find((t) => t.ordinal === ordinal) ?? noteType.templates[0];
  const fallbackFrontField = noteType.fields[0] ?? 'Front';
  const fallbackBackField = noteType.fields[1] ?? 'Back';
  const frontTpl = template?.front ?? `{{${fallbackFrontField}}}`;
  const rawBackTpl = template?.back ?? `{{${fallbackBackField}}}`;
  const hasFrontSide = /\{\{FrontSide\}\}/.test(rawBackTpl);

  const rawFront = interpolateTemplate(frontTpl, note.fields);
  const rawBack = hasFrontSide
    ? interpolateTemplate(rawBackTpl.replace(/\{\{FrontSide\}\}\s*(<hr[^>]*>)?/i, ''), note.fields, {
        frontSideHtml: '',
      })
    : interpolateTemplate(rawBackTpl, note.fields);

  const example = stripAudioTags(note.fields.Example ?? '');
  const extraNote = stripAudioTags(note.fields.Note ?? '');

  const audioFront = collectAudioFromTemplate(frontTpl, note.fields);
  const backAudioRaw = [
    ...collectAudioFromTemplate(rawBackTpl.replace(/\{\{FrontSide\}\}/g, ''), note.fields),
    ...extractAudioRefs(note.fields.Example ?? ''),
  ];
  const audioBack = Array.from(new Set(backAudioRaw));

  return {
    frontHtml: rawFront,
    backHtml: rawBack,
    extraHtml: example,
    noteHtml: extraNote,
    audioFront,
    audioBack,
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
