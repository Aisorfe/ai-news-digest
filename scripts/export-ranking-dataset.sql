COPY (
  SELECT
    ranking.topic_id,
    ranking.article_id,
    topic.topic_text,
    topic.match_criteria,
    article.title,
    article.first_seen_at,
    ranking.score
  FROM topic_article_rankings AS ranking
  JOIN topics AS topic ON topic.id = ranking.topic_id
  JOIN articles AS article ON article.id = ranking.article_id
  WHERE ranking.score IS NOT NULL
    -- First article with a non-6 score after the legacy all-6 period in production.
    -- The ranking table records neither the score source nor when it was assigned.
    AND article.first_seen_at >= TIMESTAMPTZ '2026-12-16 21:27:34.155373+00'
  ORDER BY article.first_seen_at, ranking.article_id, ranking.topic_id
) TO STDOUT WITH (FORMAT CSV, HEADER TRUE);
