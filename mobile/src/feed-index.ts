import type { FeedSidebar } from '../../client/src/api';

export type FeedIndex = { ids: Set<string>; unread: Set<string> };

export function countUnreadEvents(
  events: FeedSidebar['events'] | undefined,
  unread: ReadonlySet<string> | undefined,
) {
  const byTopic = new Map<string, number>();
  const counted = new Set<string>();
  for (const { id, topics } of events ?? []) {
    if (!unread?.has(id) || counted.has(id)) continue;
    counted.add(id);
    for (const topic of new Set(topics)) {
      byTopic.set(topic, (byTopic.get(topic) ?? 0) + 1);
    }
  }
  return { byTopic, total: counted.size };
}

export function updateFeedIndex(
  previous: FeedIndex | undefined,
  events: FeedSidebar['events'],
): FeedIndex {
  const ids = new Set(previous?.ids);
  const unread = new Set<string>();
  for (const { id } of events) {
    if (previous && (!ids.has(id) || previous.unread.has(id))) unread.add(id);
    ids.add(id);
  }
  return { ids, unread };
}

export function deserializeFeedIndex(content: string): FeedIndex | undefined {
  const data = JSON.parse(content);
  if (!Array.isArray(data?.ids) || !Array.isArray(data?.unread))
    return undefined;
  const ids = new Set<string>(
    data.ids.filter((id: unknown) => typeof id === 'string'),
  );
  const unread = new Set<string>(
    data.unread.filter((id: unknown) => typeof id === 'string' && ids.has(id)),
  );
  return { ids, unread };
}
