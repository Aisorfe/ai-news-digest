COPY (
  SELECT
    ranking.topic_id,
    ranking.article_id,
    topic.topic_text,
    topic.match_criteria,
    article.title,
    article.first_seen_at,
    ranking.score,
    ranking.source,
    ranking.criteria_version,
    ranking.scored_at
  FROM topic_article_rankings AS ranking
  JOIN topics AS topic ON topic.id = ranking.topic_id
  JOIN articles AS article ON article.id = ranking.article_id
  WHERE ranking.score IS NOT NULL
    AND ranking.source IN ('llm', 'llm_fallback')
    -- The topics table contains only the latest criteria.
    AND ranking.criteria_version = topic.criteria_version
  ORDER BY ranking.scored_at, ranking.article_id, ranking.topic_id
) TO STDOUT WITH (FORMAT CSV, HEADER TRUE);
