import { useState } from 'react';
import {
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { FeedEvent } from '../../client/src/api';
import {
  articleCountLabel,
  dateFormat,
  getEventDate,
  isHotEvent,
} from '../../client/src/feed-presentation';
import { fonts, fontSizes } from './feed-ui';

export function EventCard({
  event,
  unread,
}: {
  event: FeedEvent;
  unread: boolean;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);

  return (
    <View style={[styles.card, unread && styles.unread]}>
      <View style={styles.meta}>
        <View style={styles.tags}>
          {isHotEvent(event) && (
            <Text accessibilityLabel="Горячее событие" style={styles.hotMark}>
              🔥
            </Text>
          )}
          {event.newsType === 'new_information' && (
            <Text style={[styles.tag, styles.newInformationTag]}>
              Новые подробности
            </Text>
          )}
          {event.topics.map((topic) => {
            const score = event.topicScores?.[topic];
            return (
              <Text style={styles.tag} key={topic}>
                {typeof score === 'number' ? `${topic} ${score}` : topic}
              </Text>
            );
          })}
        </View>
        <Text style={styles.date}>
          {dateFormat.format(getEventDate(event))}
        </Text>
      </View>
      <Text
        accessibilityRole="header"
        accessibilityHint={unread ? 'Непрочитанное событие' : undefined}
        style={styles.title}
      >
        {event.summaryShort?.trim() || event.title}
      </Text>
      {!!event.summaryStandard?.trim() && (
        <Pressable
          style={styles.detailsControl}
          accessibilityRole="button"
          accessibilityState={{ expanded: detailsOpen }}
          onPress={() => setDetailsOpen(!detailsOpen)}
        >
          <Text style={styles.link}>
            {detailsOpen ? 'Скрыть детали' : 'Показать детали'}
          </Text>
        </Pressable>
      )}
      {detailsOpen && (
        <Text style={styles.summary}>{event.summaryStandard}</Text>
      )}
      {event.articles.length > 0 && (
        <Pressable
          style={styles.sourcesControl}
          accessibilityRole="button"
          accessibilityState={{ expanded: sourcesOpen }}
          onPress={() => setSourcesOpen(!sourcesOpen)}
        >
          <Text style={styles.sourceLabel}>
            {sourcesOpen ? '▾' : '▸'} {articleCountLabel(event.articles.length)}
          </Text>
        </Pressable>
      )}
      {sourcesOpen && (
        <View style={styles.sources}>
          {event.articles.map((article) => (
            <Pressable
              key={article.id}
              style={styles.sourceItem}
              accessibilityRole="link"
              onPress={() =>
                void Linking.openURL(article.canonicalUrl).catch(() =>
                  Alert.alert('Не удалось открыть источник'),
                )
              }
            >
              <Text style={styles.link}>{article.title}</Text>
              <Text style={styles.sourceMeta}>
                {[
                  article.publisher,
                  article.publishedAt &&
                    dateFormat.format(new Date(article.publishedAt)),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

export const eventCardSkeletonHeight = 142;

export function EventCardSkeleton() {
  return (
    <View style={[styles.card, styles.skeletonCard]}>
      <View style={styles.meta}>
        <View style={[styles.skeletonBlock, styles.skeletonTag]} />
        <View style={[styles.skeletonBlock, styles.skeletonDate]} />
      </View>
      <View style={[styles.skeletonBlock, styles.skeletonTitle]} />
      <View
        style={[styles.skeletonBlock, styles.skeletonTitle, { width: '72%' }]}
      />
      <View style={[styles.skeletonBlock, styles.skeletonDetails]} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#1c1c1c',
    borderWidth: 1,
    borderColor: '#383838',
    borderRadius: 9,
    padding: 14,
  },
  unread: { borderColor: '#22c55e' },
  skeletonCard: { height: eventCardSkeletonHeight, gap: 8 },
  skeletonBlock: { backgroundColor: '#303030', borderRadius: 4 },
  skeletonTag: { width: 84, height: 23 },
  skeletonDate: { width: 64, height: 14 },
  skeletonTitle: { height: 17 },
  skeletonDetails: { width: 96, height: 13, marginTop: 6 },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    rowGap: 5,
    columnGap: 12,
    marginBottom: 11,
  },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 5,
    columnGap: 7,
    flexShrink: 1,
  },
  tag: {
    fontFamily: fonts.regular,
    backgroundColor: 'rgba(34, 197, 94, 0.16)',
    color: '#86efac',
    borderRadius: 4,
    paddingVertical: 2,
    paddingHorizontal: 6,
    fontSize: fontSizes.caption,
    lineHeight: 19.5,
    flexShrink: 1,
  },
  newInformationTag: { color: '#fcd34d', backgroundColor: '#42351e' },
  hotMark: { fontSize: fontSizes.label },
  title: {
    color: '#f5f5f5',
    fontFamily: fonts.bold,
    fontSize: fontSizes.section,
    lineHeight: 25,
    letterSpacing: -0.285,
  },
  link: {
    color: '#22c55e',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
    lineHeight: 21,
  },
  sourceLabel: {
    color: '#b3b3b3',
    fontFamily: fonts.medium,
    fontSize: fontSizes.label,
    lineHeight: 21,
  },
  sourceMeta: {
    color: '#b3b3b3',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
    lineHeight: 21,
  },
  date: {
    color: '#b3b3b3',
    fontFamily: fonts.regular,
    fontSize: fontSizes.caption,
    lineHeight: 19.5,
    paddingTop: 2,
  },
  summary: {
    color: '#bfbfbf',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
    lineHeight: 23,
    marginTop: 9,
    marginBottom: 8,
  },
  detailsControl: { marginTop: 6, paddingTop: 10, paddingBottom: 3 },
  sourcesControl: { marginTop: 2, paddingTop: 4, paddingBottom: 4 },
  sources: { marginTop: 8, gap: 10, paddingLeft: 20 },
  sourceItem: { gap: 1 },
});
