import type { FeedArticle, GoogleNewsLocale } from './article-resolver.types';

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
function field(item: string, name: string): string | undefined {
  const value = item
    .match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'))?.[1]
    ?.trim();
  if (value === undefined) return undefined;
  const text = value.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1');
  return text.replace(
    /&(amp|lt|gt|quot|apos|nbsp);|&#(x[0-9a-f]+|[0-9]+);/gi,
    (whole, entity: string | undefined, numeric: string | undefined) => {
      if (entity) return entities[entity.toLowerCase()] ?? whole;
      if (!numeric) return whole;
      const code = numeric.toLowerCase().startsWith('x')
        ? parseInt(numeric.slice(1), 16)
        : Number(numeric);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    },
  );
}

// Сохраняет поддержку исходного ресолвера: браузерные копии RSS могут содержать
// неэкранированные HTML и &, поэтому строгий XML-парсер здесь не используется.
export function parseGoogleNewsFeed(
  xml: string,
  options: { allowMissingLinks?: boolean } = {},
): FeedArticle[] {
  if (
    !/<rss\b/i.test(xml) ||
    !/<channel\b/i.test(xml) ||
    !/<\/channel\s*>/i.test(xml) ||
    !/<\/rss\s*>/i.test(xml)
  ) {
    throw new Error('Expected a Google News RSS document');
  }
  const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  if ((xml.match(/<item\b/gi)?.length ?? 0) !== items.length) {
    throw new Error('RSS document contains an incomplete item');
  }
  return items.map(([, item]) => {
    const googleUrl = field(item, 'link');
    if (!googleUrl && !options.allowMissingLinks)
      throw new Error('A feed item is missing its article link');
    const date = field(item, 'pubDate');
    const parsedDate = date ? new Date(date) : undefined;
    return {
      googleUrl: googleUrl ?? '',
      title: field(item, 'title'),
      publisher: field(item, 'source'),
      publishedAt:
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate
          : undefined,
    };
  });
}

export function googleNewsLocale(
  locale: GoogleNewsLocale = {},
): Required<GoogleNewsLocale> {
  const hl = locale.hl ?? 'en-US';
  const gl = locale.gl ?? 'US';
  if ([hl, gl].some((value) => typeof value !== 'string' || !value.trim())) {
    throw new Error('Google News locale parameters must be non-empty strings');
  }
  const ceid = locale.ceid ?? `${gl}:${hl.split('-')[0]}`;
  if (
    [hl, gl, ceid].some((value) => typeof value !== 'string' || !value.trim())
  ) {
    throw new Error('Google News locale parameters must be non-empty strings');
  }
  return { hl, gl, ceid };
}

export function buildGoogleNewsFeedUrl(
  query: string,
  locale: GoogleNewsLocale = {},
): string {
  if (typeof query !== 'string' || !query.trim())
    throw new Error('Search query must not be empty');
  const url = new URL('https://news.google.com/rss/search');
  url.search = new URLSearchParams({
    q: query.trim(),
    ...googleNewsLocale(locale),
  }).toString();
  return url.href;
}
