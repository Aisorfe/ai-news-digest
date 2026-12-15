import { useCallback, useEffect, useRef, useState } from 'react';
import { markFeedEventsRead, type ApiFetch } from './api';

const batchSize = 50;
const batchDelay = 1_000;
const retryDelay = 5_000;

type ReadQueueStorage = {
  load: () => Set<string>;
  update: (apply: (ids: Set<string>) => void) => void;
};

type SubscribeResume = (resume: () => void) => () => void;

export function parseReadQueue(content: string): Set<string> {
  const saved: unknown = JSON.parse(content);
  if (Array.isArray(saved)) {
    return new Set<string>(
      saved.filter(
        (id) =>
          typeof id === 'string' &&
          /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),
      ),
    );
  }
  return new Set();
}

export function useFeedReadQueue(
  apiFetch: ApiFetch,
  storage: ReadQueueStorage,
  subscribeResume: SubscribeResume,
) {
  const [queue] = useState(storage.load);
  const [optimisticReads, setOptimisticReads] = useState(() => new Set(queue));
  const schedule = useRef<() => void>(() => undefined);

  const markRead = useCallback(
    (id: string) => {
      if (queue.has(id)) return;
      queue.add(id);
      storage.update((ids) => ids.add(id));
      setOptimisticReads((previous) => new Set(previous).add(id));
      schedule.current();
    },
    [queue, storage],
  );

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let retryAt = 0;

    function plan(immediate = false) {
      if (inFlight || !queue.size || controller.signal.aborted) return;
      const delay = Math.max(
        retryAt - Date.now(),
        immediate || queue.size >= batchSize ? 0 : batchDelay,
      );
      if (timer !== undefined && delay > 0) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void flush();
      }, delay);
    }

    async function flush() {
      if (!queue.size || inFlight || controller.signal.aborted) return;
      const ids = [...queue].slice(0, batchSize);
      inFlight = true;
      try {
        await markFeedEventsRead(apiFetch, ids, controller.signal);
        if (controller.signal.aborted) return;
        retryAt = 0;
        for (const id of ids) queue.delete(id);
        storage.update((stored) => {
          for (const id of ids) stored.delete(id);
        });
      } catch {
        retryAt = Date.now() + retryDelay;
      } finally {
        inFlight = false;
        plan();
      }
    }

    schedule.current = plan;
    plan();
    const unsubscribe = subscribeResume(() => plan(true));
    return () => {
      controller.abort();
      clearTimeout(timer);
      unsubscribe();
    };
  }, [apiFetch, queue, storage, subscribeResume]);

  return { optimisticReads, markRead };
}
