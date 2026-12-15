import { Injectable } from '@nestjs/common';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import { googleNewsLinkCache } from '../../database/schema';

@Injectable()
export class GoogleNewsLinkCacheRepository {
  constructor(private readonly database: DatabaseService) {}

  async find(googleUrl: string): Promise<string | undefined> {
    const [entry] = await this.database.db
      .select({ canonicalUrl: googleNewsLinkCache.canonicalUrl })
      .from(googleNewsLinkCache)
      .where(
        and(
          eq(googleNewsLinkCache.googleUrl, googleUrl),
          gt(googleNewsLinkCache.expiresAt, sql`now()`),
        ),
      );
    return entry?.canonicalUrl;
  }

  async save(googleUrl: string, canonicalUrl: string): Promise<void> {
    const entry = { canonicalUrl, expiresAt: sql`now() + interval '7 days'` };
    await this.database.db
      .insert(googleNewsLinkCache)
      .values({ googleUrl, ...entry })
      .onConflictDoUpdate({
        target: googleNewsLinkCache.googleUrl,
        set: entry,
      });
  }

  async deleteExpired(): Promise<void> {
    await this.database.db
      .delete(googleNewsLinkCache)
      .where(lte(googleNewsLinkCache.expiresAt, sql`now()`));
  }
}
