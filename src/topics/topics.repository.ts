import { Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, exists, gte, isNotNull, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import {
  users,
  topics,
  userTopics,
  searchQueries,
  topicSearchQueries,
  topicArticleRankings,
} from '../database/schema';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import type { TopicSettings } from './create-topic.dto';
import type { TopicPlan } from './topics.types';
import { TOPIC_RANKING_WAIT_FOR_RSS_MS } from './ranking-schedule';

type Reader = Pick<DatabaseService['db'], 'select'>;
const topicFields = {
  id: topics.id,
  text: topics.topicText,
  minArticleScore: topics.minArticleScore,
  createdAt: topics.createdAt,
};
const subscribedTopicFields = {
  ...topicFields,
  notificationsEnabled: userTopics.notificationsEnabled,
};

@Injectable()
export class TopicsRepository {
  constructor(private readonly database: DatabaseService) {}

  list(identity: AuthenticatedUser) {
    return this.database.db
      .select(subscribedTopicFields)
      .from(users)
      .innerJoin(userTopics, eq(userTopics.userId, users.id))
      .innerJoin(topics, eq(topics.id, userTopics.topicId))
      .where(
        and(
          eq(users.authIssuer, identity.iss),
          eq(users.authSubject, identity.sub),
        ),
      )
      .orderBy(asc(topics.topicText), asc(topics.id));
  }

  async removeSubscription(
    identity: AuthenticatedUser,
    topicId: string,
  ): Promise<void> {
    const db = this.database.db;
    const owner = db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.id, userTopics.userId),
          eq(users.authIssuer, identity.iss),
          eq(users.authSubject, identity.sub),
        ),
      );
    await db
      .delete(userTopics)
      .where(and(eq(userTopics.topicId, topicId), exists(owner)));
  }

  async findUser(identity: AuthenticatedUser) {
    const [user] = await this.database.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.authIssuer, identity.iss),
          eq(users.authSubject, identity.sub),
        ),
      )
      .limit(1);
    return user;
  }

  findExisting(
    userId: string,
    text: string,
    reader: Reader = this.database.db,
  ) {
    return reader
      .select(subscribedTopicFields)
      .from(userTopics)
      .innerJoin(topics, eq(topics.id, userTopics.topicId))
      .where(and(eq(userTopics.userId, userId), eq(topics.topicText, text)))
      .limit(1)
      .then(([topic]) => topic);
  }

  async updateSettings(
    identity: AuthenticatedUser,
    topicId: string,
    { minArticleScore, notificationsEnabled }: TopicSettings,
  ) {
    return this.database.db.transaction(async (tx) => {
      const [subscription] = await tx
        .select({ userId: userTopics.userId })
        .from(userTopics)
        .innerJoin(users, eq(users.id, userTopics.userId))
        .where(
          and(
            eq(userTopics.topicId, topicId),
            eq(users.authIssuer, identity.iss),
            eq(users.authSubject, identity.sub),
          ),
        )
        .for('update', { of: userTopics });
      if (!subscription) return undefined;
      const subscribed = and(
        eq(userTopics.topicId, topicId),
        eq(userTopics.userId, subscription.userId),
      );
      if (notificationsEnabled !== undefined) {
        await tx
          .update(userTopics)
          .set({ notificationsEnabled })
          .where(subscribed);
      }
      if (minArticleScore !== undefined) {
        await tx
          .update(topics)
          .set({ minArticleScore, updatedAt: sql`now()` })
          .where(eq(topics.id, topicId));
        await tx
          .update(topicArticleRankings)
          .set({ selected: gte(topicArticleRankings.score, minArticleScore) })
          .where(
            and(
              eq(topicArticleRankings.topicId, topicId),
              isNotNull(topicArticleRankings.score),
            ),
          );
      }
      const [topic] = await tx
        .select(subscribedTopicFields)
        .from(userTopics)
        .innerJoin(topics, eq(topics.id, userTopics.topicId))
        .where(subscribed);
      return topic;
    });
  }

  async create(
    userId: string,
    text: string,
    plan: TopicPlan,
    source: string,
    sourceParams: Record<string, unknown>,
    minArticleScore?: number,
    notificationsEnabled = false,
  ) {
    return this.database.db.transaction(
      async (tx) => {
        const [user] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, userId))
          .for('update');
        if (!user) throw new NotFoundException('Local user profile not found');
        const existing = await this.findExisting(userId, text, tx);
        if (existing) return { topic: existing, created: false };

        const [topic] = await tx
          .insert(topics)
          .values({
            topicText: text,
            minArticleScore,
            matchCriteria: plan.matchCriteria,
            nextArticleRankingAt: sql`now() + (${TOPIC_RANKING_WAIT_FOR_RSS_MS} * interval '1 millisecond')`,
          })
          .returning(topicFields);
        if (!topic) throw new Error('Topic insert returned no row');
        await tx
          .insert(userTopics)
          .values({ userId, topicId: topic.id, notificationsEnabled });

        // Единый порядок захвата уникальных ключей уменьшает риск взаимных блокировок.
        for (const query of [...plan.queries].sort((a, b) =>
          a.normalizedQuery < b.normalizedQuery
            ? -1
            : a.normalizedQuery > b.normalizedQuery
              ? 1
              : 0,
        )) {
          const [inserted] = await tx
            .insert(searchQueries)
            .values({
              source,
              sourceParams,
              queryText: query.text,
              normalizedQuery: query.normalizedQuery,
            })
            .onConflictDoNothing({
              target: [
                searchQueries.source,
                searchQueries.normalizedQuery,
                searchQueries.sourceParams,
              ],
            })
            .returning({ id: searchQueries.id });
          // Отдельный SELECT видит конкурентно закоммиченную запись в READ COMMITTED.
          // Никаких UPDATE: расписание и история опроса переиспользуемой записи сохраняются.
          const queryRow =
            inserted ??
            (
              await tx
                .select({ id: searchQueries.id })
                .from(searchQueries)
                .where(
                  and(
                    eq(searchQueries.source, source),
                    eq(searchQueries.normalizedQuery, query.normalizedQuery),
                    eq(searchQueries.sourceParams, sourceParams),
                  ),
                )
                .limit(1)
            )[0];
          if (!queryRow) throw new Error('Search query insert returned no row');
          await tx.insert(topicSearchQueries).values({
            topicId: topic.id,
            searchQueryId: queryRow.id,
          });
        }
        return { topic: { ...topic, notificationsEnabled }, created: true };
      },
      { isolationLevel: 'read committed' },
    );
  }
}
