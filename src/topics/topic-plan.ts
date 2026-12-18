import { BadGatewayException } from '@nestjs/common';
import type { TopicPlan, GeneratedQuery } from './topics.types';

export function normalizeQuery(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(nonempty);
}
function invalid(): never {
  throw new BadGatewayException('Generator returned an invalid topic plan');
}

export function validateTopicPlan(value: unknown): TopicPlan {
  if (
    !object(value) ||
    !object(value.matchCriteria) ||
    !Array.isArray(value.queries)
  )
    invalid();
  const criteria = value.matchCriteria;
  if (
    !nonempty(criteria.description) ||
    !strings(criteria.required) ||
    !strings(criteria.significance) ||
    !strings(criteria.exclude)
  )
    invalid();
  if (value.queries.length !== 5) invalid();

  const queries: GeneratedQuery[] = value.queries.map((query: unknown) => {
    if (!object(query) || !nonempty(query.text)) invalid();
    const text = query.text.normalize('NFKC').trim().replace(/\s+/gu, ' ');
    // Отсекаем нелатинские запросы; смысл и английский язык задаёт контракт генератора.
    const letters = text.match(/\p{L}/gu) ?? [];
    if (
      !/[A-Za-z]/.test(text) ||
      letters.some((letter) => !/\p{Script=Latin}/u.test(letter))
    )
      invalid();
    return {
      text,
      normalizedQuery: normalizeQuery(text),
    };
  });
  if (
    new Set(queries.map((query) => query.normalizedQuery)).size !==
    queries.length
  )
    invalid();
  return {
    queries,
    matchCriteria: {
      description: criteria.description.trim(),
      required: criteria.required.map((item) => item.trim()),
      significance: criteria.significance.map((item) => item.trim()),
      exclude: criteria.exclude.map((item) => item.trim()),
    },
  };
}
