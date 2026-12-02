import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, exists, or, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { DatabaseService } from '../database/database.service';
import {
  articles,
  eventArticles,
  events,
  topicEvents,
  topics,
  users,
  userTopics,
} from '../database/schema';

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

@Injectable()
export class EventsRepository {
  constructor(private readonly database: DatabaseService) {}

  async list(): Promise<EventWithArticles[]> {
    const entries = await this.findWithArticles();
    return entries
      .map(({ topics: _topics, ...event }) => event)
      .sort((a, b) => b.articles.length - a.articles.length);
  }

  async listFeed(
    identity: AuthenticatedUser,
    topicId?: string,
    sort?: FeedSort,
  ) {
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
    if (!user) return [];

    const matches = (filterTopicId?: string) =>
      db
        .selectDistinct({ name: topics.topicText })
        .from(userTopics)
        .innerJoin(topics, eq(topics.id, userTopics.topicId))
        .innerJoin(
          topicEvents,
          and(
            eq(topicEvents.topicId, topics.id),
            eq(topicEvents.criteriaVersion, topics.criteriaVersion),
          ),
        )
        .where(
          and(
            eq(userTopics.userId, user.id),
            filterTopicId === undefined
              ? undefined
              : eq(userTopics.topicId, filterTopicId),
            eq(topicEvents.eventId, events.id),
            eq(topicEvents.eventVersion, events.version),
            eq(topicEvents.isMatch, true),
            or(
              eq(userTopics.criticalOnly, false),
              eq(topicEvents.isCritical, true),
            ),
          ),
        )
        .orderBy(asc(topics.topicText));

    let entries = await this.findWithArticles(
      and(eq(events.summaryVersion, events.version), exists(matches(topicId))),
      sql<string[]>`ARRAY${matches()}`,
    );
    if (sort === FeedSort.ArticleCount) {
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
    return entries.map((event) => ({
      ...event,
      summary:
        user.summaryLength === 'short'
          ? event.summaryShort
          : event.summaryStandard,
    }));
  }

  private async findWithArticles(
    condition?: SQL,
    topicNames = sql<string[]>`ARRAY[]::text[]`,
  ): Promise<(EventWithArticles & { topics: string[] })[]> {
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
          firstSeenAt: events.firstSeenAt,
          lastMaterialUpdateAt: events.lastMaterialUpdateAt,
          topics: topicNames,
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
      .leftJoin(eventArticles, eq(events.id, eventArticles.eventId))
      .leftJoin(articles, eq(eventArticles.articleId, articles.id))
      .where(condition)
      .orderBy(
        desc(events.lastMaterialUpdateAt),
        asc(events.id),
        asc(articles.id),
      );

    const grouped = new Map<string, EventWithArticles & { topics: string[] }>();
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
