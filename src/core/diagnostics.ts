/**
 * Чистые типы и утилиты журнала диагностики / ошибок.
 * Обязательная маскировка секретов (GitHub PAT, Bearer, Authorization).
 */

export type DiagnosticStage =
  | 'apkg'
  | 'wasm'
  | 'sync'
  | 'media'
  | 'audio'
  | 'library'
  | 'app';

export interface DiagnosticLogEntry {
  id: string;
  timestamp: number;
  stage: DiagnosticStage;
  message: string;
  status?: number;
  url?: string;
}

export const MAX_DIAGNOSTIC_LOGS = 50;

export const DIAGNOSTIC_STAGE_LABELS: Record<DiagnosticStage, string> = {
  apkg: 'APKG',
  wasm: 'WASM',
  sync: 'Синхронизация',
  media: 'Медиа',
  audio: 'Аудио',
  library: 'Библиотека',
  app: 'Приложение',
};

/**
 * Вырезает любые токены GitHub и заголовки Authorization из строки.
 */
export function maskSecrets(input: string): string {
  if (!input) return '';
  return input
    .replace(/\b(github_pat_[A-Za-z0-9_]{8,})\b/g, '[СКРЫТО]')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{8,})\b/g, '[СКРЫТО]')
    .replace(/(Authorization\s*[:=]\s*Bearer\s+)[^\s,;'"`]+/gi, '$1[СКРЫТО]')
    .replace(/(Authorization\s*[:=]\s*)[^\s,;'"`]+/gi, '$1[СКРЫТО]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[СКРЫТО]')
    .replace(/([?&](?:access_token|token|auth)=)[^&\s]+/gi, '$1[СКРЫТО]');
}

export function createDiagnosticEntry(input: {
  stage: DiagnosticStage;
  message: string;
  status?: number;
  url?: string;
  timestamp?: number;
}): DiagnosticLogEntry {
  const ts = input.timestamp ?? Date.now();
  const safeMessage = maskSecrets(String(input.message ?? '').trim()).slice(0, 800);
  const safeUrl = input.url ? maskSecrets(String(input.url).trim()).slice(0, 300) : undefined;
  return {
    id: `${ts}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: ts,
    stage: input.stage,
    message: safeMessage || 'Неизвестная ошибка',
    ...(typeof input.status === 'number' && Number.isFinite(input.status)
      ? { status: input.status }
      : {}),
    ...(safeUrl ? { url: safeUrl } : {}),
  };
}

export function appendDiagnosticEntry(
  existing: DiagnosticLogEntry[],
  entry: DiagnosticLogEntry,
  maxEntries = MAX_DIAGNOSTIC_LOGS,
): DiagnosticLogEntry[] {
  const next = [entry, ...existing];
  return next.slice(0, maxEntries);
}

export function formatDiagnosticReport(
  entries: DiagnosticLogEntry[],
  context?: {
    appVersion?: string;
    userAgent?: string;
    online?: boolean;
  },
): string {
  const lines: string[] = [];
  lines.push('=== Отчёт диагностики Карта ===');
  if (context?.appVersion) lines.push(`Версия: ${context.appVersion}`);
  lines.push(`Время отчёта: ${new Date().toISOString()}`);
  if (typeof context?.online === 'boolean') {
    lines.push(`Сеть: ${context.online ? 'online' : 'offline'}`);
  }
  if (context?.userAgent) {
    lines.push(`Устройство: ${maskSecrets(context.userAgent)}`);
  }
  lines.push(`Записей в журнале: ${entries.length}`);
  lines.push('');

  if (entries.length === 0) {
    lines.push('Ошибок не зафиксировано.');
    return lines.join('\n');
  }

  for (const e of entries) {
    const dt = new Date(e.timestamp).toISOString();
    const statusPart = typeof e.status === 'number' ? ` [HTTP ${e.status}]` : '';
    const urlPart = e.url ? ` (${e.url})` : '';
    lines.push(`[${dt}] [${e.stage.toUpperCase()}]${statusPart} ${e.message}${urlPart}`);
  }

  return maskSecrets(lines.join('\n'));
}
