import * as BackgroundTask from 'expo-background-task';
import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { useEffect, useRef } from 'react';
import { Alert, AppState, Linking, Platform } from 'react-native';
import Auth0 from 'react-native-auth0';
import {
  createApiFetch,
  getFeedSidebar,
  type ApiFetch,
  type FeedSidebar,
} from '../../client/src/api';
import {
  collectNewEvents,
  parseNotificationHistory,
  type NotificationHistory,
} from './notification-history';

const taskName = 'ai-news-digest-background-refresh';
const historyFile = new File(Paths.document, 'notification-history.json');
let registration = Promise.resolve();
let configurationVersion = 0;
let processing = Promise.resolve();

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

function loadHistory() {
  try {
    if (historyFile.exists)
      return parseNotificationHistory(historyFile.textSync());
  } catch {
    // Missing or damaged history is initialized by the next foreground poll.
  }
  return undefined;
}

function saveHistory(history: NotificationHistory) {
  historyFile.write(JSON.stringify(history));
}

function clearHistory() {
  if (historyFile.exists) historyFile.delete();
}

function hasPermission(
  permission: Notifications.NotificationPermissionsStatus,
) {
  return (
    permission.granted ||
    permission.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
  );
}

function processSnapshot(
  snapshot: FeedSidebar,
  subject?: string,
  signal?: AbortSignal,
) {
  const request = processing.then(async () => {
    const history = loadHistory();
    if (
      !history ||
      history.userId !== snapshot.userId ||
      (subject !== undefined && history.subject !== subject) ||
      signal?.aborted
    )
      return;
    if (!hasPermission(await Notifications.getPermissionsAsync())) return;
    const currentSession = () => {
      const current = loadHistory();
      return (
        current?.session === history.session &&
        current.userId === history.userId &&
        current.subject === history.subject
      );
    };
    if (!currentSession() || signal?.aborted) return;
    const seen = new Set(history.seen);
    const newEvents = collectNewEvents(seen, snapshot.events);
    for (const event of newEvents) {
      if (!event.notificationTitle) seen.add(event.id);
    }
    if (seen.size !== history.seen.length)
      saveHistory({ ...history, seen: [...seen] });
    for (const event of newEvents) {
      if (!currentSession() || signal?.aborted) break;
      if (!event.notificationTitle || seen.has(event.id)) continue;
      // Persist before handing the notification to iOS to prevent duplicates on retry.
      seen.add(event.id);
      saveHistory({ ...history, seen: [...seen] });
      try {
        await Notifications.scheduleNotificationAsync({
          identifier: `feed-event-${event.id}`,
          content: {
            title: 'AI News Digest',
            body: event.notificationTitle,
            sound: 'default',
            data: { eventId: event.id },
          },
          trigger: null,
        });
      } catch (error) {
        seen.delete(event.id);
        if (currentSession()) saveHistory({ ...history, seen: [...seen] });
        throw error;
      }
    }
  });
  processing = request.catch(() => undefined);
  return request;
}

TaskManager.defineTask(taskName, async ({ error }) => {
  if (error) return BackgroundTask.BackgroundTaskResult.Failed;
  if (!loadHistory()) return BackgroundTask.BackgroundTaskResult.Success;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  const expiration = BackgroundTask.addExpirationListener(() =>
    controller.abort(),
  );
  try {
    if (!hasPermission(await Notifications.getPermissionsAsync()))
      return BackgroundTask.BackgroundTaskResult.Success;
    const { domain, clientId, apiBaseUrl } = Constants.expoConfig?.extra ?? {};
    if (
      typeof domain !== 'string' ||
      typeof clientId !== 'string' ||
      typeof apiBaseUrl !== 'string'
    )
      return BackgroundTask.BackgroundTaskResult.Failed;
    const auth = new Auth0({ domain, clientId });
    const apiFetch = createApiFetch(async () => {
      const credentials = await auth.credentialsManager.getCredentials();
      return credentials.accessToken;
    }, apiBaseUrl);
    const snapshot = await getFeedSidebar(apiFetch, controller.signal);
    await processSnapshot(snapshot, undefined, controller.signal);
    return controller.signal.aborted
      ? BackgroundTask.BackgroundTaskResult.Failed
      : BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  } finally {
    clearTimeout(timeout);
    expiration.remove();
  }
});

async function unregisterTask() {
  if (await TaskManager.isTaskRegisteredAsync(taskName))
    await BackgroundTask.unregisterTaskAsync(taskName);
}

function enqueueRegistration<T>(operation: () => Promise<T>) {
  const result = registration.then(operation);
  registration = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function stopBackgroundNotifications(dismiss = false) {
  configurationVersion++;
  clearHistory();
  await enqueueRegistration(async () => {
    await unregisterTask().catch(() => undefined);
    if (dismiss) {
      await processing;
      await Promise.allSettled([
        Notifications.cancelAllScheduledNotificationsAsync(),
        Notifications.dismissAllNotificationsAsync(),
      ]);
    }
  });
}

function startBackgroundNotifications(
  subject: string,
  apiFetch: ApiFetch,
  signal: AbortSignal,
) {
  const version = ++configurationVersion;
  const active = () => version === configurationVersion && !signal.aborted;
  return enqueueRegistration(async () => {
    if (!active()) return;
    let permission = await Notifications.getPermissionsAsync();
    if (
      active() &&
      !hasPermission(permission) &&
      permission.canAskAgain &&
      AppState.currentState === 'active'
    ) {
      permission = await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowSound: true, allowBadge: false },
      });
    }
    if (!active()) return;
    if (!hasPermission(permission)) {
      clearHistory();
      await unregisterTask().catch(() => undefined);
      return 'permission' as const;
    }
    const snapshot = await getFeedSidebar(apiFetch, signal);
    if (!active() || !snapshot.userId) return;
    const history = loadHistory();
    if (history?.subject === subject && history.userId === snapshot.userId) {
      await processSnapshot(snapshot, subject, signal);
    } else {
      saveHistory({
        subject,
        userId: snapshot.userId,
        session: Date.now(),
        seen: snapshot.events.map(({ id }) => id),
      });
    }
    if (!active()) return;
    if (
      (await BackgroundTask.getStatusAsync()) !==
      BackgroundTask.BackgroundTaskStatus.Available
    )
      return 'restricted' as const;
    if (active() && !(await TaskManager.isTaskRegisteredAsync(taskName))) {
      if (active())
        await BackgroundTask.registerTaskAsync(taskName, {
          minimumInterval: 15,
        });
    }
    if (active()) return 'ready' as const;
  });
}

export function useBackgroundNotifications(
  apiFetch: ApiFetch,
  subject: string,
  enabled: boolean | undefined,
  sidebar: FeedSidebar | undefined,
  refresh: () => void,
) {
  const notice = useRef<'permission' | 'restricted' | undefined>(undefined);

  useEffect(() => {
    const received = Notifications.addNotificationReceivedListener(
      (notification) => {
        if (typeof notification.request.content.data?.eventId === 'string')
          refresh();
      },
    );
    const respond = (response: Notifications.NotificationResponse) => {
      if (
        typeof response.notification.request.content.data?.eventId === 'string'
      )
        refresh();
      Notifications.clearLastNotificationResponse();
    };
    const responded =
      Notifications.addNotificationResponseReceivedListener(respond);
    const last = Notifications.getLastNotificationResponse();
    if (last) respond(last);
    return () => {
      received.remove();
      responded.remove();
    };
  }, [refresh]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || enabled === undefined) return;
    if (!enabled) {
      notice.current = undefined;
      void stopBackgroundNotifications().catch(() => undefined);
      return;
    }
    const controller = new AbortController();
    let syncing = false;
    let configured = false;
    async function sync() {
      if (
        syncing ||
        controller.signal.aborted ||
        AppState.currentState !== 'active'
      )
        return;
      syncing = true;
      try {
        const result = await startBackgroundNotifications(
          subject,
          apiFetch,
          controller.signal,
        );
        if (controller.signal.aborted || !result) return;
        configured = true;
        if (result === 'ready') {
          notice.current = undefined;
          return;
        }
        if (notice.current === result) return;
        notice.current = result;
        Alert.alert(
          result === 'permission'
            ? 'Уведомления отключены'
            : 'Фоновое обновление недоступно',
          result === 'permission'
            ? 'Разрешите уведомления AI News Digest в настройках iPhone.'
            : 'Проверьте разрешение на обновление контента в фоне.',
          [
            { text: 'Позже', style: 'cancel' },
            { text: 'Настройки', onPress: () => void Linking.openSettings() },
          ],
        );
      } catch {
        configured = false;
      } finally {
        syncing = false;
      }
    }
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void sync();
    });
    const retry = setInterval(() => {
      if (!configured) void sync();
    }, 30_000);
    void sync();
    return () => {
      controller.abort();
      appState.remove();
      clearInterval(retry);
    };
  }, [apiFetch, subject, enabled]);

  useEffect(() => {
    if (enabled && sidebar && AppState.currentState === 'active')
      void processSnapshot(sidebar, subject).catch(() => undefined);
  }, [enabled, sidebar, subject]);
}
