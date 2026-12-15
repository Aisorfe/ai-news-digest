import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import type { ResolutionPhase } from './google-news-batch-resolver';
import { rssWorkerSettings } from '../rss-worker.config';

export class SourceRateLimitError extends Error {
  readonly status = 429;
  returned = 0;
  unresolved = 0;
  constructor(
    readonly source: string,
    readonly pausedUntil: number,
  ) {
    super(`RSS source ${source} is rate limited`);
  }
}

export function retryAfterDeadline(
  value: string | null,
  now: number,
): number | undefined {
  if (!value) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(value.trim())) {
    return Math.min(8640000000000000, now + Number(value) * 1000);
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(now, date);
}

@Injectable()
export class SourceRequestGate {
  private readonly logger = new Logger(SourceRequestGate.name);
  private readonly settings;
  private readonly paused = new Map<string, number>();
  private readonly nextRequest = new Map<string, number>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly abort = new AbortController();

  constructor(config: ConfigService) {
    this.settings = rssWorkerSettings(config);
  }

  pausedUntil(source: string): number {
    return this.paused.get(source) ?? 0;
  }
  isPaused(source: string): boolean {
    return this.pausedUntil(source) > Date.now();
  }
  pause(source: string, until: number) {
    this.paused.set(source, Math.max(until, this.pausedUntil(source)));
  }
  stop() {
    this.abort.abort();
  }

  request(
    source: string,
    url: string,
    init: RequestInit = {},
    timeoutMs = this.settings.RSS_TIMEOUT_MS,
    context?: { queryId: string } & (
      | { kind: 'rss_search' }
      | { kind: 'resolve_original'; phase: ResolutionPhase }
    ),
  ): Promise<Response> {
    const previous = this.tails.get(source) ?? Promise.resolve();
    const request = previous.then(async () => {
      this.abort.signal.throwIfAborted();
      if (this.isPaused(source))
        throw new SourceRateLimitError(source, this.pausedUntil(source));
      const waitMs = Math.max(
        0,
        (this.nextRequest.get(source) ?? 0) - Date.now(),
      );
      if (waitMs) await delay(waitMs, undefined, { signal: this.abort.signal });
      this.abort.signal.throwIfAborted();
      if (this.isPaused(source))
        throw new SourceRateLimitError(source, this.pausedUntil(source));
      this.nextRequest.set(
        source,
        Date.now() + this.settings.RSS_SOURCE_MIN_INTERVAL_MS,
      );
      const signals = [this.abort.signal, AbortSignal.timeout(timeoutMs)];
      if (init.signal) signals.push(init.signal);
      const startedAt = Date.now();
      const response = await fetch(url, {
        ...init,
        redirect: 'manual',
        signal: AbortSignal.any(signals),
      }).catch((error: unknown) => {
        if (context) {
          this.logger.warn({
            event: 'rss_source_http',
            source,
            ...context,
            outcome: 'failure',
            durationMs: Date.now() - startedAt,
          });
        }
        throw error;
      });
      if (context) {
        const log = {
          event: 'rss_source_http',
          source,
          ...context,
          status: response.status,
          durationMs: Date.now() - startedAt,
        };
        if (response.status === 429) {
          this.logger.warn({
            ...log,
            retryAfter: response.headers.get('retry-after'),
          });
        } else {
          this.logger.debug(log);
        }
      }
      if (response.status === 429) {
        const now = Date.now();
        const until = Math.max(
          now + this.settings.RSS_RETRY_BASE_MS,
          retryAfterDeadline(response.headers.get('retry-after'), now) ?? 0,
        );
        this.pause(source, until);
        await response.body?.cancel().catch(() => undefined);
        throw new SourceRateLimitError(source, this.pausedUntil(source));
      }
      return response;
    });
    this.tails.set(
      source,
      request.then(
        () => undefined,
        () => undefined,
      ),
    );
    return request;
  }
}
