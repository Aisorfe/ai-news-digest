import type { EventNewsType } from '../../database/schema';

export interface ClaimedArticle extends Record<string, unknown> {
  id: string;
  canonicalUrl: string;
  title: string;
  publishedAt: Date | null;
  leaseToken: string;
}

export interface ArticleSummaries {
  summaryStandard: string;
  summaryShort: string;
}

export interface ArticleProcessingResult extends ArticleSummaries {
  extractedText: string;
  eventTitle: string;
  occurredAt: Date | null;
  newsType: EventNewsType;
  embedding: number[];
}

export interface ArticleCompletionResult {
  saved: boolean;
  eventId: string | null;
  eventCreated: boolean;
}
