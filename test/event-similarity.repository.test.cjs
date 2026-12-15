const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EventSimilarityRepository,
} = require('../dist/rss-worker/article-processing/event-similarity.repository');

test('event similarity repository normalizes top matches', async () => {
  let calls = 0;
  const repository = new EventSimilarityRepository({
    db: {
      async execute() {
        calls++;
        return {
          rows: [
            {
              id: 'event-1',
              title: 'Existing event',
              summaryShort: 'Short summary',
              summaryStandard: 'Standard summary',
              version: 2,
              occurredAt: '2026-12-01 12:00:00+00',
              similarity: '0.875',
            },
          ],
        };
      },
    },
  });
  const matches = await repository.findNearest(Array(1024).fill(0.5), 5);
  assert.equal(calls, 1);
  assert.equal(matches[0].similarity, 0.875);
  assert.ok(matches[0].occurredAt instanceof Date);
  assert.equal(matches[0].occurredAt.toISOString(), '2026-12-01T12:00:00.000Z');
});

test('event similarity repository rejects incompatible vectors before SQL', async () => {
  let calls = 0;
  const repository = new EventSimilarityRepository({
    db: {
      async execute() {
        calls++;
        return { rows: [] };
      },
    },
  });
  await assert.rejects(repository.findNearest(Array(4096).fill(0)), /1024/);
  await assert.rejects(
    repository.findNearest([...Array(1023).fill(0), Number.NaN]),
    /1024/,
  );
  await assert.rejects(repository.findNearest(Array(1024).fill(0), 0), /limit/);
  assert.equal(calls, 0);
});
