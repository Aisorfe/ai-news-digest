export interface DueSearchQuery {
  id: string;
  source: string;
  queryText: string;
  sourceParams: Record<string, unknown>;
  consecutiveFailures: number;
  isCore: boolean;
}

export interface DiscoveredArticle {
  canonicalUrl: string;
  title: string;
  publisher?: string;
  publishedAt?: Date;
}

export interface RssPollResult {
  httpStatus: number;
  returned: number;
  filteredByDate: number;
  unresolved: number;
  articles: DiscoveredArticle[];
}
