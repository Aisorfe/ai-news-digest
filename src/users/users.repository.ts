import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { users } from '../database/schema';
import type { AuthenticatedIdentity, SummaryLength } from './users.types';

@Injectable()
export class UsersRepository {
  constructor(private readonly database: DatabaseService) {}

  async upsert(identity: AuthenticatedIdentity, summaryLength?: SummaryLength) {
    // Отсутствующие утверждения не затирают существующие настройки и email.
    const email =
      identity.email === undefined ? sql`${users.email}` : sql`excluded.email`;
    const summary =
      summaryLength === undefined
        ? sql`${users.summaryLength}`
        : sql`excluded.summary_length`;

    const [user] = await this.database.db
      .insert(users)
      .values({
        authIssuer: identity.iss,
        authSubject: identity.sub,
        email: identity.email,
        summaryLength,
      })
      .onConflictDoUpdate({
        target: [users.authIssuer, users.authSubject],
        set: {
          email,
          summaryLength: summary,
          updatedAt: sql`CASE
            WHEN ${users.email} IS DISTINCT FROM ${email}
              OR ${users.summaryLength} IS DISTINCT FROM ${summary}
            THEN clock_timestamp()
            ELSE ${users.updatedAt}
          END`,
        },
      })
      .returning({
        id: users.id,
        email: users.email,
        summaryLength: users.summaryLength,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      });

    if (!user) throw new Error('User upsert returned no profile');
    return user;
  }
}
