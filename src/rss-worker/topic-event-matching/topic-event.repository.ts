import { Injectable } from '@nestjs/common';
import { and, eq, exists, isNotNull, notExists, sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import {
  eventArticles,
  events,
  queryArticles,
  topicArticleRankings,
  topicEvents,
  topics,
  topicSearchQueries,
} from '../../database/schema';

type CandidateCursor = Pick<
  typeof topicEvents.$inferSelect,
  'eventId' | 'topicId'
>;
type CandidateVersion = Pick<
  typeof topicEvents.$inferSelect,
  'eventId' | 'eventVersion' | 'topicId' | 'criteriaVersion'
>;

@Injectable()
export class TopicEventRepository {
  constructor(private readonly database: DatabaseService) {}

  findPending(limit: number, after?: CandidateCursor, rankingEnabled = false) {
    const db = this.database.db;
    return db
      .selectDistinctOn([events.id, topics.id], {
        eventId: events.id,
        eventVersion: events.version,
        topicId: topics.id,
        criteriaVersion: topics.criteriaVersion,
        summaryStandard: sql<string>`${events.summaryStandard}`,
        matchCriteria: topics.matchCriteria,
      })
      .from(eventArticles)
      .innerJoin(events, eq(events.id, eventArticles.eventId))
      .innerJoin(
        queryArticles,
        eq(queryArticles.articleId, eventArticles.articleId),
      )
      .innerJoin(
        topicSearchQueries,
        eq(topicSearchQueries.searchQueryId, queryArticles.searchQueryId),
      )
      .innerJoin(topics, eq(topics.id, topicSearchQueries.topicId))
      .where(
        and(
          eq(topics.generationStatus, 'ready'),
          eq(events.summaryVersion, events.version),
          sql`btrim(${events.summaryStandard}) <> ''`,
          rankingEnabled
            ? exists(
                db
                  .select({ one: sql`1` })
                  .from(topicArticleRankings)
                  .where(
                    and(
                      eq(topicArticleRankings.topicId, topics.id),
                      eq(
                        topicArticleRankings.articleId,
                        eventArticles.articleId,
                      ),
                      eq(topicArticleRankings.selected, true),
                      isNotNull(topicArticleRankings.score),
                    ),
                  ),
              )
            : undefined,
          after
            ? sql`(${events.id}, ${topics.id}) > (${after.eventId}::uuid, ${after.topicId}::uuid)`
            : undefined,
          notExists(
            db
              .select({ one: sql`1` })
              .from(topicEvents)
              .where(
                and(
                  eq(topicEvents.topicId, topics.id),
                  eq(topicEvents.eventId, events.id),
                  eq(topicEvents.eventVersion, events.version),
                ),
              ),
          ),
        ),
      )
      .orderBy(events.id, topics.id)
      .limit(limit);
  }

  async save(candidate: CandidateVersion, isMatch: boolean): Promise<boolean> {
    const result = await this.database.db.execute(sql`
      INSERT INTO ${topicEvents} (topic_id, criteria_version, event_id, event_version, is_match)
      SELECT t.id, t.criteria_version, e.id, e.version, ${isMatch}
      FROM ${topics} AS t
      CROSS JOIN ${events} AS e
      WHERE t.id = ${candidate.topicId} AND t.criteria_version = ${candidate.criteriaVersion}
        AND e.id = ${candidate.eventId} AND e.version = ${candidate.eventVersion}
        AND e.summary_version = e.version
        AND NOT EXISTS (
          SELECT 1 FROM ${topicEvents} AS previous
          WHERE previous.topic_id = t.id AND previous.event_id = e.id
            AND previous.event_version = e.version
        )
      FOR SHARE OF t, e
      ON CONFLICT (topic_id, criteria_version, event_id, event_version) DO NOTHING
    `);
    return result.rowCount === 1;
  }
}
