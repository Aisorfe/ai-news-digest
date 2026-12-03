import { createContext, useContext } from 'react';
import type { ApiFetch } from './api';

type Session = {
  apiFetch: ApiFetch;
  name: string;
  preferenceScope: string;
  logout?: () => Promise<void>;
};

export const SessionContext = createContext<Session | null>(null);
export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error('Missing API session');
  return session;
}
