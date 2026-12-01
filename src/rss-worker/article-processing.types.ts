export interface ClaimedArticle extends Record<string, unknown> {
  id: string;
  canonicalUrl: string;
  title: string;
  publishedAt: Date | null;
  leaseToken: string;
}

export interface ArticleProcessingResult {
  extractedText: string;
  llmSummary: string;
  eventTitle: string;
  eventSummaryShort: string;
  embedding: number[];
}

export interface ArticleCompletionResult {
  saved: boolean;
  eventId: string | null;
  eventCreated: boolean;
}
