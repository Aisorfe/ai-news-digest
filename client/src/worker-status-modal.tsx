import { Dialog } from './dialog';
import { useEffect, useState } from 'react';
import type { ApiFetch } from './api';

const localDateTime = new Intl.DateTimeFormat('ru-RU', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'short',
});

function localizeTimestamp(_key: string, value: unknown) {
  if (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)
  ) {
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp)) return localDateTime.format(timestamp);
  }
  return value;
}

function highlightJson(json: string) {
  const tokens =
    /("(?:\\.|[^"\\])*"(?=\s*:))|("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)|(\b(?:true|false|null)\b)/gi;
  const colors = ['#8250df', '#0a3069', '#0550ae', '#a40e26'];
  const parts = [];
  let offset = 0;
  for (const match of json.matchAll(tokens)) {
    parts.push(json.slice(offset, match.index));
    const color = colors[match.slice(1).findIndex(Boolean)];
    parts.push(
      <span key={match.index} style={{ color }}>
        {match[0]}
      </span>,
    );
    offset = match.index + match[0].length;
  }
  parts.push(json.slice(offset));
  return parts;
}

export function WorkerStatusModal({
  apiFetch,
  onClose,
}: {
  apiFetch: ApiFetch;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await apiFetch('/worker/status', {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Worker status request failed');
        const result: unknown = await response.json();
        if (!controller.signal.aborted)
          setStatus(JSON.stringify(result, localizeTimestamp, 2));
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    })();
    return () => controller.abort();
  }, [apiFetch]);

  return (
    <Dialog title="Диагностика воркера" onClose={onClose}>
      {error && (
        <p className="ui-error" role="alert">
          Не удалось загрузить состояние воркера
        </p>
      )}
      {!error && !status && <p role="status">Загрузка…</p>}
      {status && (
        <pre
          style={{
            margin: 0,
            maxHeight: '65vh',
            overflow: 'auto',
            padding: '12px 16px',
            border: '1px solid #e5e7eb',
            borderRadius: 8,
            background: '#f6f8fa',
            color: '#24292f',
            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
            fontSize: 13,
            lineHeight: 1.5,
          }}
        >
          <code>{highlightJson(status)}</code>
        </pre>
      )}
    </Dialog>
  );
}
