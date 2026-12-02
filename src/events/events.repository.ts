import { Injectable } from '@nestjs/common';
import { asc, desc, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { articles, eventArticles, events } from '../database/schema';

type EventArticle = Pick<
  typeof articles.$inferSelect,
  'id' | 'canonicalUrl' | 'title' | 'publisher' | 'publishedAt' | 'llmSummary'
>;
type EventWithArticles = Omit<typeof events.$inferSelect, 'embedding'> & {
  articles: EventArticle[];
};

@Injectable()
export class EventsRepository {
  constructor(private readonly database: DatabaseService) {}

  async list(): Promise<EventWithArticles[]> {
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
        },
        article: {
          id: articles.id,
          canonicalUrl: articles.canonicalUrl,
          title: articles.title,
          publisher: articles.publisher,
          publishedAt: articles.publishedAt,
          llmSummary: articles.llmSummary,
        },
      })
      .from(events)
      .leftJoin(eventArticles, eq(events.id, eventArticles.eventId))
      .leftJoin(articles, eq(eventArticles.articleId, articles.id))
      .orderBy(
        desc(events.lastMaterialUpdateAt),
        asc(events.id),
        asc(articles.id),
      );

    const grouped = new Map<string, EventWithArticles>();
    for (const { event, article } of rows) {
      let entry = grouped.get(event.id);
      if (!entry) {
        entry = { ...event, articles: [] };
        grouped.set(event.id, entry);
      }
      if (article) entry.articles.push(article);
    }

    return [...grouped.values()].sort(
      (a, b) => b.articles.length - a.articles.length,
    );
  }
}
