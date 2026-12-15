import type { FeedSidebar } from '../../client/src/api';

export function countUnreadEvents(
  events: FeedSidebar['events'] | undefined,
  readIds: ReadonlySet<string>,
) {
  const byTopic = new Map<string, number>();
  const hotTopics = new Set<string>();
  const counted = new Set<string>();
  let hasHotUnread = false;
  for (const { id, readAt, topics, isHot } of events ?? []) {
    if (readAt != null || readIds.has(id) || counted.has(id)) continue;
    counted.add(id);
    if (isHot) hasHotUnread = true;
    for (const topic of new Set(topics)) {
      byTopic.set(topic, (byTopic.get(topic) ?? 0) + 1);
      if (isHot) hotTopics.add(topic);
    }
  }
  return { byTopic, total: counted.size, hotTopics, hasHotUnread };
}
