import { JSDOM, VirtualConsole } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { readHttpBody } from './http-body';
import { errorInfo, httpUrl } from './article-resolver.types';
import type { ArticleInspection } from './article-resolver.types';
import { fetchPublicHttp } from './public-http';
import type { AddressLookup } from './public-http';

const clean = (value: unknown) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const words = (value: unknown) =>
  clean(value).split(/\s+/).filter(Boolean).length;

// These are signals, not proof of a publisher's delivery mechanism.
const blockPattern =
  /verify (?:that )?you are human|access denied|unusual traffic|pardon (?:the |our )?interruption|checking your browser|just a moment|enable javascript and cookies to continue|please enable js and disable any ad blocker/i;
const paywallPattern =
  /subscribe to (?:continue|read|unlock)|subscription (?:is )?required|already a subscriber|to (?:continue|keep) reading.{0,80}subscrib|this article is (?:for|available to) (?:subscribers|members)|unlock (?:this|the full) article|sign in to (?:continue reading|read (?:this|the full) article)/i;
const consentPattern =
  /before you continue|consent (?:is )?required|please (?:accept|enable) cookies to continue/i;

export function inspectHtml(
  html: string,
  {
    url,
    status = 200,
    minWords = 200,
  }: { url?: string; status?: number; minWords?: number } = {},
): ArticleInspection {
  // No scripts execute and no subresources load. This examines only the HTTP body.
  const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() });
  try {
    const document = dom.window.document;
    const pageTitle = clean(document.title);
    const scripts = [...document.scripts];
    const structured: Record<string, unknown>[] = [];
    for (const script of scripts) {
      if (!/application\/ld\+json/i.test(script.type)) continue;
      try {
        collectArticles(JSON.parse(script.textContent ?? ''), structured);
      } catch {
        /* Invalid JSON-LD. */
      }
    }
    const bodies = structured
      .map((item) =>
        typeof item.articleBody === 'string' ? clean(item.articleBody) : '',
      )
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const structuredText = bodies[0] ?? '';
    const paywallMetadata = structured.some(
      (item) =>
        item.isAccessibleForFree === false ||
        item.isAccessibleForFree === 'false',
    );
    const videoMetadata = structured.some((item) =>
      types(item).includes('VideoObject'),
    );
    const shellMarker = Boolean(
      document.querySelector('#__next, #__nuxt, #root, #app, [ng-version]'),
    );

    const readable = new Readability(
      document.cloneNode(true) as Document,
    ).parse();
    const readableText = clean(readable?.textContent);
    const visibleDocument = document.cloneNode(true) as Document;
    visibleDocument
      .querySelectorAll(
        'script, style, noscript, template, nav, header, footer, aside, [hidden], [aria-hidden="true"]',
      )
      .forEach((element) => element.remove());
    const visibleText = clean(visibleDocument.body?.textContent);
    const extractedText =
      words(structuredText) > words(readableText)
        ? structuredText
        : readableText;
    const source =
      words(structuredText) > words(readableText) ? 'json_ld' : 'html';
    const wordCount = words(extractedText);
    const visibleWords = words(visibleText);
    const shortPage = visibleWords < Math.max(500, minWords);
    const blockMatch =
      pageTitle.match(blockPattern) ??
      (shortPage ? visibleText.match(blockPattern) : null);
    const paywallMatch = visibleText.match(paywallPattern);
    const consentMatch =
      pageTitle.match(consentPattern) ??
      (shortPage ? visibleText.match(consentPattern) : null);
    const evidence = [];
    if (blockMatch) evidence.push(`Block message: "${blockMatch[0]}"`);
    if (paywallMatch) evidence.push(`Paywall message: "${paywallMatch[0]}"`);
    if (paywallMetadata)
      evidence.push('JSON-LD declares isAccessibleForFree=false');
    if (consentMatch) evidence.push(`Consent message: "${consentMatch[0]}"`);

    let classification: ArticleInspection['classification'];
    let articleTextPresent = false;
    if (status === 429 || status === 401 || status === 403 || blockMatch) {
      classification = 'blocked';
      evidence.push(`HTTP ${status}; article text not confirmed`);
    } else if (status === 402) {
      classification = 'paywall_suspected';
      evidence.push('HTTP 402 Payment Required');
    } else if (status < 200 || status >= 300) {
      classification = 'http_error';
      evidence.push(`HTTP ${status}`);
    } else if (wordCount >= minWords && !isGateText(extractedText, minWords)) {
      classification = 'article_text_found';
      articleTextPresent = true;
      evidence.push(
        `${wordCount} extracted words in ${source === 'json_ld' ? 'embedded JSON-LD' : 'HTML'} (threshold ${minWords})`,
      );
    } else if (paywallMatch || paywallMetadata) {
      classification = 'paywall_suspected';
    } else if (consentMatch) {
      classification = 'consent_required';
    } else if (videoMetadata) {
      classification = 'video_or_non_text';
      evidence.push('VideoObject metadata and insufficient article text');
    } else if (
      scripts.length > 0 &&
      visibleWords < 100 &&
      (shellMarker ||
        /enable javascript|javascript (?:is )?required/i.test(visibleText))
    ) {
      classification = 'dynamic_suspected';
      evidence.push(
        'Sparse HTML with an application shell or JavaScript-required message; browser check needed to confirm',
      );
    } else {
      classification = 'insufficient_text';
      evidence.push(
        'Could be a short article, teaser, unsupported data format, or extraction failure',
      );
    }
    if (!articleTextPresent)
      evidence.push(`${wordCount} extracted words; threshold ${minWords}`);
    return {
      classification,
      articleTextPresent,
      pageTitle,
      publication: articleTextPresent
        ? publicationDate(document, structured, readable?.publishedTime)
        : undefined,
      wordCount,
      textSource: wordCount ? (source as 'html' | 'json_ld') : null,
      text: extractedText,
      preview: extractedText.slice(0, 600),
      evidence,
    };
  } finally {
    dom.window.close();
  }
}

function publicationDate(
  document: Document,
  structured: Record<string, unknown>[],
  readableTime?: string | null,
): ArticleInspection['publication'] {
  const articles = structured.filter((item) =>
    types(item).some((type) => /Article$|BlogPosting$/.test(type)),
  );
  // A graph can include related stories. Avoid picking an arbitrary one.
  const candidates = [
    articles.length === 1 ? articles[0].datePublished : undefined,
    document
      .querySelector(
        'meta[property="article:published_time"], meta[name="article:published_time"]',
      )
      ?.getAttribute('content'),
    document
      .querySelector('meta[itemprop="datePublished"]')
      ?.getAttribute('content'),
    document
      .querySelector('time[itemprop="datePublished"], article time.published')
      ?.getAttribute('datetime'),
    articles.length <= 1 ? readableTime : undefined,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const value = candidate.trim();
    // Require a timezone for timestamps so the worker's local zone never decides freshness.
    if (
      !/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/i.test(
        value,
      )
    )
      continue;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.getTime() > Date.now())
      continue;
    const day = value.slice(0, 10);
    if (new Date(day).toISOString().slice(0, 10) !== day) continue;
    return { date, dayOnly: value.length === 10 };
  }
}

function types(value: Record<string, unknown>): string[] {
  return (Array.isArray(value['@type']) ? value['@type'] : [value['@type']])
    .filter((type) => typeof type === 'string')
    .map((type) => type.split(/[\/#]/).pop() ?? '');
}

function collectArticles(value: unknown, results: Record<string, unknown>[]) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((child) => collectArticles(child, results));
    return;
  }
  if (
    types(value as Record<string, unknown>).some((type) =>
      /Article$|BlogPosting$|VideoObject$/.test(type),
    )
  )
    results.push(value as Record<string, unknown>);
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object') collectArticles(child, results);
  }
}

function isGateText(text: string, minWords: number) {
  // Prevent a verbose access/subscription notice from passing as article text.
  return (
    words(text) < minWords * 2 &&
    (blockPattern.test(text) || consentPattern.test(text))
  );
}

export async function checkUrl(
  url: string,
  {
    timeoutMs = 20000,
    minWords = 200,
    fetchImpl = fetch,
    lookupImpl,
  }: {
    timeoutMs?: number;
    minWords?: number;
    fetchImpl?: typeof fetch;
    lookupImpl?: AddressLookup;
  } = {},
): Promise<ArticleInspection> {
  try {
    const { response, finalUrl } = await fetchPublicHttp(
      httpUrl(url),
      {
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'User-Agent': 'ArticleAvailabilityChecker/1.0',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      {
        fetchImpl,
        lookupImpl,
      },
    );
    const metadata = { status: response.status, finalUrl };
    const contentType = response.headers.get('content-type') ?? '';
    if (
      contentType &&
      !/text\/html|application\/xhtml\+xml/i.test(contentType)
    ) {
      await response.body?.cancel();
      return {
        ...metadata,
        classification: [401, 403, 429].includes(response.status)
          ? 'blocked'
          : response.ok
            ? 'non_html'
            : 'http_error',
        articleTextPresent: false,
        evidence: [`HTTP ${response.status}`, `Content-Type: ${contentType}`],
      };
    }
    const html = await readHttpBody(response);
    return {
      ...metadata,
      ...inspectHtml(html, {
        url: metadata.finalUrl,
        status: response.status,
        minWords,
      }),
    };
  } catch (error) {
    return {
      classification: 'request_failed',
      articleTextPresent: null,
      evidence: [errorInfo(error).message, errorInfo(error).code].filter(
        (value): value is string => Boolean(value),
      ),
    };
  }
}
