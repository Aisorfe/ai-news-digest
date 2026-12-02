export type ApiFetch = (
  path: `/${string}`,
  init?: RequestInit,
) => Promise<Response>;

export function createApiFetch(getToken: () => Promise<string>): ApiFetch {
  return async (path, init = {}) => {
    init.signal?.throwIfAborted();
    const token = await getToken();
    init.signal?.throwIfAborted();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return fetch(`/api${path}`, { ...init, headers });
  };
}

export type Topic = { id: string; text: string; createdAt: string };
