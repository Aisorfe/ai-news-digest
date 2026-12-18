import type { FeedEvent, Sort } from './api';

export const sortLabels = {
  updated: 'По появлению в ленте',
  publishedAt: 'По дате публикации',
  articleCount: 'По числу статей',
} satisfies Record<Sort, string>;

export const dateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
export function articleCountLabel(count: number) {
  const lastDigit = count % 10;
  const lastTwoDigits = count % 100;
  if (lastTwoDigits >= 11 && lastTwoDigits <= 14) return `${count} статей`;
  if (lastDigit === 1) return `${count} статья`;
  if (lastDigit >= 2 && lastDigit <= 4) return `${count} статьи`;
  return `${count} статей`;
}

export function isHotEvent(event: FeedEvent) {
  return event.articles.length >= 5;
}

export function getEventDate(event: FeedEvent) {
  const publication = event.articles.reduce<number | undefined>(
    (latest, article) => {
      if (!article.publishedAt) return latest;
      const value = Date.parse(article.publishedAt);
      return latest === undefined ? value : Math.max(latest, value);
    },
    undefined,
  );
  return publication ?? Date.parse(event.lastMaterialUpdateAt);
}
