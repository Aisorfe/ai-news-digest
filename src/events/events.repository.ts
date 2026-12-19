import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { DatabaseService } from '../database/database.service';
import {
  articles,
  eventArticles,
  events,
  topicEvents,
  topicArticleRankings,
  topics,
  users,
  userEventReads,
  userTopics,
} from '../database/schema';
import { rssWorkerSettings } from '../rss-worker/rss-worker.config';

type EventArticle = Pick<
  typeof articles.$inferSelect,
  | 'id'
  | 'canonicalUrl'
  | 'title'
  | 'publisher'
  | 'publishedAt'
  | 'summaryStandard'
  | 'summaryShort'
>;
type EventWithArticles = Omit<typeof events.$inferSelect, 'embedding'> & {
  articles: EventArticle[];
};

export enum FeedSort {
  PublishedAt = 'publishedAt',
  ArticleCount = 'articleCount',
}

export type FeedCursor = { rank: string; updated: string; id: string };
type TopicScores = Record<string, number>;
type FeedEvent = EventWithArticles & {
  topics: string[];
  topicScores: TopicScores;
  readAt: Date | null;
};

type FeedOptions =
  { sidebar: true } | { limit: number; cursor?: FeedCursor; hotOnly: boolean };

@Injectable()
export class EventsRepository {
  private readonly rankingEnabled: boolean;

  constructor(
    private readonly database: DatabaseService,
    config: ConfigService,
  ) {
    this.rankingEnabled = rssWorkerSettings(config).RSS_ARTICLE_RANKING_ENABLED;
  }

  async list(): Promise<EventWithArticles[]> {
    const entries = await this.findWithArticles();
    return entries
      .map(
        ({
          topics: _topics,
          topicScores: _scores,
          readAt: _readAt,
          ...event
        }) => event,
      )
      .sort((a, b) => b.articles.length - a.articles.length);
  }

  async listFeed(
    identity: AuthenticatedUser,
    topicId?: string,
    sort?: FeedSort,
    options?: FeedOptions,
  ) {
    const db = this.database.db;
    const user = await this.findUser(identity);
    if (!user) {
      if (options && 'sidebar' in options)
        return { userId: null, total: 0, counts: {}, events: [] };
      return options && 'limit' in options
        ? { events: [], nextCursor: null }
        : [];
    }

    const condition = this.visibleInFeed(user.id, topicId);
    const names = sql<string[]>`ARRAY${this.matchingTopics(user.id)}`;
    const count = sql`(SELECT count(*) FROM ${eventArticles} WHERE ${eventArticles.eventId} = ${events.id})`;
    const isHot = sql<boolean>`${count} >= 5`;
    if (options && 'sidebar' in options) {
      const index = await db
        .select({
          id: events.id,
          topics: names,
          isHot,
          topicIds: sql<
            string[]
          >`ARRAY${this.matchingTopics(user.id, undefined, 'ids')}`,
          readAt: userEventReads.readAt,
          title: events.title,
          summaryShort: events.summaryShort,
          notificationTopics: sql<
            string[]
          >`ARRAY${this.matchingTopics(user.id, undefined, 'names', true)}`,
        })
        .from(events)
        .leftJoin(userEventReads, this.readForUser(user.id))
        .where(condition);
      const counts = new Map<string, number>();
      for (const event of index) {
        for (const name of event.topics)
          counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      return {
        userId: user.id,
        total: index.length,
        counts: Object.fromEntries(counts),
        events: index.map(({ title, summaryShort, ...event }) => ({
          ...event,
          notificationTitle:
            event.notificationTopics.length && event.readAt === null
              ? summaryShort?.trim() || title
              : null,
        })),
      };
    }

    const appeared = sql`(SELECT extract(epoch from min(matched_at))
      FROM ${this.matchingTopics(user.id, topicId, 'matchedAt')} AS matching)`;
    let nextCursor: string | null = null;
    let pageIds: string[] | undefined;
    if (options && 'limit' in options) {
      const updated = sql`extract(epoch from ${events.lastMaterialUpdateAt})`;
      const rank =
        sort === FeedSort.ArticleCount
          ? count
          : sort === FeedSort.PublishedAt
            ? sql`coalesce((SELECT extract(epoch from max(${articles.publishedAt}))
          FROM ${eventArticles} JOIN ${articles} ON ${articles.id} = ${eventArticles.articleId}
          WHERE ${eventArticles.eventId} = ${events.id}), -1e20)`
            : appeared;
      const cursor = options.cursor;
      const rows = await db
        .select({
          id: events.id,
          rank: sql<string>`(${rank})::text`,
          updated: sql<string>`(${updated})::text`,
        })
        .from(events)
        .where(
          and(
            condition,
            options.hotOnly ? isHot : undefined,
            cursor
              ? sql`((${rank}, ${updated}) < (${cursor.rank}::numeric, ${cursor.updated}::numeric)
          OR ((${rank}, ${updated}) = (${cursor.rank}::numeric, ${cursor.updated}::numeric) AND ${events.id} > ${cursor.id}::uuid))`
              : undefined,
          ),
        )
        .orderBy(desc(rank), desc(updated), asc(events.id))
        .limit(options.limit + 1);
      pageIds = rows.slice(0, options.limit).map(({ id }) => id);
      if (rows.length > options.limit) {
        nextCursor = Buffer.from(
          JSON.stringify(rows[options.limit - 1]),
        ).toString('base64url');
      }
    }

    let entries =
      pageIds?.length === 0
        ? []
        : await this.findWithArticles(
            pageIds ? and(condition, inArray(events.id, pageIds)) : condition,
            names,
            user.id,
            this.rankingEnabled
              ? sql<TopicScores>`(
                  SELECT coalesce(jsonb_object_agg(value, score ORDER BY score), '{}'::jsonb)
                  FROM ${this.matchingTopics(user.id, undefined, 'scores')} AS matching
                  WHERE score IS NOT NULL
                )`
              : undefined,
            sort === undefined && !pageIds ? appeared : undefined,
          );
    if (pageIds) {
      const entriesById = new Map(entries.map((event) => [event.id, event]));
      entries = pageIds.flatMap((id) => {
        const event = entriesById.get(id);
        return event ? [event] : [];
      });
    } else if (sort === FeedSort.ArticleCount) {
      entries.sort((a, b) => b.articles.length - a.articles.length);
    } else if (sort === FeedSort.PublishedAt) {
      entries = entries
        .map((event) => ({
          event,
          latestPublication: event.articles.reduce(
            (latest, article) =>
              Math.max(latest, article.publishedAt?.getTime() ?? latest),
            Number.MIN_SAFE_INTEGER,
          ),
        }))
        .sort((a, b) => b.latestPublication - a.latestPublication)
        .map(({ event }) => event);
    }
    const result = entries.map((event) => ({
      ...event,
      summary:
        user.summaryLength === 'short'
          ? event.summaryShort
          : event.summaryStandard,
    }));
    return pageIds ? { events: result, nextCursor } : result;
  }

  async markRead(
    identity: AuthenticatedUser,
    scope: { eventIds: string[] } | { topicId: string } | { all: true },
  ) {
    const user = await this.findUser(identity);
    if (!user) return [];

    const db = this.database.db;
    const visibleEvents = db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          this.visibleInFeed(
            user.id,
            'topicId' in scope ? scope.topicId : undefined,
          ),
          'eventIds' in scope ? inArray(events.id, scope.eventIds) : undefined,
        ),
      );

    const { rows } = await db.execute<{ id: string }>(sql`
      WITH visible AS (${visibleEvents}),
      read_marks AS (
        INSERT INTO ${userEventReads} ("user_id", "event_id")
        SELECT ${user.id}::uuid, visible.id FROM visible ORDER BY visible.id
        ON CONFLICT ("user_id", "event_id") DO NOTHING
      )
      SELECT id FROM visible
    `);
    return rows.map(({ id }) => id);
  }

  private async findUser(identity: AuthenticatedUser) {
    const db = this.database.db;
    const [user] = await db
      .select({ id: users.id, summaryLength: users.summaryLength })
      .from(users)
      .where(
        and(
          eq(users.authIssuer, identity.iss),
          eq(users.authSubject, identity.sub),
        ),
      );
    return user;
  }

  private visibleInFeed(userId: string, topicId?: string) {
    return and(
      eq(events.summaryVersion, events.version),
      exists(this.matchingTopics(userId, topicId)),
    );
  }

  private matchingTopics(
    userId: string,
    filterTopicId?: string,
    projection: 'names' | 'ids' | 'scores' | 'matchedAt' = 'names',
    notificationsOnly = false,
  ) {
    const db = this.database.db;
    const field = projection === 'ids' ? topics.id : topics.topicText;
    return db
      .selectDistinct({
        value: sql<string>`${field}`.as('value'),
        ...(projection === 'matchedAt'
          ? { matchedAt: sql`${topicEvents.matchedAt}`.as('matched_at') }
          : {}),
        ...(projection === 'scores'
          ? {
              score: sql<number | null>`(
                SELECT max(${topicArticleRankings.score})
                FROM ${eventArticles}
                JOIN ${topicArticleRankings}
                  ON ${topicArticleRankings.articleId} = ${eventArticles.articleId}
                WHERE ${eventArticles.eventId} = ${events.id}
                  AND ${topicArticleRankings.topicId} = ${topics.id}
              )`.as('score'),
            }
          : {}),
      })
      .from(userTopics)
      .innerJoin(topics, eq(topics.id, userTopics.topicId))
      .innerJoin(
        topicEvents,
        and(
          eq(topicEvents.topicId, topics.id),
          eq(
            topicEvents.criteriaVersion,
            sql`(SELECT max(previous.criteria_version)
              FROM ${topicEvents} AS previous
              WHERE previous.topic_id = ${topics.id}
                AND previous.event_id = ${events.id}
                AND previous.event_version = ${events.version})`,
          ),
        ),
      )
      .where(
        and(
          eq(userTopics.userId, userId),
          notificationsOnly
            ? eq(userTopics.notificationsEnabled, true)
            : undefined,
          filterTopicId === undefined
            ? undefined
            : eq(userTopics.topicId, filterTopicId),
          eq(topicEvents.eventId, events.id),
          eq(topicEvents.eventVersion, events.version),
          eq(topicEvents.isMatch, true),
          this.rankingEnabled
            ? exists(
                db
                  .select({ one: sql`1` })
                  .from(eventArticles)
                  .innerJoin(
                    topicArticleRankings,
                    eq(topicArticleRankings.articleId, eventArticles.articleId),
                  )
                  .where(
                    and(
                      eq(eventArticles.eventId, events.id),
                      eq(topicArticleRankings.topicId, topics.id),
                      eq(topicArticleRankings.selected, true),
                      isNotNull(topicArticleRankings.score),
                    ),
                  ),
              )
            : undefined,
          or(
            eq(userTopics.criticalOnly, false),
            eq(topicEvents.isCritical, true),
          ),
        ),
      )
      .orderBy(asc(field));
  }

  private readForUser(userId?: string) {
    return userId === undefined
      ? sql`false`
      : and(
          eq(userEventReads.userId, userId),
          eq(userEventReads.eventId, events.id),
        );
  }

  private async findWithArticles(
    condition?: SQL,
    topicNames = sql<string[]>`ARRAY[]::text[]`,
    userId?: string,
    topicScores = sql<TopicScores>`'{}'::jsonb`,
    appeared?: SQL,
  ): Promise<FeedEvent[]> {
    const rows = await this.database.db
      .select({
        event: {
          id: events.id,
          storyId: events.storyId,
          title: events.title,
          facts: events.facts,
          summaryShort: events.summaryShort,
          summaryStandard: events.summaryStandard,
          version: events.version,
          summaryVersion: events.summaryVersion,
          occurredAt: events.occurredAt,
          newsType: events.newsType,
          firstSeenAt: events.firstSeenAt,
          lastMaterialUpdateAt: events.lastMaterialUpdateAt,
          topics: topicNames,
          topicScores,
          readAt: userEventReads.readAt,
        },
        article: {
          id: articles.id,
          canonicalUrl: articles.canonicalUrl,
          title: articles.title,
          publisher: articles.publisher,
          publishedAt: articles.publishedAt,
          summaryStandard: articles.summaryStandard,
          summaryShort: articles.summaryShort,
        },
      })
      .from(events)
      .leftJoin(userEventReads, this.readForUser(userId))
      .leftJoin(eventArticles, eq(events.id, eventArticles.eventId))
      .leftJoin(articles, eq(eventArticles.articleId, articles.id))
      .where(condition)
      .orderBy(
        ...(appeared ? [desc(appeared)] : []),
        desc(events.lastMaterialUpdateAt),
        asc(events.id),
        asc(articles.id),
      );

    const grouped = new Map<string, FeedEvent>();
    for (const { event, article } of rows) {
      let entry = grouped.get(event.id);
      if (!entry) {
        entry = { ...event, articles: [] };
        grouped.set(event.id, entry);
      }
      if (article) entry.articles.push(article);
    }

    return [...grouped.values()];
  }
}
