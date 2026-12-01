import type {
  ArticleInspection,
  ArticleRetrieval,
} from './article-resolver.types';
import { checkUrl } from './article-inspector';

export async function checkWithFallback(
  url: string,
  {
    minWords = 200,
    httpCheck = checkUrl,
    browserCheck,
  }: {
    minWords?: number;
    httpCheck?: (
      url: string,
      options: { minWords: number },
    ) => Promise<ArticleInspection>;
    browserCheck?: (
      url: string,
      options: { minWords: number },
    ) => Promise<ArticleInspection>;
  } = {},
): Promise<ArticleRetrieval> {
  const http = await httpCheck(url, { minWords });
  if (http.articleTextPresent === true || !browserCheck) {
    return {
      ...http,
      retrievalMethod: http.articleTextPresent === true ? 'http' : null,
      attempts: { http },
    };
  }
  const puppeteer = await browserCheck(url, { minWords });
  // Keep a useful HTTP diagnosis if the browser could not launch or navigate.
  const result = puppeteer.articleTextPresent === null ? http : puppeteer;
  return {
    ...result,
    retrievalMethod: puppeteer.articleTextPresent === true ? 'puppeteer' : null,
    attempts: { http, puppeteer },
  };
}
