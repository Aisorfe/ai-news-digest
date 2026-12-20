import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  Easing,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type FlatListProps,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import Reanimated, {
  Easing as ReanimatedEasing,
  FadeIn,
  LinearTransition,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  appendFeedPage,
  createTopic,
  deleteTopic,
  FEED_PAGE_SIZE,
  getFeedPage,
  getFeedSidebar,
  getTopics,
  retryTopic,
  topicGenerationPending,
  markFeedScopeRead,
  type ApiFetch,
  type FeedEvent,
  type FeedPage,
  type FeedSidebar,
} from '../../client/src/api';
import {
  EventCard,
  EventCardSkeleton,
  eventCardSkeletonHeight,
} from './feed-card';
import { countUnreadEvents } from './feed-index';
import { useMarkScrolledEventsRead, useMobileFeedReadQueue } from './feed-read';
import { BrandIcon, fonts, fontSizes, Icon, IconButton } from './feed-ui';
import { TopicEditor, type FeedTopic } from './topic-editor';
import { WorkerStatus } from './worker-status';
import { useBackgroundNotifications } from './background-notifications';

const eventGap = 10;
const eventAnimationDuration = 600;
const eventAnimationEasing = ReanimatedEasing.bezier(0.2, 0, 0, 1);
const eventEntering = FadeIn.duration(eventAnimationDuration).easing(
  eventAnimationEasing,
);
const eventLayout = LinearTransition.duration(eventAnimationDuration).easing(
  eventAnimationEasing,
);
const FeedCellAnimationContext = createContext<ReadonlySet<string> | undefined>(
  undefined,
);

type FeedCellProps = ComponentProps<
  NonNullable<FlatListProps<FeedEvent>['CellRendererComponent']>
>;

function FeedCell({ item, cellKey, index, ...viewProps }: FeedCellProps) {
  const enteringIds = useContext(FeedCellAnimationContext);
  return (
    <Reanimated.View
      {...viewProps}
      entering={enteringIds?.has(item.id) ? eventEntering : undefined}
      layout={enteringIds?.size ? eventLayout : undefined}
    />
  );
}

export function MobileFeed({
  apiFetch,
  onSignOut,
  name,
  avatarUrl,
  subject,
}: {
  apiFetch: ApiFetch;
  onSignOut: () => void;
  name: string;
  avatarUrl?: string;
  subject: string;
}) {
  const listRef = useRef<Animated.FlatList<FeedEvent>>(null);
  const bodyRef = useRef<View>(null);
  const titleRowRef = useRef<View>(null);
  const [scrollY] = useState(() => new Animated.Value(0));
  const [headerOffset] = useState(() => new Animated.Value(0));
  const [headerHeight, setHeaderHeight] = useState(0);
  const [headerHidden, setHeaderHidden] = useState(false);
  const headerScrollAnchor = useRef(0);
  const readScrollOffset = useRef(0);
  const [hotOnly, setHotOnly] = useState(false);
  const [sidebar, setSidebar] = useState<FeedSidebar>();
  const [bulkReadIds, setBulkReadIds] = useState(() => new Set<string>());
  const [markingFeed, setMarkingFeed] = useState<string | null>();
  const bulkReadRequest = useRef<AbortController | null>(null);
  const { optimisticReads, markRead } = useMobileFeedReadQueue(
    apiFetch,
    subject,
  );
  const [appActive, setAppActive] = useState(
    AppState.currentState === 'active',
  );
  const [sidebarFailed, setSidebarFailed] = useState(false);
  const [sidebarLoading, setSidebarLoading] = useState(true);
  const [profileMenuTop, setProfileMenuTop] = useState<number>();
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string>();
  const [workerOpen, setWorkerOpen] = useState(false);
  const [editingTopic, setEditingTopic] = useState<FeedTopic | 'new'>();
  const [topics, setTopics] = useState<FeedTopic[]>([]);
  const [topicsReady, setTopicsReady] = useState(false);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(true);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const [topicId, setTopicId] = useState<string>();
  const feedKey = JSON.stringify([topicId, hotOnly]);
  const [loadedPage, setLoadedPage] = useState<{
    key: string;
    page: FeedPage;
    enteringIds?: ReadonlySet<string>;
  }>();
  const page = loadedPage?.key === feedKey ? loadedPage.page : undefined;
  const enteringIds =
    !reduceMotion && appActive && loadedPage?.key === feedKey
      ? loadedPage.enteringIds
      : undefined;
  useEffect(() => {
    if (!loadedPage?.enteringIds?.size) return;
    const timer = setTimeout(() => {
      setLoadedPage((current) =>
        current === loadedPage
          ? { ...current, enteringIds: undefined }
          : current,
      );
    }, eventAnimationDuration + 100);
    return () => clearTimeout(timer);
  }, [loadedPage]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [topicRevision, setTopicRevision] = useState(0);
  const [pageAttempt, setPageAttempt] = useState(0);

  useEffect(() => () => bulkReadRequest.current?.abort(), []);

  useEffect(() => {
    const offset = headerHidden ? -headerHeight : 0;
    if (reduceMotion) {
      headerOffset.setValue(offset);
      return;
    }
    const animation = Animated.timing(headerOffset, {
      toValue: offset,
      duration: 180,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [headerHeight, headerHidden, headerOffset, reduceMotion]);

  function updateHeaderOnScroll({
    nativeEvent: { contentOffset, contentSize, layoutMeasurement },
  }: NativeSyntheticEvent<NativeScrollEvent>) {
    const maxOffset = Math.max(
      0,
      contentSize.height - layoutMeasurement.height,
    );
    const offset = Math.max(0, Math.min(contentOffset.y, maxOffset));
    readScrollOffset.current = offset;
    const anchor = headerScrollAnchor.current;

    if (offset === 0 || topicsOpen || refreshing) {
      headerScrollAnchor.current = offset;
      if (headerHidden) setHeaderHidden(false);
    } else if (headerHidden) {
      headerScrollAnchor.current = Math.max(anchor, offset);
      if (anchor - offset >= 12) {
        headerScrollAnchor.current = offset;
        setHeaderHidden(false);
      }
    } else {
      headerScrollAnchor.current = Math.min(anchor, offset);
      if (offset >= headerHeight && offset - anchor >= 12) {
        headerScrollAnchor.current = offset;
        setHeaderHidden(true);
      }
    }
  }

  useEffect(() => {
    let mounted = true;
    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setReduceMotion,
    );
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => {
        if (mounted) setReduceMotion(enabled);
      },
      () => undefined,
    );
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  const refresh = useCallback(() => {
    setLoading(true);
    setCursor(undefined);
    setRevision((value) => value + 1);
  }, []);

  useBackgroundNotifications(
    apiFetch,
    subject,
    topicsReady
      ? topics.some((topic) => topic.notificationsEnabled)
      : undefined,
    sidebar,
    refresh,
  );

  useEffect(() => {
    let wasInBackground = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', (state) => {
      setAppActive(state === 'active');
      if (state === 'background') wasInBackground = true;
      if (state === 'active' && wasInBackground) {
        wasInBackground = false;
        refresh();
      }
    });
    return () => subscription.remove();
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    setSidebarFailed(false);
    setSidebarLoading(true);
    let sidebarInFlight = false;
    async function refreshSidebar() {
      if (sidebarInFlight) return;
      sidebarInFlight = true;
      try {
        const result = await getFeedSidebar(apiFetch, controller.signal);
        if (!controller.signal.aborted) {
          setSidebar(result);
          setSidebarFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setSidebarFailed(true);
      } finally {
        sidebarInFlight = false;
        if (!controller.signal.aborted) setSidebarLoading(false);
      }
    }

    void refreshSidebar();
    const sidebarTimer = setInterval(() => {
      if (AppState.currentState === 'active') refresh();
    }, 30_000);
    return () => {
      controller.abort();
      clearInterval(sidebarTimer);
    };
  }, [apiFetch, revision, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    setTopicsFailed(false);
    void getTopics(apiFetch, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setTopics(result);
        setTopicsReady(true);
        setTopicId((id) =>
          result.some((topic) => topic.id === id) ? id : undefined,
        );
      },
      () => {
        if (!controller.signal.aborted) setTopicsFailed(true);
      },
    );
    return () => controller.abort();
  }, [apiFetch, revision, topicRevision]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void getFeedPage(apiFetch, { topicId, cursor, hotOnly }, controller.signal)
      .then(
        (result) => {
          if (controller.signal.aborted) return;
          setLoadedPage((loaded) => {
            const previous = loaded?.key === feedKey ? loaded.page : undefined;
            if (previous && cursor)
              return { key: feedKey, page: appendFeedPage(previous, result) };
            const known = new Set(previous?.events.map(({ id }) => id));
            const enteringIds =
              previous && !cursor
                ? new Set(
                    result.events
                      .filter(({ id }) => !known.has(id))
                      .map(({ id }) => id),
                  )
                : undefined;
            const page =
              result.nextCursor &&
              previous &&
              previous.events.length > FEED_PAGE_SIZE
                ? appendFeedPage(result, previous)
                : result;
            return { key: feedKey, page, enteringIds };
          });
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
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => controller.abort();
  }, [apiFetch, cursor, feedKey, hotOnly, pageAttempt, revision, topicId]);

  function loadNextPage() {
    const nextCursor = page?.nextCursor;
    if (loading || error || !nextCursor || nextCursor === cursor) return;
    setLoading(true);
    setCursor(nextCursor);
  }

  function selectTopic(id?: string) {
    setTopicsOpen(false);
    if (id === topicId) return;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
    resetPage();
    setTopicId(id);
  }

  function resetPage() {
    readScrollOffset.current = 0;
    setLoading(true);
    setLoadedPage(undefined);
    setCursor(undefined);
  }

  const { height } = useWindowDimensions();
  const skeletonCount = Math.ceil(
    height / (eventCardSkeletonHeight + eventGap),
  );
  const { bottom } = useSafeAreaInsets();
  const generating = topics.some(topicGenerationPending);
  useEffect(() => {
    if (!generating || !appActive) return;
    const timer = setTimeout(
      () => setTopicRevision((value) => value + 1),
      4000,
    );
    return () => clearTimeout(timer);
  }, [generating, appActive, revision, topicRevision]);
  async function retryGeneration(id: string) {
    try {
      const updated = await retryTopic(apiFetch, id);
      setTopics((current) =>
        current.map((topic) =>
          topic.id === id ? { ...topic, ...updated } : topic,
        ),
      );
      refresh();
    } catch (error) {
      showError(error);
    }
  }
  const selectedTopic = topics.find(({ id }) => id === topicId);
  const title = selectedTopic?.text ?? 'Все события';
  const readIds = new Set([...optimisticReads, ...bulkReadIds]);
  for (const { id, readAt } of sidebar?.events ?? []) {
    if (readAt != null) readIds.add(id);
  }
  for (const { id, readAt } of page?.events ?? []) {
    if (readAt != null) readIds.add(id);
  }
  const {
    byTopic: unreadCounts,
    total: totalUnread,
    hotTopics,
    hasHotUnread,
  } = countUnreadEvents(sidebar?.events, readIds);
  const readViewabilityPairs = useMarkScrolledEventsRead(
    page?.events,
    readIds,
    appActive &&
      !topicsOpen &&
      !workerOpen &&
      !editingTopic &&
      profileMenuTop === undefined,
    JSON.stringify([feedKey, revision]),
    readScrollOffset,
    markRead,
  );
  const sortedTopics = [...topics].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );

  async function addTopic(
    text: string,
    score: number,
    notificationsEnabled: boolean,
  ) {
    const topic = await createTopic(
      apiFetch,
      text,
      score,
      notificationsEnabled,
    );
    setTopics((current) =>
      current.some(({ id }) => id === topic.id) ? current : [...current, topic],
    );
    setEditingTopic(undefined);
    selectTopic(topic.id);
    refresh();
  }

  async function saveTopicSettings(
    id: string,
    minArticleScore: number | undefined,
    notificationsEnabled: boolean | undefined,
  ) {
    const response = await apiFetch(
      `/users/me/topics/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minArticleScore, notificationsEnabled }),
      },
    );
    if (!response.ok)
      throw new Error(`API вернул ошибку HTTP ${response.status}.`);
    const updated: FeedTopic = await response.json();
    setTopics((current) =>
      current.map((item) => (item.id === updated.id ? updated : item)),
    );
    setEditingTopic(undefined);
    resetPage();
    refresh();
  }

  async function removeTopic(id: string) {
    await deleteTopic(apiFetch, id);
    setTopics((current) => current.filter((topic) => topic.id !== id));
    setEditingTopic(undefined);
    if (topicId === id) selectTopic();
    else resetPage();
    refresh();
  }

  function confirmScopeRead(id?: string) {
    Alert.alert(
      id === undefined
        ? 'Отметить все события как прочитанные?'
        : 'Отметить все события темы как прочитанные?',
      undefined,
      [
        { text: 'Нет', style: 'cancel' },
        { text: 'Да', onPress: () => void markScopeRead(id) },
      ],
    );
  }

  async function markScopeRead(id?: string) {
    if (bulkReadRequest.current) return;
    const controller = new AbortController();
    bulkReadRequest.current = controller;
    setMarkingFeed(id ?? null);
    try {
      const eventIds = await markFeedScopeRead(apiFetch, id, controller.signal);
      if (!controller.signal.aborted) {
        setBulkReadIds((previous) => new Set([...previous, ...eventIds]));
      }
    } catch (cause) {
      if (!controller.signal.aborted) showError(cause);
    } finally {
      bulkReadRequest.current = null;
      if (!controller.signal.aborted) setMarkingFeed(undefined);
    }
  }

  function topicRow(id: string | undefined, text: string) {
    const topic = topics.find((item) => item.id === id);
    const active = id === topicId;
    const marking = markingFeed === (id ?? null);
    const unreadCount =
      id === undefined ? totalUnread : (unreadCounts.get(text) ?? 0);
    const hasHot = id === undefined ? hasHotUnread : hotTopics.has(text);
    const showReadButton = marking || unreadCount > 0;
    return (
      <View
        key={id ?? 'all'}
        style={[styles.topicRow, active && styles.active]}
      >
        <Pressable
          style={[
            styles.topicSelect,
            !showReadButton && styles.topicSelectFull,
          ]}
          accessibilityRole="button"
          accessibilityLabel={
            unreadCount > 0
              ? `${text}. Непрочитанных событий: ${unreadCount}${hasHot ? '. Есть горячие' : ''}`
              : text
          }
          accessibilityState={{ selected: active }}
          onPress={() => selectTopic(id)}
        >
          <Text
            style={[styles.topicName, active && styles.green]}
            numberOfLines={1}
          >
            {text}
            {topic?.generationStatus === 'failed'
              ? ' · Ошибка'
              : topic && topicGenerationPending(topic)
                ? ' · Настройка…'
                : ''}
          </Text>
          {unreadCount > 0 && (
            <UnreadIndicator count={unreadCount} hot={hasHot} />
          )}
        </Pressable>
        {showReadButton && (
          <Pressable
            style={styles.topicReadButton}
            accessibilityRole="button"
            accessibilityLabel={
              id === undefined
                ? 'Пометить все события как прочитанные'
                : `Пометить все события темы «${text}» как прочитанные`
            }
            accessibilityState={{
              busy: marking,
              disabled: markingFeed !== undefined,
            }}
            disabled={markingFeed !== undefined}
            onPress={() => confirmScopeRead(id)}
          >
            {marking ? (
              <ActivityIndicator size="small" color="#22c55e" />
            ) : (
              <Icon name="doubleCheck" color="#22c55e" />
            )}
          </Pressable>
        )}
      </View>
    );
  }

  const feedHeader = (
    <View style={styles.feedHeader}>
      <View ref={titleRowRef} style={styles.titleRow} collapsable={false}>
        <View style={styles.titleGroup}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <IconButton
            icon="flame"
            label="Только горячие"
            size={21}
            active={hotOnly}
            onPress={() => {
              resetPage();
              setHotOnly((value) => !value);
            }}
          />
          {selectedTopic && (
            <IconButton
              icon="edit"
              label="Редактировать тему"
              style={styles.editTopicButton}
              onPress={() => {
                setTopicsOpen(false);
                setEditingTopic(selectedTopic);
              }}
            />
          )}
        </View>
        <IconButton
          icon="diagnostics"
          label="Диагностика воркера"
          onPress={() => setWorkerOpen(true)}
        />
        <Pressable
          style={styles.avatarButton}
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityState={{ expanded: profileMenuTop !== undefined }}
          onPress={() => {
            if (profileMenuTop !== undefined) {
              setProfileMenuTop(undefined);
            } else if (bodyRef.current) {
              titleRowRef.current?.measureLayout(
                bodyRef.current,
                (_x, y, _width, height) => {
                  setProfileMenuTop(y + height);
                },
              );
            }
          }}
        >
          {avatarUrl && avatarUrl !== failedAvatarUrl ? (
            <Image
              key={avatarUrl}
              source={{ uri: avatarUrl }}
              style={styles.avatarImage}
              onError={() => setFailedAvatarUrl(avatarUrl)}
            />
          ) : (
            <Text style={styles.avatar}>{name.slice(0, 1).toUpperCase()}</Text>
          )}
        </Pressable>
      </View>
    </View>
  );

  return (
    <>
      <View ref={bodyRef} style={styles.body} collapsable={false}>
        <Animated.View
          style={[
            styles.sidebar,
            { transform: [{ translateY: headerOffset }] },
          ]}
          onLayout={({ nativeEvent }) =>
            setHeaderHeight(nativeEvent.layout.height)
          }
          pointerEvents={headerHidden ? 'none' : 'auto'}
          accessibilityElementsHidden={headerHidden}
        >
          <View style={styles.brandRow}>
            <BrandIcon />
            <Text style={styles.brand} numberOfLines={1}>
              AI News Digest
            </Text>
            <View style={styles.topicControls}>
              <Pressable
                style={[styles.selector, styles.topicSelector]}
                accessibilityRole="button"
                accessibilityLabel={
                  totalUnread > 0
                    ? `Мои темы. Выбрано: ${title}. Всего непрочитанных событий: ${totalUnread}${hasHotUnread ? '. Есть горячие' : ''}`
                    : `Мои темы. Выбрано: ${title}`
                }
                accessibilityState={{ expanded: topicsOpen }}
                onPress={() => {
                  setProfileMenuTop(undefined);
                  setTopicsOpen((open) => !open);
                }}
              >
                <Text style={styles.selectorText} numberOfLines={1}>
                  Мои темы
                </Text>
                {totalUnread > 0 && (
                  <UnreadIndicator count={totalUnread} hot={hasHotUnread} />
                )}
                <Icon name="chevron" size={16} flipped={topicsOpen} />
              </Pressable>
              <IconButton
                icon="add"
                label="Новая тема"
                size={21}
                color="#22c55e"
                onPress={() => {
                  setTopicsOpen(false);
                  setEditingTopic('new');
                }}
              />
            </View>
          </View>
        </Animated.View>
        <FeedCellAnimationContext.Provider value={enteringIds}>
          <Animated.FlatList
            key={feedKey}
            ref={listRef}
            CellRendererComponent={FeedCell}
            viewabilityConfigCallbackPairs={readViewabilityPairs}
            accessibilityElementsHidden={topicsOpen}
            style={styles.list}
            contentContainerStyle={{
              paddingTop: headerHeight,
              paddingBottom: bottom + 12,
            }}
            contentInsetAdjustmentBehavior="never"
            scrollIndicatorInsets={{
              top: headerHidden ? 0 : headerHeight,
              bottom,
            }}
            data={page?.events ?? []}
            keyExtractor={({ id }) => id}
            renderItem={({ item }) => (
              <View style={styles.event}>
                <EventCard event={item} unread={!readIds.has(item.id)} />
              </View>
            )}
            ItemSeparatorComponent={() => <View style={styles.separator} />}
            ListHeaderComponent={feedHeader}
            onEndReached={loadNextPage}
            onEndReachedThreshold={0.25}
            alwaysBounceVertical
            onScrollBeginDrag={() => setProfileMenuTop(undefined)}
            onScroll={Animated.event(
              [{ nativeEvent: { contentOffset: { y: scrollY } } }],
              { useNativeDriver: true, listener: updateHeaderOnScroll },
            )}
            scrollEventThrottle={16}
            refreshControl={
              <RefreshControl
                progressViewOffset={headerHeight}
                tintColor="transparent"
                onRefresh={() => {
                  setRefreshing(true);
                  refresh();
                }}
                refreshing={refreshing}
              />
            }
            ListEmptyComponent={
              selectedTopic && topicGenerationPending(selectedTopic) ? (
                <View style={styles.empty}>
                  <Text style={styles.text}>Настраиваем поиск…</Text>
                </View>
              ) : selectedTopic?.generationStatus === 'failed' ? (
                <View style={styles.empty}>
                  <Text style={styles.text}>Не удалось настроить поиск</Text>
                  <Text
                    style={styles.green}
                    onPress={() => void retryGeneration(selectedTopic.id)}
                  >
                    Повторить
                  </Text>
                </View>
              ) : error ? null : loading ? (
                <View
                  style={[styles.event, styles.skeletonList]}
                  accessible
                  accessibilityLabel="Загрузка событий"
                  accessibilityState={{ busy: true }}
                >
                  {Array.from({ length: skeletonCount }, (_, index) => (
                    <EventCardSkeleton key={index} />
                  ))}
                </View>
              ) : (
                <View style={styles.empty}>
                  <Text style={styles.text}>
                    {hotOnly
                      ? 'Горячих событий пока нет'
                      : topicId
                        ? 'По этой теме пока нет событий'
                        : 'В ленте пока нет событий'}
                  </Text>
                </View>
              )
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
              ) : null
            }
          />
        </FeedCellAnimationContext.Provider>
        <PullIndicator
          scrollY={scrollY}
          top={headerHeight}
          refreshing={refreshing}
        />
        {profileMenuTop !== undefined && (
          <View style={styles.profileOverlay}>
            <Pressable
              style={StyleSheet.absoluteFill}
              accessibilityRole="button"
              accessibilityLabel="Закрыть меню профиля"
              onPress={() => setProfileMenuTop(undefined)}
            />
            <Pressable
              style={[styles.logout, { top: profileMenuTop + 8 }]}
              accessibilityRole="button"
              onPress={() => {
                setProfileMenuTop(undefined);
                onSignOut();
              }}
            >
              <Text style={styles.text}>Выйти</Text>
            </Pressable>
          </View>
        )}
        <TopicDropdown
          top={headerHeight}
          open={topicsOpen}
          reduceMotion={reduceMotion}
          onClose={() => setTopicsOpen(false)}
        >
          <ScrollView
            style={{ maxHeight: height * 0.4 }}
            keyboardShouldPersistTaps="handled"
          >
            {topicRow(undefined, 'Все события')}
            {sortedTopics.map(({ id, text }) => topicRow(id, text))}
          </ScrollView>
          {sidebarLoading && (
            <Text style={styles.status} accessibilityLiveRegion="polite">
              Обновление тем…
            </Text>
          )}
          {sidebarFailed && (
            <Text style={styles.error} onPress={refresh}>
              Не удалось обновить отметки новых событий. Повторить
            </Text>
          )}
          {topicsFailed && (
            <Text style={styles.error} onPress={refresh}>
              Не удалось загрузить темы. Повторить
            </Text>
          )}
        </TopicDropdown>
      </View>
      {editingTopic === 'new' ? (
        <TopicEditor
          key="new"
          mode="create"
          reduceMotion={reduceMotion}
          onClose={() => setEditingTopic(undefined)}
          onSave={addTopic}
        />
      ) : editingTopic ? (
        <TopicEditor
          key={editingTopic.id}
          mode="edit"
          topic={editingTopic}
          reduceMotion={reduceMotion}
          onClose={() => setEditingTopic(undefined)}
          onSave={(score, notificationsEnabled) =>
            saveTopicSettings(editingTopic.id, score, notificationsEnabled)
          }
          onDelete={() => removeTopic(editingTopic.id)}
        />
      ) : null}
      {workerOpen && (
        <WorkerStatus
          apiFetch={apiFetch}
          onClose={() => setWorkerOpen(false)}
        />
      )}
    </>
  );
}

function UnreadIndicator({ count, hot }: { count: number; hot: boolean }) {
  return (
    <View style={styles.unreadIndicator}>
      {hot && <Icon name="flame" size={14} color="#22c55e" filled />}
      <Text style={styles.unreadCount}>{count}</Text>
    </View>
  );
}

function PullIndicator({
  scrollY,
  top,
  refreshing,
}: {
  scrollY: Animated.Value;
  top: number;
  refreshing: boolean;
}) {
  const [refreshProgress] = useState(() => new Animated.Value(0));
  const [spin] = useState(() => new Animated.Value(0));

  useEffect(() => {
    const transition = Animated.timing(refreshProgress, {
      toValue: refreshing ? 1 : 0,
      duration: 150,
      useNativeDriver: true,
      isInteraction: false,
    });
    transition.start();
    if (!refreshing) return () => transition.stop();

    const rotation = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: 750,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    rotation.start();
    return () => {
      transition.stop();
      rotation.stop();
    };
  }, [refreshing, refreshProgress, spin]);

  const { opacity, translateY, rotate } = useMemo(() => {
    const pullOpacity = scrollY.interpolate({
      inputRange: [-32, -12],
      outputRange: [1, 0],
      extrapolate: 'clamp',
    });
    const pullOffset = scrollY.interpolate({
      inputRange: [-88, 0],
      outputRange: [32, -12],
      extrapolate: 'clamp',
    });
    const pullRotation = scrollY.interpolate({
      inputRange: [-88, 0],
      outputRange: [1, 0],
      extrapolate: 'clamp',
    });
    const pullProgress = Animated.subtract(1, refreshProgress);
    const opacity = Animated.add(
      Animated.multiply(pullOpacity, pullProgress),
      refreshProgress,
    );
    const translateY = Animated.add(
      Animated.multiply(pullOffset, pullProgress),
      Animated.multiply(20, refreshProgress),
    );
    const rotate = Animated.add(pullRotation, spin).interpolate({
      inputRange: [0, 1],
      outputRange: ['0deg', '360deg'],
    });
    return { opacity, translateY, rotate };
  }, [scrollY, refreshProgress, spin]);

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.pullIndicator,
        { top, opacity, transform: [{ translateY }] },
      ]}
    >
      <Animated.View style={{ transform: [{ rotate }] }}>
        <Icon name="refresh" color="#22c55e" size={28} />
      </Animated.View>
    </Animated.View>
  );
}

function TopicDropdown({
  children,
  open,
  top,
  reduceMotion,
  onClose,
}: {
  children: ReactNode;
  open: boolean;
  top: number;
  reduceMotion: boolean;
  onClose: () => void;
}) {
  const [progress] = useState(() => new Animated.Value(0));
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (reduceMotion) {
      progress.setValue(open ? 1 : 0);
      setVisible(false);
      return;
    }
    if (open) setVisible(true);
    const animation = Animated.timing(progress, {
      toValue: open ? 1 : 0,
      duration: 200,
      easing: open ? Easing.out(Easing.quad) : Easing.in(Easing.quad),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished && !open) setVisible(false);
    });
    return () => animation.stop();
  }, [open, progress, reduceMotion]);

  if (!open && (reduceMotion || !visible)) return null;

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [8, 0],
  });

  return (
    <View
      style={[styles.dropdownOverlay, { top }]}
      pointerEvents={open ? 'auto' : 'none'}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel="Закрыть список тем"
        onPress={onClose}
      />
      <Animated.View
        style={[
          styles.topicDropdown,
          !reduceMotion && { opacity: progress, transform: [{ translateY }] },
        ]}
      >
        {children}
      </Animated.View>
    </View>
  );
}

function showError(cause: unknown) {
  Alert.alert(
    'Не удалось сохранить изменения',
    cause instanceof Error ? cause.message : 'Повторите попытку.',
  );
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  body: { flex: 1, overflow: 'hidden' },
  pullIndicator: {
    position: 'absolute',
    alignSelf: 'center',
  },
  sidebar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    backgroundColor: '#181818',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderColor: '#383838',
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brand: {
    color: '#f5f5f5',
    fontFamily: fonts.bold,
    fontSize: fontSizes.body,
    flexShrink: 1,
  },
  dropdownOverlay: { ...StyleSheet.absoluteFillObject, zIndex: 1 },
  topicDropdown: {
    position: 'absolute',
    top: 4,
    right: 14,
    width: '75%',
    maxWidth: 280,
    padding: 6,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#383838',
    backgroundColor: '#1c1c1c',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  selector: {
    minHeight: 44,
    paddingHorizontal: 9,
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 6,
  },
  topicControls: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
  },
  topicSelector: { paddingHorizontal: 0, flexShrink: 0 },
  selectorText: {
    color: '#c4c4c4',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
    flexShrink: 1,
  },
  topicRow: {
    marginBottom: 4,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 7,
  },
  topicSelect: {
    flex: 1,
    minHeight: 44,
    paddingLeft: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  topicSelectFull: { paddingRight: 12 },
  topicReadButton: {
    width: 44,
    height: 44,
    justifyContent: 'center',
    alignItems: 'flex-start',
    paddingLeft: 5,
  },
  topicName: {
    flex: 1,
    color: '#c4c4c4',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
  },
  active: { backgroundColor: '#273b2c' },
  green: { color: '#22c55e' },
  unreadIndicator: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  unreadCount: {
    color: '#22c55e',
    fontFamily: fonts.semibold,
    fontSize: fontSizes.label,
    fontVariant: ['tabular-nums'],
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
  },
  titleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  editTopicButton: { width: 32, paddingRight: 10 },
  title: {
    flexShrink: 1,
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
  avatarImage: { width: 32, height: 32, borderRadius: 16 },
  profileOverlay: { ...StyleSheet.absoluteFillObject, zIndex: 3 },
  logout: {
    position: 'absolute',
    right: 14,
    backgroundColor: '#262626',
    borderColor: '#383838',
    borderWidth: 1,
    borderRadius: 7,
    minHeight: 44,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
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
  status: {
    color: '#b3b3b3',
    fontFamily: fonts.regular,
    fontSize: fontSizes.caption,
    paddingVertical: 8,
  },
  event: { marginHorizontal: 14 },
  separator: { height: eventGap },
  skeletonList: { gap: eventGap },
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
