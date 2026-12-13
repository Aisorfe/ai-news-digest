import { useEffect, useRef, useState } from 'react';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  appendFeedPage,
  createTopic,
  deleteTopic,
  getFeedPage,
  getFeedSidebar,
  getTopics,
  type ApiFetch,
  type FeedEvent,
  type FeedPage,
  type FeedSidebar,
  type Sort,
  type Topic,
} from '../../client/src/api';
import { sortLabels } from '../../client/src/feed-presentation';
import { EventCard } from './feed-card';
import { BrandIcon, fonts, fontSizes, Icon, IconButton } from './feed-ui';
import { WorkerStatus } from './worker-status';

const topicOrders = [
  ['created', 'calendar', 'По дате создания'],
  ['events', 'sort', 'По количеству событий'],
  ['unread', 'bell', 'С новыми событиями сначала'],
] as const;
type TopicSort = (typeof topicOrders)[number][0];
const sortOptions = Object.keys(sortLabels) as Sort[];

export function MobileFeed({
  apiFetch,
  onSignOut,
  name,
}: {
  apiFetch: ApiFetch;
  onSignOut: () => void;
  name: string;
}) {
  const listRef = useRef<FlatList<FeedEvent>>(null);
  const [sort, setSort] = useState<Sort>('updated');
  const [hotOnly, setHotOnly] = useState(false);
  const [topicSort, setTopicSort] = useState<TopicSort>('created');
  const [sidebar, setSidebar] = useState<FeedSidebar>();
  const [profileOpen, setProfileOpen] = useState(false);
  const [workerOpen, setWorkerOpen] = useState(false);
  const [savingTopic, setSavingTopic] = useState(false);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const [topicId, setTopicId] = useState<string>();
  const [page, setPage] = useState<FeedPage>();
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [pageAttempt, setPageAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setTopicsFailed(false);
    void getFeedSidebar(apiFetch, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setSidebar(result);
      },
      () => undefined,
    );
    void getTopics(apiFetch, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setTopics(result);
        setTopicId((id) =>
          result.some((topic) => topic.id === id) ? id : undefined,
        );
      },
      () => {
        if (!controller.signal.aborted) setTopicsFailed(true);
      },
    );
    return () => controller.abort();
  }, [apiFetch, revision]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void getFeedPage(
      apiFetch,
      { topicId, cursor, sort, hotOnly },
      controller.signal,
    )
      .then(
        (result) => {
          if (controller.signal.aborted) return;
          setPage((previous) =>
            cursor && previous ? appendFeedPage(previous, result) : result,
          );
        },
        (cause: unknown) => {
          if (!controller.signal.aborted) {
            setError(
              cause instanceof Error ? cause.message : 'Повторите попытку.',
            );
          }
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [apiFetch, cursor, hotOnly, pageAttempt, revision, sort, topicId]);

  function selectTopic(id?: string) {
    setTopicsOpen(false);
    if (id === topicId) return;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
    markRead(page?.events.map((event) => event.id) ?? []);
    resetPage();
    setTopicId(id);
  }

  function refresh() {
    setCursor(undefined);
    setRevision((value) => value + 1);
  }

  function resetPage() {
    setLoading(true);
    setPage(undefined);
    setCursor(undefined);
  }

  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const selectedTopic = topics.find(({ id }) => id === topicId);
  const title = selectedTopic?.text ?? 'Все события';
  const [unseenIds, markRead] = useUnseenIds(sidebar);
  const unreadTopics = new Set(
    sidebar?.events
      .filter(({ id }) => unseenIds.has(id))
      .flatMap(({ topics }) => topics),
  );
  const sortedTopics = [...topics].sort((a, b) => {
    const rank = (topic: Topic) => {
      if (topicSort === 'events') return sidebar?.counts[topic.text] ?? 0;
      if (topicSort === 'unread') return Number(unreadTopics.has(topic.text));
      return 0;
    };
    return (
      rank(b) - rank(a) || Date.parse(a.createdAt) - Date.parse(b.createdAt)
    );
  });

  function changeSort() {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [...sortOptions.map((option) => sortLabels[option]), 'Отмена'],
        cancelButtonIndex: sortOptions.length,
        userInterfaceStyle: 'dark',
      },
      (index) => {
        const next = sortOptions[index];
        if (!next || next === sort) return;
        resetPage();
        setSort(next);
      },
    );
  }

  function addTopic() {
    if (savingTopic) return;
    Alert.prompt('Новая тема', 'Что отслеживать?', [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Добавить тему',
        onPress: (value?: string) => {
          if (!value?.trim()) {
            Alert.alert('Опишите тему.');
            return;
          }
          setSavingTopic(true);
          void createTopic(apiFetch, value)
            .then((topic) => {
              setTopics((current) =>
                current.some(({ id }) => id === topic.id)
                  ? current
                  : [...current, topic],
              );
              selectTopic(topic.id);
              refresh();
            })
            .catch(showError)
            .finally(() => setSavingTopic(false));
        },
      },
    ]);
  }

  function removeTopic(topic: Topic) {
    Alert.alert(
      'Удалить тему?',
      `Тема «${topic.text}» исчезнет из вашего списка и ленты.`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Удалить',
          style: 'destructive',
          onPress: () => {
            void deleteTopic(apiFetch, topic.id)
              .then(() => {
                setTopics((current) =>
                  current.filter(({ id }) => id !== topic.id),
                );
                selectTopic();
                refresh();
              })
              .catch(showError);
          },
        },
      ],
    );
  }

  function topicRow(id: string | undefined, text: string, count: number) {
    const active = id === topicId;
    return (
      <Pressable
        key={id ?? 'all'}
        style={[styles.topicRow, active && styles.active]}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={() => selectTopic(id)}
      >
        {id && unreadTopics.has(text) && <View style={styles.dot} />}
        <Text
          style={[styles.topicName, active && styles.green]}
          numberOfLines={1}
        >
          {text}
        </Text>
        <Text style={[styles.text, active && styles.green]}>{count}</Text>
      </Pressable>
    );
  }

  const feedHeader = (
    <View style={styles.feedHeader}>
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        <IconButton
          icon="diagnostics"
          label="Диагностика воркера"
          onPress={() => setWorkerOpen(true)}
        />
        <Pressable
          style={styles.avatarButton}
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityState={{ expanded: profileOpen }}
          onPress={() => setProfileOpen(!profileOpen)}
        >
          <Text style={styles.avatar}>{name.slice(0, 1).toUpperCase()}</Text>
        </Pressable>
        {profileOpen && (
          <Pressable
            style={styles.logout}
            accessibilityRole="button"
            onPress={() => {
              setProfileOpen(false);
              onSignOut();
            }}
          >
            <Text style={styles.text}>Выйти</Text>
          </Pressable>
        )}
      </View>
      <View style={styles.controls}>
        <Pressable
          style={styles.selector}
          accessibilityRole="button"
          accessibilityLabel={`Сортировка событий, ${sortLabels[sort]}`}
          onPress={changeSort}
        >
          <Text style={styles.selectorText} numberOfLines={1}>
            {sortLabels[sort]}
          </Text>
          <Icon name="chevron" size={16} />
        </Pressable>
        <View style={styles.actions}>
          <IconButton
            icon="flame"
            label="Только горячие"
            active={hotOnly}
            onPress={() => {
              resetPage();
              setHotOnly((value) => !value);
            }}
          />
          <IconButton
            icon="refresh"
            label="Обновить ленту"
            onPress={refresh}
            disabled={loading}
          />
          {selectedTopic && (
            <IconButton
              icon="delete"
              label="Удалить тему"
              onPress={() => removeTopic(selectedTopic)}
            />
          )}
        </View>
      </View>
    </View>
  );

  return (
    <>
      <View style={styles.sidebar}>
        <View style={styles.brandRow}>
          <BrandIcon />
          <Text style={styles.brand}>AI News Digest</Text>
          <Pressable
            style={[styles.selector, styles.topicSelector]}
            accessibilityRole="button"
            accessibilityLabel={`Выбрать тему, ${title}`}
            accessibilityState={{ expanded: topicsOpen }}
            onPress={() => setTopicsOpen(!topicsOpen)}
          >
            <Text style={styles.selectorText} numberOfLines={1}>
              {title}
            </Text>
            <Icon name="chevron" size={16} flipped={topicsOpen} />
          </Pressable>
        </View>
        {topicsOpen && (
          <>
            <View style={styles.sidebarHeading}>
              <Text style={styles.sidebarLabel}>Темы ({topics.length})</Text>
              <IconButton
                icon="add"
                label="Новая тема"
                color="#22c55e"
                onPress={addTopic}
                disabled={savingTopic}
              />
              <View style={styles.spacer} />
              {topicOrders.map(([key, icon, label]) => (
                <IconButton
                  key={key}
                  icon={icon}
                  label={label}
                  active={key === topicSort}
                  onPress={() => setTopicSort(key)}
                />
              ))}
            </View>
            <ScrollView
              style={{ maxHeight: height * 0.4 }}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
            >
              {topicRow(undefined, 'Все события', sidebar?.total ?? 0)}
              {sortedTopics.map(({ id, text }) =>
                topicRow(id, text, sidebar?.counts[text] ?? 0),
              )}
            </ScrollView>
            {topicsFailed && (
              <Text style={styles.error} onPress={refresh}>
                Не удалось загрузить темы. Повторить
              </Text>
            )}
          </>
        )}
      </View>
      <FlatList
        ref={listRef}
        style={styles.list}
        contentContainerStyle={{ paddingBottom: bottom + 12 }}
        contentInsetAdjustmentBehavior="never"
        scrollIndicatorInsets={{ bottom }}
        data={page?.events ?? []}
        keyExtractor={({ id }) => id}
        renderItem={({ item }) => (
          <View style={styles.event}>
            <EventCard event={item} unread={unseenIds.has(item.id)} />
          </View>
        )}
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        ListHeaderComponent={feedHeader}
        onRefresh={refresh}
        refreshing={loading && !cursor && !!page}
        ListEmptyComponent={
          !error ? (
            <View style={styles.empty}>
              <Text style={styles.text}>
                {loading
                  ? 'Загрузка событий…'
                  : hotOnly
                    ? 'Горячих событий пока нет'
                    : topicId
                      ? 'По этой теме пока нет событий'
                      : 'В ленте пока нет событий'}
              </Text>
            </View>
          ) : null
        }
        ListFooterComponent={
          error ? (
            <View style={styles.event}>
              <Text style={styles.error}>{error}</Text>
              <Pressable
                style={styles.action}
                accessibilityRole="button"
                onPress={() => setPageAttempt((value) => value + 1)}
              >
                <Text style={styles.text}>Повторить</Text>
              </Pressable>
            </View>
          ) : loading && cursor ? (
            <ActivityIndicator />
          ) : page?.nextCursor && !loading ? (
            <Pressable
              style={[styles.event, styles.action]}
              accessibilityRole="button"
              onPress={() => setCursor(page.nextCursor ?? undefined)}
            >
              <Text style={styles.text}>Загрузить ещё</Text>
            </Pressable>
          ) : null
        }
      />
      {workerOpen && (
        <WorkerStatus
          apiFetch={apiFetch}
          onClose={() => setWorkerOpen(false)}
        />
      )}
    </>
  );
}

function useUnseenIds(sidebar?: FeedSidebar) {
  const [index, setIndex] = useState<{
    ids: Set<string>;
    unread: Set<string>;
  }>();
  useEffect(() => {
    if (!sidebar) return;
    setIndex((previous) => {
      const ids = new Set(previous?.ids);
      const unread = new Set(previous?.unread);
      for (const { id } of sidebar.events) {
        if (previous && !ids.has(id)) unread.add(id);
        ids.add(id);
      }
      return { ids, unread };
    });
  }, [sidebar]);
  function markRead(ids: string[]) {
    setIndex((previous) => {
      if (!previous) return previous;
      const unread = new Set(previous.unread);
      for (const id of ids) unread.delete(id);
      return { ids: previous.ids, unread };
    });
  }
  return [index?.unread ?? new Set<string>(), markRead] as const;
}

function showError(cause: unknown) {
  Alert.alert(
    'Не удалось сохранить изменения',
    cause instanceof Error ? cause.message : 'Повторите попытку.',
  );
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  sidebar: {
    backgroundColor: '#181818',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderColor: '#383838',
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brand: { color: '#f5f5f5', fontFamily: fonts.bold, fontSize: fontSizes.body },
  sidebarHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    paddingHorizontal: 4,
  },
  sidebarLabel: {
    color: '#b3b3b3',
    fontFamily: fonts.semibold,
    fontSize: fontSizes.label,
  },
  spacer: { flex: 1 },
  selector: {
    minHeight: 44,
    paddingHorizontal: 9,
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 6,
  },
  topicSelector: { marginLeft: 'auto' },
  selectorText: {
    color: '#c4c4c4',
    fontFamily: fonts.regular,
    fontSize: fontSizes.body,
    flexShrink: 1,
  },
  topicRow: {
    minHeight: 44,
    paddingLeft: 24,
    paddingRight: 12,
    marginBottom: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 7,
  },
  topicName: {
    flex: 1,
    color: '#c4c4c4',
    fontFamily: fonts.regular,
    fontSize: fontSizes.body,
  },
  active: { backgroundColor: '#273b2c' },
  green: { color: '#22c55e' },
  dot: {
    position: 'absolute',
    left: 8,
    width: 7,
    height: 7,
    backgroundColor: '#22c55e',
    borderRadius: 4,
  },
  feedHeader: {
    paddingHorizontal: 14,
    paddingTop: 20,
    paddingBottom: 16,
    gap: 4,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginBottom: 14,
    zIndex: 1,
  },
  title: {
    flex: 1,
    color: '#f5f5f5',
    fontFamily: fonts.bold,
    fontSize: fontSizes.title,
    lineHeight: 30,
    letterSpacing: -1.17,
  },
  avatarButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    width: 32,
    height: 32,
    lineHeight: 32,
    borderRadius: 16,
    overflow: 'hidden',
    textAlign: 'center',
    backgroundColor: '#22c55e',
    color: '#102016',
    fontFamily: fonts.bold,
    fontSize: fontSizes.label,
  },
  logout: {
    position: 'absolute',
    right: 0,
    top: '100%',
    backgroundColor: '#262626',
    borderColor: '#383838',
    borderWidth: 1,
    borderRadius: 7,
    minHeight: 44,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    justifyContent: 'flex-start',
  },
  actions: { flexDirection: 'row', marginLeft: 'auto' },
  text: {
    color: '#c4c4c4',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
  },
  error: {
    color: '#ff9a9a',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
    paddingVertical: 8,
  },
  event: { marginHorizontal: 14 },
  separator: { height: 10 },
  empty: {
    marginHorizontal: 14,
    alignItems: 'center',
    backgroundColor: '#1c1c1c',
    borderWidth: 1,
    borderColor: '#383838',
    borderRadius: 9,
    paddingVertical: 36,
  },
  action: {
    alignSelf: 'flex-start',
    marginTop: 10,
    paddingHorizontal: 10,
    justifyContent: 'center',
    minHeight: 44,
    backgroundColor: '#262626',
    borderWidth: 1,
    borderColor: '#383838',
    borderRadius: 7,
  },
});
