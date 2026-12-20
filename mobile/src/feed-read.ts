import { File, Paths } from 'expo-file-system';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AppState, type ViewToken } from 'react-native';
import type { ApiFetch, FeedEvent } from '../../client/src/api';
import {
  parseReadQueue,
  useFeedReadQueue,
} from '../../client/src/feed-read-queue';

function subscribeResume(resume: () => void) {
  const subscription = AppState.addEventListener('change', (state) => {
    if (state === 'active') resume();
  });
  return () => subscription.remove();
}

export function useMobileFeedReadQueue(apiFetch: ApiFetch, subject: string) {
  const storage = useMemo(() => {
    const scope = encodeURIComponent(subject)
      .replaceAll('_', '%5F')
      .replaceAll('%', '_');
    const file = new File(Paths.document, `feed-read-queue-${scope}.json`);

    function load() {
      try {
        if (file.exists) return parseReadQueue(file.textSync());
      } catch {
        // The current session can still send read marks.
      }
      return new Set<string>();
    }

    return {
      load,
      update(apply: (ids: Set<string>) => void) {
        try {
          const ids = load();
          apply(ids);
          if (ids.size) file.write(JSON.stringify([...ids]));
          else if (file.exists) file.delete();
        } catch {
          // The current session can still send read marks.
        }
      },
    };
  }, [subject]);
  return useFeedReadQueue(apiFetch, storage, subscribeResume);
}

export function useMarkScrolledEventsRead(
  events: readonly FeedEvent[] | undefined,
  readIds: ReadonlySet<string>,
  enabled: boolean,
  scope: string,
  scrollOffset: RefObject<number>,
  markRead: (id: string) => void,
) {
  const [visible, setVisible] = useState<ViewToken<FeedEvent>[]>([]);
  const previous = useRef<
    { id: string; index: number; offset: number } | undefined
  >(undefined);

  useEffect(() => {
    previous.current = undefined;
  }, [scope, enabled]);

  useEffect(() => {
    if (!enabled || AppState.currentState !== 'active' || !events) return;

    const firstVisible = Math.min(
      ...visible.flatMap(({ item, index }) =>
        index !== null && events[index]?.id === item.id ? [index] : [],
      ),
    );
    if (!Number.isFinite(firstVisible)) return;

    const offset = scrollOffset.current;
    const last = previous.current;
    if (last?.index === firstVisible && last.id === events[firstVisible].id)
      return;
    previous.current = {
      id: events[firstVisible].id,
      index: firstVisible,
      offset,
    };
    if (
      !last ||
      events[last.index]?.id !== last.id ||
      offset <= last.offset ||
      firstVisible <= last.index
    )
      return;

    for (const { id } of events.slice(last.index, firstVisible)) {
      if (!readIds.has(id)) markRead(id);
    }
  }, [enabled, events, markRead, readIds, scope, scrollOffset, visible]);

  return useMemo(
    () => [
      {
        viewabilityConfig: { itemVisiblePercentThreshold: 0 },
        onViewableItemsChanged: ({
          viewableItems,
        }: {
          viewableItems: ViewToken<FeedEvent>[];
        }) => setVisible(viewableItems),
      },
    ],
    [],
  );
}
