import React from 'react';
import { Download, RotateCw } from 'lucide-react';
import { exportFullBackup } from '../storage';
import { recordDiagnosticError } from '../services/diagnostics';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  backupStatus: string | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      message: '',
      backupStatus: null,
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Непредвиденная ошибка интерфейса.',
      backupStatus: null,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const firstComponent = info.componentStack
      ?.split('\n')
      .map((l) => l.trim())
      .find(Boolean);
    void recordDiagnosticError({
      stage: 'app',
      message: error?.message || 'Непредвиденная ошибка интерфейса.',
      details: firstComponent,
    });
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleDownloadBackup = async () => {
    try {
      const doc = await exportFullBackup();
      const json = JSON.stringify(doc, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `karta-emergency-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.setState({ backupStatus: 'Резервная копия скачана.' });
    } catch (err) {
      this.setState({
        backupStatus:
          err instanceof Error
            ? `Не удалось выгрузить бэкап: ${err.message}`
            : 'Не удалось выгрузить бэкап.',
      });
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          backgroundColor: 'var(--bg-canvas)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="surface-card"
          style={{
            width: '100%',
            maxWidth: 460,
            padding: 28,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            boxShadow: 'var(--shadow-float)',
          }}
        >
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
            Произошла ошибка приложения
          </h1>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
            Ваши локальные данные в IndexedDB не затронуты. Можно скачать резервную копию и перезагрузить страницу.
          </p>
          {this.state.message && (
            <div
              className="mono"
              style={{
                fontSize: 12,
                padding: '10px 12px',
                borderRadius: 10,
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-muted)',
                overflowWrap: 'anywhere',
              }}
            >
              {this.state.message}
            </div>
          )}
          {this.state.backupStatus && (
            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              {this.state.backupStatus}
            </div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 6 }}>
            <button type="button" className="btn btn-primary" onClick={this.handleReload}>
              <RotateCw size={16} />
              <span>Перезагрузить</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void this.handleDownloadBackup()}
            >
              <Download size={16} />
              <span>Скачать JSON-бэкап</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
