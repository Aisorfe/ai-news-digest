import { File, Paths } from 'expo-file-system';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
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
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  appendFeedPage,
  createTopic,
  FEED_PAGE_SIZE,
  getFeedPage,
  getFeedSidebar,
  getTopics,
  type ApiFetch,
  type FeedEvent,
  type FeedPage,
  type FeedSidebar,
  type Topic,
} from '../../client/src/api';
import {
  EventCard,
  EventCardSkeleton,
  eventCardSkeletonHeight,
} from './feed-card';
import {
  countUnreadEvents,
  deserializeFeedIndex,
  updateFeedIndex,
  type FeedIndex,
} from './feed-index';
import { BrandIcon, fonts, fontSizes, Icon, IconButton } from './feed-ui';
import { WorkerStatus } from './worker-status';

const eventGap = 10;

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
  const [hotOnly, setHotOnly] = useState(false);
  const [indexFile] = useState(
    () =>
      new File(
        Paths.document,
        `feed-${encodeURIComponent(subject).replaceAll('_', '%5F').replaceAll('%', '_')}.json`,
      ),
  );
  const [{ sidebar, index }, setSidebarData] = useState<{
    sidebar?: FeedSidebar;
    index?: FeedIndex;
  }>(() => ({ index: readIndex(indexFile) }));
  const [sidebarFailed, setSidebarFailed] = useState(false);
  const [sidebarLoading, setSidebarLoading] = useState(true);
  const [profileMenuTop, setProfileMenuTop] = useState<number>();
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string>();
  const [workerOpen, setWorkerOpen] = useState(false);
  const [savingTopic, setSavingTopic] = useState(false);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(true);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const [topicId, setTopicId] = useState<string>();
  const feedKey = JSON.stringify([topicId, hotOnly]);
  const [loadedPage, setLoadedPage] = useState<{
    key: string;
    page: FeedPage;
  }>();
  const page = loadedPage?.key === feedKey ? loadedPage.page : undefined;
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [pageAttempt, setPageAttempt] = useState(0);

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

  useEffect(() => {
    let wasInBackground = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') wasInBackground = true;
      if (state === 'active' && wasInBackground) {
        wasInBackground = false;
        refresh();
      }
    });
    return () => subscription.remove();
  }, [refresh]);

  useEffect(() => {
    if (!index) return;
    try {
      indexFile.write(
        JSON.stringify({ ids: [...index.ids], unread: [...index.unread] }),
      );
    } catch {
      // The current session can still track unread events.
    }
  }, [index, indexFile]);

  useEffect(() => {
    const controller = new AbortController();
    setTopicsFailed(false);
    setSidebarFailed(false);
    setSidebarLoading(true);
    void getFeedSidebar(apiFetch, controller.signal)
      .then(
        (result) => {
          if (!controller.signal.aborted) {
            setSidebarData(({ index }) => ({
              sidebar: result,
              index: updateFeedIndex(index, result.events),
            }));
          }
        },
        () => {
          if (!controller.signal.aborted) setSidebarFailed(true);
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setSidebarLoading(false);
      });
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
      { topicId, cursor, sort: 'updated', hotOnly },
      controller.signal,
    )
      .then(
        (result) => {
          if (controller.signal.aborted) return;
          setLoadedPage((loaded) => {
            const previous = loaded?.key === feedKey ? loaded.page : undefined;
            if (previous && cursor)
              return { key: feedKey, page: appendFeedPage(previous, result) };
            if (
              result.nextCursor &&
              previous &&
              previous.events.length > FEED_PAGE_SIZE
            )
              return { key: feedKey, page: appendFeedPage(result, previous) };
            return { key: feedKey, page: result };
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
    if (page) {
      setSidebarData((previous) => {
        if (!previous.index) return previous;
        const unread = new Set(previous.index.unread);
        for (const { id } of page.events) unread.delete(id);
        return { ...previous, index: { ...previous.index, unread } };
      });
    }
    resetPage();
    setTopicId(id);
  }

  function resetPage() {
    setLoading(true);
    setLoadedPage(undefined);
    setCursor(undefined);
  }

  const { height } = useWindowDimensions();
  const skeletonCount = Math.ceil(
    height / (eventCardSkeletonHeight + eventGap),
  );
  const { bottom } = useSafeAreaInsets();
  const selectedTopic = topics.find(({ id }) => id === topicId);
  const title = selectedTopic?.text ?? 'Все события';
  const unseenIds = index?.unread;
  const { byTopic: unreadCounts, total: totalUnread } = countUnreadEvents(
    sidebar?.events,
    unseenIds,
  );
  const sortedTopics = [...topics].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );

  function addTopic() {
    if (savingTopic) return;
    setTopicsOpen(false);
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

  function topicRow(id: string | undefined, text: string) {
    const active = id === topicId;
    const unreadCount =
      id === undefined ? totalUnread : (unreadCounts.get(text) ?? 0);
    return (
      <Pressable
        key={id ?? 'all'}
        style={[styles.topicRow, active && styles.active]}
        accessibilityRole="button"
        accessibilityLabel={
          unreadCount > 0
            ? `${text}. Непрочитанных событий: ${unreadCount}`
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
        </Text>
        {unreadCount > 0 && (
          <Text style={styles.unreadCount}>{unreadCount}</Text>
        )}
      </Pressable>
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
                    ? `Мои темы. Выбрано: ${title}. Всего непрочитанных событий: ${totalUnread}`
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
                  <Text style={styles.unreadCount}>{totalUnread}</Text>
                )}
                <Icon name="chevron" size={16} flipped={topicsOpen} />
              </Pressable>
              <IconButton
                icon="add"
                label="Новая тема"
                size={21}
                color="#22c55e"
                onPress={addTopic}
                disabled={savingTopic}
              />
            </View>
          </View>
        </Animated.View>
        <Animated.FlatList
          ref={listRef}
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
              <EventCard
                event={item}
                unread={unseenIds?.has(item.id) ?? false}
              />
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
            error ? null : loading ? (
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
      {workerOpen && (
        <WorkerStatus
          apiFetch={apiFetch}
          onClose={() => setWorkerOpen(false)}
        />
      )}
    </>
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

function readIndex(file: File) {
  try {
    return file.exists ? deserializeFeedIndex(file.textSync()) : undefined;
  } catch {
    return undefined;
  }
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
    minHeight: 44,
    paddingHorizontal: 12,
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
    fontSize: fontSizes.label,
  },
  active: { backgroundColor: '#273b2c' },
  green: { color: '#22c55e' },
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
