import {
  appendDiagnosticEntry,
  createDiagnosticEntry,
  type DiagnosticLogEntry,
  type DiagnosticStage,
} from '../core';
import { clearDiagnosticLogs, loadDiagnosticLogs, saveDiagnosticLogs } from '../storage';

type Listener = (entries: DiagnosticLogEntry[]) => void;

const listeners = new Set<Listener>();
let writeChain: Promise<void> = Promise.resolve();

function emit(entries: DiagnosticLogEntry[]): void {
  for (const fn of listeners) {
    try {
      fn(entries);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeDiagnosticLogs(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function getDiagnosticLogs(): Promise<DiagnosticLogEntry[]> {
  return loadDiagnosticLogs<DiagnosticLogEntry>();
}

export function recordDiagnosticError(input: {
  stage: DiagnosticStage;
  message: string;
  details?: string;
  status?: number;
  url?: string;
}): Promise<void> {
  const combinedMessage = input.details
    ? `${input.message} — ${input.details}`
    : input.message;
  const entry = createDiagnosticEntry({
    stage: input.stage,
    message: combinedMessage,
    status: input.status,
    url: input.url,
  });
  writeChain = writeChain
    .then(async () => {
      const current = await loadDiagnosticLogs<DiagnosticLogEntry>();
      const next = appendDiagnosticEntry(current, entry);
      await saveDiagnosticLogs(next);
      emit(next);
    })
    .catch(() => {
      // Журнал диагностики никогда не должен ломать основное приложение
    });
  return writeChain;
}

export async function wipeDiagnosticLogs(): Promise<void> {
  await clearDiagnosticLogs();
  emit([]);
}
