import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// Размерность остаётся свободной до выбора модели эмбеддингов.
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => JSON.parse(value) as number[],
});

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authIssuer: text('auth_issuer').notNull(),
    authSubject: text('auth_subject').notNull(),
    email: text('email'),
    summaryLength: text('summary_length').notNull().default('standard'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('users_auth_issuer_auth_subject_key').on(
      t.authIssuer,
      t.authSubject,
    ),
    check(
      'users_summary_length_check',
      sql`${t.summaryLength} IN ('short', 'standard')`,
    ),
  ],
);

export const topics = pgTable(
  'topics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    topicText: text('topic_text').notNull(),
    minArticleScore: smallint('min_article_score').notNull().default(6),
    matchCriteria: jsonb('match_criteria')
      .$type<Record<string, unknown>>()
      .notNull(),
    generationStatus: text('generation_status', {
      enum: ['pending', 'processing', 'ready', 'failed'],
    })
      .notNull()
      .default('ready'),
    generationAttempts: integer('generation_attempts').notNull().default(0),
    generationAvailableAt: timestamptz('generation_available_at')
      .notNull()
      .defaultNow(),
    generationToken: uuid('generation_token'),
    criteriaVersion: integer('criteria_version').notNull().default(1),
    lastArticleRankingAt: timestamptz('last_article_ranking_at'),
    rankingRetryAt: timestamptz('ranking_retry_at'),
    embedding: vector('embedding'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'topics_min_article_score_check',
      sql`${t.minArticleScore} BETWEEN 1 AND 10`,
    ),
    check('topics_topic_text_check', sql`btrim(${t.topicText}) <> ''`),
    check(
      'topics_match_criteria_check',
      sql`jsonb_typeof(${t.matchCriteria}) = 'object'`,
    ),
    index('topics_generation_queue_idx')
      .on(t.generationAvailableAt)
      .where(sql`${t.generationStatus} IN ('pending', 'processing')`),
    check(
      'topics_generation_status_check',
      sql`${t.generationStatus} IN ('pending', 'processing', 'ready', 'failed')`,
    ),
    check('topics_criteria_version_check', sql`${t.criteriaVersion} > 0`),
  ],
);

export const userTopics = pgTable(
  'user_topics',
  {
    userId: uuid('user_id').notNull(),
    topicId: uuid('topic_id').notNull(),
    notificationsEnabled: boolean('notifications_enabled')
      .notNull()
      .default(false),
    criticalOnly: boolean('critical_only').notNull().default(false),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'user_topics_pkey', columns: [t.userId, t.topicId] }),
    foreignKey({
      name: 'user_topics_user_id_fkey',
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'user_topics_topic_id_fkey',
      columns: [t.topicId],
      foreignColumns: [topics.id],
    }).onDelete('cascade'),
    index('user_topics_topic_idx').on(t.topicId),
  ],
);

export const searchQueries = pgTable(
  'search_queries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: text('source').notNull(),
    queryText: text('query_text').notNull(),
    normalizedQuery: text('normalized_query').notNull(),
    sourceParams: jsonb('source_params')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    nextPollAt: timestamptz('next_poll_at').notNull().defaultNow(),
    lastPolledAt: timestamptz('last_polled_at'),
    lastSuccessAt: timestamptz('last_success_at'),
    lastHttpStatus: smallint('last_http_status'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('search_queries_source_normalized_query_source_params_key').on(
      t.source,
      t.normalizedQuery,
      t.sourceParams,
    ),
    check('search_queries_query_text_check', sql`btrim(${t.queryText}) <> ''`),
    check(
      'search_queries_normalized_query_check',
      sql`btrim(${t.normalizedQuery}) <> ''`,
    ),
    check(
      'search_queries_source_params_check',
      sql`jsonb_typeof(${t.sourceParams}) = 'object'`,
    ),
    check(
      'search_queries_last_http_status_check',
      sql`${t.lastHttpStatus} BETWEEN 100 AND 599`,
    ),
    check(
      'search_queries_consecutive_failures_check',
      sql`${t.consecutiveFailures} >= 0`,
    ),
    index('search_queries_source_due_idx').on(t.source, t.nextPollAt),
  ],
);

export const topicSearchQueries = pgTable(
  'topic_search_queries',
  {
    topicId: uuid('topic_id').notNull(),
    searchQueryId: uuid('search_query_id').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'topic_search_queries_pkey',
      columns: [t.topicId, t.searchQueryId],
    }),
    foreignKey({
      name: 'topic_search_queries_topic_id_fkey',
      columns: [t.topicId],
      foreignColumns: [topics.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'topic_search_queries_search_query_id_fkey',
      columns: [t.searchQueryId],
      foreignColumns: [searchQueries.id],
    }).onDelete('cascade'),
    index('topic_search_queries_query_idx').on(t.searchQueryId),
  ],
);

export const articles = pgTable(
  'articles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    canonicalUrl: text('canonical_url')
      .notNull()
      .unique('articles_canonical_url_key'),
    title: text('title').notNull(),
    publisher: text('publisher'),
    publishedAt: timestamptz('published_at'),
    extractedText: text('extracted_text'),
    summaryStandard: text('summary_standard'),
    summaryShort: text('summary_short'),
    structuredContent:
      jsonb('structured_content').$type<Record<string, unknown>>(),
    processingStatus: text('processing_status').notNull().default('pending'),
    lastError: text('last_error'),
    firstSeenAt: timestamptz('first_seen_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('articles_canonical_url_check', sql`btrim(${t.canonicalUrl}) <> ''`),
    check(
      'articles_structured_content_check',
      sql`jsonb_typeof(${t.structuredContent}) = 'object'`,
    ),
    check(
      'articles_processing_status_check',
      sql`${t.processingStatus} IN ('pending', 'processing', 'processed', 'failed', 'skipped')`,
    ),
  ],
);

export const topicArticleRankings = pgTable(
  'topic_article_rankings',
  {
    topicId: uuid('topic_id')
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    articleId: uuid('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    score: smallint('score'),
    source: text('source', { enum: ['llm', 'llm_fallback', 'local'] }),
    criteriaVersion: integer('criteria_version'),
    scoredAt: timestamptz('scored_at'),
    selected: boolean('selected').notNull(),
  },
  (t) => [
    check(
      'topic_article_rankings_score_check',
      sql`${t.score} BETWEEN 0 AND 10`,
    ),
    check(
      'topic_article_rankings_zero_score_check',
      sql`${t.score} <> 0 OR NOT ${t.selected}`,
    ),
    check(
      'topic_article_rankings_score_metadata_check',
      sql`(
        ${t.source} IS NULL AND ${t.criteriaVersion} IS NULL AND ${t.scoredAt} IS NULL
      ) OR (
        ${t.score} IS NOT NULL AND ${t.source} IS NOT NULL
        AND ${t.source} IN ('llm', 'llm_fallback', 'local')
        AND ${t.criteriaVersion} IS NOT NULL AND ${t.criteriaVersion} > 0
        AND ${t.scoredAt} IS NOT NULL
      )`,
    ),
    primaryKey({ columns: [t.topicId, t.articleId] }),
    index('topic_article_rankings_selected_article_idx')
      .on(t.articleId)
      .where(sql`${t.selected}`),
  ],
);

export const googleNewsLinkCache = pgTable(
  'google_news_link_cache',
  {
    googleUrl: text('google_url').primaryKey(),
    canonicalUrl: text('canonical_url').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [index('google_news_link_cache_expires_at_idx').on(t.expiresAt)],
);

export const queryArticles = pgTable(
  'query_articles',
  {
    searchQueryId: uuid('search_query_id').notNull(),
    articleId: uuid('article_id').notNull(),
    firstSeenAt: timestamptz('first_seen_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'query_articles_pkey',
      columns: [t.searchQueryId, t.articleId],
    }),
    foreignKey({
      name: 'query_articles_search_query_id_fkey',
      columns: [t.searchQueryId],
      foreignColumns: [searchQueries.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'query_articles_article_id_fkey',
      columns: [t.articleId],
      foreignColumns: [articles.id],
    }).onDelete('cascade'),
    index('query_articles_article_idx').on(t.articleId),
  ],
);

export const stories = pgTable(
  'stories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    identifiers: jsonb('identifiers')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    embedding: vector('embedding'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'stories_identifiers_check',
      sql`jsonb_typeof(${t.identifiers}) = 'object'`,
    ),
    index('stories_identifiers_idx').using('gin', t.identifiers),
  ],
);

export type EventNewsType = 'current_event' | 'new_information';

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    storyId: uuid('story_id'),
    title: text('title').notNull(),
    facts: jsonb('facts').$type<Record<string, unknown>>().notNull(),
    embedding: vector('embedding'),
    summaryShort: text('summary_short'),
    summaryStandard: text('summary_standard'),
    // Версия увеличивается при существенном изменении фактов.
    version: integer('version').notNull().default(1),
    summaryVersion: integer('summary_version'),
    occurredAt: timestamptz('occurred_at'),
    newsType: text('news_type').$type<EventNewsType>(),
    firstSeenAt: timestamptz('first_seen_at').notNull().defaultNow(),
    lastMaterialUpdateAt: timestamptz('last_material_update_at')
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'events_story_id_fkey',
      columns: [t.storyId],
      foreignColumns: [stories.id],
    }).onDelete('set null'),
    check('events_facts_check', sql`jsonb_typeof(${t.facts}) = 'object'`),
    check(
      'events_news_type_check',
      sql`${t.newsType} IN ('current_event', 'new_information')`,
    ),
    check('events_version_check', sql`${t.version} > 0`),
    check(
      'events_summary_version_check',
      sql`${t.summaryVersion} BETWEEN 1 AND ${t.version}`,
    ),
    check(
      'events_check',
      sql`(${t.summaryVersion} IS NULL AND ${t.summaryShort} IS NULL AND ${t.summaryStandard} IS NULL) OR (${t.summaryVersion} IS NOT NULL AND ${t.summaryShort} IS NOT NULL AND ${t.summaryStandard} IS NOT NULL)`,
    ),
    index('events_story_timeline_idx').on(t.storyId, t.occurredAt, t.id),
    index('events_recent_idx').on(
      t.lastMaterialUpdateAt.desc().nullsFirst(),
      t.id,
    ),
  ],
);

export const userEventReads = pgTable(
  'user_event_reads',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    readAt: timestamptz('read_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.eventId] }),
    index('user_event_reads_event_idx').on(t.eventId),
  ],
);

export const eventArticles = pgTable(
  'event_articles',
  {
    eventId: uuid('event_id').notNull(),
    articleId: uuid('article_id').notNull(),
    linkedAt: timestamptz('linked_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'event_articles_pkey',
      columns: [t.eventId, t.articleId],
    }),
    foreignKey({
      name: 'event_articles_event_id_fkey',
      columns: [t.eventId],
      foreignColumns: [events.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'event_articles_article_id_fkey',
      columns: [t.articleId],
      foreignColumns: [articles.id],
    }).onDelete('cascade'),
    index('event_articles_article_idx').on(t.articleId),
  ],
);

export const topicEvents = pgTable(
  'topic_events',
  {
    topicId: uuid('topic_id').notNull(),
    criteriaVersion: integer('criteria_version').notNull(),
    eventId: uuid('event_id').notNull(),
    eventVersion: integer('event_version').notNull(),
    isMatch: boolean('is_match').notNull(),
    isCritical: boolean('is_critical').notNull().default(false),
    matchedAt: timestamptz('matched_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'topic_events_pkey',
      columns: [t.topicId, t.criteriaVersion, t.eventId, t.eventVersion],
    }),
    foreignKey({
      name: 'topic_events_topic_id_fkey',
      columns: [t.topicId],
      foreignColumns: [topics.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'topic_events_event_id_fkey',
      columns: [t.eventId],
      foreignColumns: [events.id],
    }).onDelete('cascade'),
    check('topic_events_criteria_version_check', sql`${t.criteriaVersion} > 0`),
    check('topic_events_event_version_check', sql`${t.eventVersion} > 0`),
    check('topic_events_check', sql`NOT ${t.isCritical} OR ${t.isMatch}`),
    index('topic_events_event_idx').on(t.eventId),
    index('topic_events_feed_idx')
      .on(t.topicId, t.criteriaVersion, t.eventId, t.eventVersion)
      .where(sql`${t.isMatch}`),
  ],
);

// Учёт доставки используется только при включённых уведомлениях.
export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    eventId: uuid('event_id').notNull(),
    eventVersion: integer('event_version').notNull(),
    channel: text('channel').notNull(),
    status: text('status').notNull().default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    nextAttemptAt: timestamptz('next_attempt_at').notNull().defaultNow(),
    lastError: text('last_error'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    sentAt: timestamptz('sent_at'),
  },
  (t) => [
    foreignKey({
      name: 'notification_deliveries_user_id_fkey',
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'notification_deliveries_event_id_fkey',
      columns: [t.eventId],
      foreignColumns: [events.id],
    }).onDelete('cascade'),
    unique('notification_deliveries_user_event_version_channel_key').on(
      t.userId,
      t.eventId,
      t.eventVersion,
      t.channel,
    ),
    check(
      'notification_deliveries_event_version_check',
      sql`${t.eventVersion} > 0`,
    ),
    check(
      'notification_deliveries_channel_check',
      sql`btrim(${t.channel}) <> ''`,
    ),
    check(
      'notification_deliveries_status_check',
      sql`${t.status} IN ('pending', 'sent', 'failed')`,
    ),
    check(
      'notification_deliveries_attempt_count_check',
      sql`${t.attemptCount} >= 0`,
    ),
    check(
      'notification_deliveries_check',
      sql`(${t.status} = 'sent') = (${t.sentAt} IS NOT NULL)`,
    ),
    index('notification_deliveries_event_idx').on(t.eventId),
    index('notification_deliveries_pending_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const llmUsageStages = [
  'ranking',
  'summarization',
  'topic_generation',
  'article_event_matching',
  'topic_event_matching',
  'embedding',
] as const;

export const llmUsage = pgTable(
  'llm_usage',
  {
    id: bigint('id', { mode: 'bigint' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    requestedAt: timestamptz('requested_at').notNull(),
    stage: text('stage').$type<(typeof llmUsageStages)[number]>().notNull(),
    model: text('model'),
    promptTokens: bigint('prompt_tokens', { mode: 'number' }),
    completionTokens: bigint('completion_tokens', { mode: 'number' }),
    totalTokens: bigint('total_tokens', { mode: 'number' }),
  },
  (t) => [
    index('llm_usage_requested_at_idx').on(t.requestedAt),
    check(
      'llm_usage_stage_check',
      sql`${t.stage} IN ('ranking', 'summarization', 'topic_generation', 'article_event_matching', 'topic_event_matching', 'embedding')`,
    ),
  ],
);
