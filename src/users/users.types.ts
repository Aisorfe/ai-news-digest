export type SummaryLength = 'short' | 'standard';

export type { AuthenticatedUser as AuthenticatedIdentity } from '../auth/authenticated-user';

export interface UserProfile {
  id: string;
  email: string | null;
  summaryLength: SummaryLength;
  createdAt: string;
  updatedAt: string;
}
