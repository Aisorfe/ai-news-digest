import { sql } from 'drizzle-orm';
import type { DatabaseService } from './database/database.service';
import { llmUsage, llmUsageStages } from './database/schema';

type Stage = typeof llmUsage.$inferSelect.stage;
type UsageRow = {
  stage: Stage | null;
  calls: string;
  callsWithoutUsage: string;
  promptTokens: string | null;
  completionTokens: string | null;
  totalTokens: string | null;
};

function counters(row?: UsageRow) {
  return {
    calls: Number(row?.calls ?? 0),
    callsWithoutUsage: Number(row?.callsWithoutUsage ?? 0),
    promptTokens: row?.promptTokens == null ? null : Number(row.promptTokens),
    completionTokens:
      row?.completionTokens == null ? null : Number(row.completionTokens),
    totalTokens: row?.totalTokens == null ? null : Number(row.totalTokens),
  };
}

export async function readWorkerLlmUsage(
  database: DatabaseService['db'],
  from: number,
  to: number,
) {
  const start = new Date(from).toISOString();
  const end = new Date(to).toISOString();
  const { rows } = await database.execute<UsageRow>(sql`
    SELECT stage,
           count(*) AS calls,
           count(*) FILTER (WHERE total_tokens IS NULL) AS "callsWithoutUsage",
           sum(prompt_tokens) AS "promptTokens",
           sum(completion_tokens) AS "completionTokens",
           sum(total_tokens) AS "totalTokens"
    FROM ${llmUsage}
    WHERE requested_at >= ${start}::timestamptz
      AND requested_at < ${end}::timestamptz
    GROUP BY GROUPING SETS ((stage), ())
  `);

  return {
    from: start,
    to: end,
    total: counters(rows.find(({ stage }) => stage === null)),
    byStage: Object.fromEntries(
      llmUsageStages.map((stage) => [
        stage,
        counters(rows.find((row) => row.stage === stage)),
      ]),
    ),
  };
}
