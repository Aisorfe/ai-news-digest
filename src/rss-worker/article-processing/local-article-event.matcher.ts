import type { EventMatchCandidate } from './article-event.matcher';
import { localArticleEventModel as model } from '../../models/local-article-event-model';

function tokenize(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function numbers(words: Set<string>): Set<string> {
  return new Set([...words].filter((word) => /^\p{Nd}+$/u.test(word)));
}

function jaccard(left: Set<string>, right: Set<string>): number {
  const overlap = [...left].filter((word) => right.has(word)).length;
  return overlap / Math.max(1, left.size + right.size - overlap);
}

function day(value: string | Date | null | undefined): number {
  const iso = value instanceof Date ? value.toISOString() : value;
  return iso ? Date.parse(iso.slice(0, 10)) / 86_400_000 : NaN;
}

export function matchLocalArticleEvent(
  summary: string,
  candidates: readonly EventMatchCandidate[],
  occurredAt: string | Date | null | undefined,
): string | null {
  const highest = candidates[0]?.similarity;
  if (highest === undefined || !Number.isFinite(highest)) return null;

  const articleWords = tokenize(summary);
  const articleNumbers = numbers(articleWords);
  const articleDay = day(occurredAt);
  let bestId: string | null = null;
  let bestScore = -Infinity;

  for (const [rank, candidate] of candidates.entries()) {
    const { similarity, summaryStandard } = candidate;
    if (
      similarity === undefined ||
      !Number.isFinite(similarity) ||
      !summaryStandard
    )
      continue;

    const words = tokenize(summaryStandard);
    const gap = Math.abs(articleDay - day(candidate.occurredAt));
    const missingDate = !Number.isFinite(gap);
    // Keep this order and scaling in sync with the training script.
    const features = [
      1,
      5 * (similarity - 0.7),
      5 * (similarity - highest),
      rank / 4,
      jaccard(articleWords, words),
      jaccard(articleNumbers, numbers(words)),
      missingDate ? 0 : Math.log1p(gap) / 8,
      Number(missingDate),
    ];
    const logit = model.weights.reduce(
      (sum, weight, index) => sum + weight * features[index],
      0,
    );
    const score = 1 / (1 + Math.exp(-logit));
    if (score > bestScore) {
      bestId = candidate.id;
      bestScore = score;
    }
  }

  return bestScore >= model.threshold ? bestId : null;
}
