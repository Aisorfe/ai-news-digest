export type ArticleClassification =
  | 'article_text_found'
  | 'blocked'
  | 'paywall_suspected'
  | 'http_error'
  | 'consent_required'
  | 'video_or_non_text'
  | 'dynamic_suspected'
  | 'insufficient_text'
  | 'non_html'
  | 'request_failed'
  | 'browser_failed'
  | 'unresolved';

export interface ArticleInspection {
  classification: ArticleClassification;
  articleTextPresent: boolean | null;
  evidence: string[];
  status?: number;
  finalUrl?: string;
  pageTitle?: string;
  publication?: { date: Date; dayOnly: boolean };
  wordCount?: number;
  textSource?: 'html' | 'json_ld' | null;
  text?: string;
  preview?: string;
}

export interface ArticleRetrieval extends ArticleInspection {
  retrievalMethod: 'http' | 'puppeteer' | null;
  attempts: { http: ArticleInspection; puppeteer?: ArticleInspection };
}

export interface FeedArticle {
  googleUrl: string;
  title?: string;
  publisher?: string;
  publishedAt?: Date;
}

export interface GoogleNewsLocale {
  hl?: string;
  gl?: string;
  ceid?: string;
}

export interface ResolutionError {
  code: string;
  message: string;
  status?: number;
  retryAfter?: number;
  cause?: string;
}

export interface ResolvedFeedArticle extends FeedArticle {
  url?: string;
  method?: 'google-news-rpc' | 'http-redirect';
  error?: ResolutionError;
}

export interface RetrievedFeedArticle extends ResolvedFeedArticle {
  inspection: ArticleInspection | ArticleRetrieval;
}

export function errorInfo(error: unknown): { message: string; code?: string } {
  if (!(error instanceof Error)) return { message: 'Unknown retrieval error' };
  const cause = error.cause;
  return {
    message: error.message,
    code:
      cause &&
      typeof cause === 'object' &&
      'code' in cause &&
      typeof cause.code === 'string'
        ? cause.code
        : undefined,
  };
}

export function httpUrl(value: string): string {
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error('Expected an HTTP(S) URL without credentials');
  }
  return url.href;
}
