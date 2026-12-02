export function apiFetch(path: `/${string}`, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer local-alice');
  return fetch(`/api${path}`, { ...init, headers });
}
export type Topic = { id: string; text: string; createdAt: string };
