import type { FeedSidebar } from '../../client/src/api';

export function countUnreadEvents(
  events: FeedSidebar['events'] | undefined,
  readIds: ReadonlySet<string>,
) {
  const byTopic = new Map<string, number>();
  const counted = new Set<string>();
  for (const { id, readAt, topics } of events ?? []) {
    if (readAt != null || readIds.has(id) || counted.has(id)) continue;
    counted.add(id);
    for (const topic of new Set(topics)) {
      byTopic.set(topic, (byTopic.get(topic) ?? 0) + 1);
    }
  }
  return { byTopic, total: counted.size };
}
