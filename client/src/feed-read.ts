import { useEffect, useMemo, type RefObject } from 'react';
import type { ApiFetch } from './api';
import { parseReadQueue, useFeedReadQueue } from './feed-read-queue';

function loadQueue(key: string) {
  try {
    return parseReadQueue(localStorage.getItem(key) ?? 'null');
  } catch {
    // The current session can still send read marks.
  }
  return new Set<string>();
}

function updateStoredQueue(key: string, update: (ids: Set<string>) => void) {
  if (!key) return;
  try {
    const ids = loadQueue(key);
    update(ids);
    if (ids.size) localStorage.setItem(key, JSON.stringify([...ids]));
    else localStorage.removeItem(key);
  } catch {
    // The current session can still send read marks.
  }
}

function subscribeResume(resume: () => void) {
  function resumeIfVisible() {
    if (document.visibilityState === 'visible') resume();
  }

  window.addEventListener('online', resumeIfVisible);
  document.addEventListener('visibilitychange', resumeIfVisible);
  return () => {
    window.removeEventListener('online', resumeIfVisible);
    document.removeEventListener('visibilitychange', resumeIfVisible);
  };
}

export function useWebFeedReadQueue(apiFetch: ApiFetch, storageKey: string) {
  const storage = useMemo(
    () => ({
      load: () => (storageKey ? loadQueue(storageKey) : new Set<string>()),
      update: (apply: (ids: Set<string>) => void) =>
        updateStoredQueue(storageKey, apply),
    }),
    [storageKey],
  );
  return useFeedReadQueue(apiFetch, storage, subscribeResume);
}

export function useMarkCardRead(
  card: RefObject<HTMLElement | null>,
  id: string,
  unread: boolean,
  markRead: (id: string) => void,
) {
  useEffect(() => {
    const element = card.current;
    if (!element || !unread) return;

    let timer: number | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (
            entry.intersectionRatio < 0.5 ||
            document.visibilityState !== 'visible'
          ) {
            cancel();
          } else if (timer === undefined) {
            timer = window.setTimeout(() => {
              const fellBelowThreshold = observer
                .takeRecords()
                .some((record) => record.intersectionRatio < 0.5);
              timer = undefined;
              if (!fellBelowThreshold && document.visibilityState === 'visible')
                markRead(id);
              else restart();
            }, 1_000);
          }
        }
      },
      { threshold: 0.5 },
    );

    function cancel() {
      window.clearTimeout(timer);
      timer = undefined;
    }

    const restart = () => {
      cancel();
      observer.disconnect();
      if (document.visibilityState === 'visible') observer.observe(element);
    };

    restart();
    document.addEventListener('visibilitychange', restart);
    return () => {
      cancel();
      observer.disconnect();
      document.removeEventListener('visibilitychange', restart);
    };
  }, [card, id, markRead, unread]);
}
