import type { FeedEvent } from './api';

export const dateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const eventDateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric',
  month: 'short',
});
const timeFormat = new Intl.DateTimeFormat('ru', {
  hour: '2-digit',
  minute: '2-digit',
});

export function formatEventDate(timestamp: number) {
  const date = new Date(timestamp);
  const isToday = date.toDateString() === new Date().toDateString();
  return (isToday ? timeFormat : eventDateFormat).format(date);
}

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
  return Date.parse(event.firstSeenAt);
}
