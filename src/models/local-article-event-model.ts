export const localArticleEventModel = {
  type: 'logistic_regression',
  features: [
    'intercept',
    '5 * (similarity - 0.7)',
    '5 * (similarity - highest_similarity)',
    'zero_based_rank / 4',
    'word_jaccard',
    'number_jaccard',
    'log1p(day_gap) / 8',
    'missing_date',
  ],
  weights: [
    -1.2464772045493462, 2.743458822952729, 1.9001046808021425,
    -2.029450753156765, 0.42880615261350463, 1.0268772105889117,
    -0.1442434944686362, -0.8242626149702453,
  ],
  threshold: 0.6753846600118926,
} as const;
