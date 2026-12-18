const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  collectNewEvents,
  parseNotificationHistory,
} = require('../src/notification-history.ts');

test('notification history skips events already observed and duplicates within a poll', () => {
  const initial = [{ id: 'existing', notificationTitle: 'Old event' }];
  const history = parseNotificationHistory(
    JSON.stringify({
      subject: 'alice',
      userId: 'user-id',
      session: 1,
      seen: initial.map(({ id }) => id),
    }),
  );
  const known = new Set(history.seen);
  const second = [
    ...initial,
    { id: 'new', notificationTitle: 'New event' },
    { id: 'new', notificationTitle: 'Another topic' },
    { id: 'disabled', notificationTitle: null },
  ];
  const unseen = collectNewEvents(known, second);
  assert.deepEqual(
    unseen.map(({ id }) => id),
    ['new', 'disabled'],
  );
  for (const { id } of unseen) known.add(id);
  assert.deepEqual(collectNewEvents(known, second), []);
  assert.deepEqual(
    collectNewEvents(known, [
      { id: 'existing', notificationTitle: 'Updated version' },
    ]),
    [],
  );
});
