import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { ConfigService } from '@nestjs/config';

interface RankingProcess {
  child: ChildProcessWithoutNullStreams;
  lines: AsyncIterator<string>;
  topics: Map<string, number>;
}

export class LocalRankingClient {
  private worker?: RankingProcess;
  private readonly python;
  private readonly encoderDir;

  constructor(config: ConfigService) {
    this.python = config.get<string>('RSS_ARTICLE_RANKING_PYTHON') ?? 'python3';
    this.encoderDir =
      config.get<string>('RSS_ARTICLE_RANKING_ENCODER_DIR') ??
      'src/models/article-ranking-encoder';
  }

  async start() {
    if (this.worker) return this.worker;
    const child = spawn(this.python, [
      '-B',
      resolve('src/models/article_ranking_runtime.py'),
      '--encoder-dir',
      resolve(this.encoderDir),
    ]);
    const output = createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });
    const worker: RankingProcess = {
      child,
      lines: output[Symbol.asyncIterator](),
      topics: new Map(),
    };
    this.worker = worker;
    child.stderr.pipe(process.stderr, { end: false });
    child.stdin.on('error', () => child.kill());
    child.once('close', () => {
      output.close();
      if (this.worker === worker) this.worker = undefined;
    });
    try {
      const ready = await this.read(worker);
      const topics = ready?.topics;
      if (!topics || typeof topics !== 'object' || Array.isArray(topics))
        throw new Error('Local ranking did not report its trained topics');
      for (const [id, version] of Object.entries(topics)) {
        if (typeof version !== 'number' || !Number.isSafeInteger(version))
          throw new Error('Local ranking reported an invalid criteria version');
        worker.topics.set(id, version);
      }
      if (!worker.topics.size)
        throw new Error('Local ranking did not report any trained topics');
      return worker;
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  async rank(
    topicId: string,
    criteriaVersion: number,
    headlines: readonly string[],
  ): Promise<number[] | null> {
    const worker = await this.start();
    if (worker.topics.get(topicId) !== criteriaVersion) return null;
    worker.child.stdin.write(JSON.stringify({ topicId, headlines }) + '\n');
    try {
      const result = await this.read(worker);
      const scores = result?.scores;
      if (
        !Array.isArray(scores) ||
        scores.length !== headlines.length ||
        scores.some(
          (score) => !Number.isInteger(score) || score < 0 || score > 10,
        )
      )
        throw new Error('Local ranking returned invalid scores');
      return scores;
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  stop() {
    const worker = this.worker;
    this.worker = undefined;
    worker?.child.kill();
  }

  private async read(worker: RankingProcess): Promise<Record<string, unknown>> {
    let timer: NodeJS.Timeout | undefined;
    let onError: ((error: Error) => void) | undefined;
    try {
      const response = await Promise.race([
        worker.lines.next(),
        new Promise<never>((_, reject) => {
          onError = reject;
          worker.child.once('error', onError);
          timer = setTimeout(
            () => reject(new Error('Local ranking process timed out')),
            120_000,
          );
        }),
      ]);
      if (response.done) throw new Error('Local ranking process exited');
      return JSON.parse(response.value) as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
      if (onError) worker.child.off('error', onError);
    }
  }
}
