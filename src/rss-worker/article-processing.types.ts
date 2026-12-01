export interface ClaimedArticle extends Record<string, unknown> {
  id: string;
  canonicalUrl: string;
  title: string;
  leaseToken: string;
}

export interface ArticleProcessingResult {
  extractedText: string;
  structuredContent?: Record<string, unknown> | null;
}
