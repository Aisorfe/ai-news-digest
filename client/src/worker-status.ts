import type { ApiFetch } from './api';

const lastDayMs = 24 * 60 * 60 * 1000;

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

export async function getWorkerStatus(
  apiFetch: ApiFetch,
  signal?: AbortSignal,
) {
  const to = Date.now();
  const query = new URLSearchParams({
    from: new Date(to - lastDayMs).toISOString(),
    to: new Date(to).toISOString(),
  });
  const response = await apiFetch(`/worker/status?${query}`, { signal });
  if (!response.ok) throw new Error('Не удалось загрузить состояние воркера');
  return JSON.stringify(await response.json(), localizeTimestamp, 2);
}
