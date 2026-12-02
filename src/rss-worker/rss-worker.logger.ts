import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export class RssWorkerLogger extends ConsoleLogger {
  private readonly path = resolve('logs/rss-worker.log');
  private writeFailed = false;

  constructor() {
    super({ json: true });
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    appendFileSync(this.path, '', { mode: 0o600 });
  }

  protected override printAsJson(
    message: unknown,
    options: {
      context: string;
      logLevel: LogLevel;
      writeStreamType?: 'stdout' | 'stderr';
      errorStack?: unknown;
    },
  ): void {
    const entry = this.getJsonLogObject(message, options);
    const line = this.stringifyJsonLogObject(entry) + '\n';
    process[options.writeStreamType ?? 'stdout'].write(line);
    try {
      appendFileSync(this.path, line, { mode: 0o600 });
      this.writeFailed = false;
    } catch (error) {
      if (!this.writeFailed) {
        this.writeFailed = true;
        super.printAsJson(error, {
          context: 'RssWorkerLogger',
          logLevel: 'error',
          writeStreamType: 'stderr',
        });
      }
    }
  }
}
