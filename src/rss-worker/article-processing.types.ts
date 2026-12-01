export interface ClaimedArticle extends Record<string, unknown> {
  id: string;
  canonicalUrl: string;
  title: string;
  publishedAt: Date | null;
  leaseToken: string;
}

export interface ArticleProcessingResult {
  extractedText: string;
}
