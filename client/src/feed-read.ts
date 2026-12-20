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
  scope: string,
  markRead: (id: string) => void,
) {
  useEffect(() => {
    const element = card.current;
    if (!element || !unread) return;

    let previousOffset = window.scrollY;
    let wasBelowTop = element.getBoundingClientRect().bottom > 0;

    const onScroll = () => {
      if (document.visibilityState !== 'visible') return;
      const offset = window.scrollY;
      const belowTop = element.getBoundingClientRect().bottom > 0;
      if (offset > previousOffset && wasBelowTop && !belowTop) {
        markRead(id);
        window.removeEventListener('scroll', onScroll);
      }
      previousOffset = offset;
      wasBelowTop = belowTop;
    };

    const resetPosition = () => {
      previousOffset = window.scrollY;
      wasBelowTop = element.getBoundingClientRect().bottom > 0;
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('visibilitychange', resetPosition);
    return () => {
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', resetPosition);
    };
  }, [card, id, markRead, scope, unread]);
}
