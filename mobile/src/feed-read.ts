import { File, Paths } from 'expo-file-system';
import { useEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';
import type { ApiFetch } from '../../client/src/api';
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

export const readViewabilityConfig = { itemVisiblePercentThreshold: 50 };

export function useMarkVisibleEventsRead(
  visibleUnread: readonly string[],
  markRead: (id: string) => void,
) {
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, [markRead]);

  useEffect(() => {
    const pending = timers.current;
    const visible = new Set(visibleUnread);
    for (const [id, timer] of pending) {
      if (visible.has(id)) continue;
      clearTimeout(timer);
      pending.delete(id);
    }
    for (const id of visible) {
      if (pending.has(id)) continue;
      pending.set(
        id,
        setTimeout(() => {
          pending.delete(id);
          if (AppState.currentState === 'active') markRead(id);
        }, 1_000),
      );
    }
  }, [markRead, visibleUnread]);
}
