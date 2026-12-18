import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { Topic } from '../../client/src/api';
import { fonts, fontSizes, IconButton } from './feed-ui';

export type FeedTopic = Topic & { minArticleScore?: number };

const options = [
  {
    score: 1,
    title: 'Все события',
    description: 'Всё, что относится к теме.',
  },
  {
    score: 5,
    title: 'Только значимые',
    description: 'События с заметными последствиями для темы.',
  },
  {
    score: 8,
    title: 'Только ключевые',
    description:
      'События, которые меняют положение дел во всей теме или надолго определяют её развитие.',
  },
] as const;

type TopicEditorProps = {
  reduceMotion: boolean;
  onClose: () => void;
} & (
  | {
      mode: 'create';
      onSave: (
        text: string,
        score: number,
        notificationsEnabled: boolean,
      ) => Promise<void>;
    }
  | {
      mode: 'edit';
      topic: FeedTopic;
      onSave: (
        score: number | undefined,
        notificationsEnabled: boolean | undefined,
      ) => Promise<void>;
      onDelete: () => Promise<void>;
    }
);

export function TopicEditor(props: TopicEditorProps) {
  const { reduceMotion, onClose } = props;
  const creating = props.mode === 'create';
  const buttonTitle = creating ? 'Добавить тему' : 'Сохранить';
  const currentScore = creating ? 5 : (props.topic.minArticleScore ?? 6);
  const [text, setText] = useState('');
  const initialNotifications = creating
    ? false
    : (props.topic.notificationsEnabled ?? false);
  const [notificationsEnabled, setNotificationsEnabled] =
    useState(initialNotifications);
  const currentOption =
    options.filter(({ score }) => score <= currentScore).pop() ?? options[0];
  const [selected, setSelected] = useState<number>();
  const [pending, setPending] = useState<'save' | 'delete'>();
  const busy = pending !== undefined;
  const [error, setError] = useState<string>();

  function close() {
    if (!busy) onClose();
  }

  async function submit(
    action: 'save' | 'delete',
    request: () => Promise<void>,
  ) {
    if (busy) return;
    setError(undefined);
    setPending(action);
    try {
      await request();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Повторите попытку.');
      setPending(undefined);
    }
  }

  function save() {
    if (busy) return;
    if (creating && !text.trim()) {
      setError('Опишите тему.');
      return;
    }
    if (
      !creating &&
      (selected === undefined || selected === currentScore) &&
      notificationsEnabled === initialNotifications
    ) {
      onClose();
      return;
    }
    const score = selected ?? currentOption.score;
    void submit('save', () =>
      props.mode === 'create'
        ? props.onSave(text.trim(), score, notificationsEnabled)
        : props.onSave(
            selected === currentScore ? undefined : selected,
            notificationsEnabled === initialNotifications
              ? undefined
              : notificationsEnabled,
          ),
    );
  }

  function confirmDelete() {
    if (props.mode !== 'edit' || busy) return;
    Alert.alert(
      'Удалить тему?',
      `Тема «${props.topic.text}» исчезнет из вашего списка и ленты.`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Удалить',
          style: 'destructive',
          onPress: () => void submit('delete', props.onDelete),
        },
      ],
    );
  }

  return (
    <Modal
      transparent
      animationType={reduceMotion ? 'none' : 'fade'}
      onRequestClose={close}
    >
      <KeyboardAvoidingView
        behavior="padding"
        enabled={creating}
        style={styles.backdrop}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          accessible={false}
          disabled={busy}
          onPress={close}
        />
        <View accessibilityViewIsModal style={styles.dialog}>
          <ScrollView
            bounces={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content}
          >
            <View style={styles.heading}>
              <Text accessibilityRole="header" style={styles.title}>
                {creating ? 'Новая тема' : props.topic.text}
              </Text>
              <IconButton
                icon="close"
                label="Закрыть"
                disabled={busy}
                onPress={close}
              />
            </View>
            {creating && (
              <>
                <Text style={styles.topic}>Что отслеживать?</Text>
                <TextInput
                  accessibilityLabel="Что отслеживать?"
                  editable={!busy}
                  keyboardAppearance="dark"
                  multiline
                  value={text}
                  onChangeText={(value) => {
                    setText(value);
                    setError(undefined);
                  }}
                  style={styles.input}
                />
              </>
            )}
            <Text style={styles.topic}>Какие события показывать?</Text>
            <View accessibilityRole="radiogroup" style={styles.options}>
              {options.map(({ score, title, description }) => {
                const checked = score === (selected ?? currentOption.score);
                return (
                  <Pressable
                    key={score}
                    accessibilityRole="radio"
                    accessibilityState={{ checked, disabled: busy }}
                    disabled={busy}
                    onPress={() => {
                      setSelected(score);
                      setError(undefined);
                    }}
                    style={[styles.option, checked && styles.selectedOption]}
                  >
                    <View
                      style={[styles.radio, checked && styles.selectedRadio]}
                    >
                      {checked && <View style={styles.radioDot} />}
                    </View>
                    <View style={styles.optionText}>
                      <Text style={styles.topic}>{title}</Text>
                      <Text style={styles.label}>{description}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.notificationRow}>
              <Text style={[styles.topic, styles.notificationLabel]}>
                Включить уведомления
              </Text>
              <Switch
                accessibilityLabel="Включить уведомления"
                value={notificationsEnabled}
                disabled={busy}
                onValueChange={(enabled) => {
                  setNotificationsEnabled(enabled);
                  setError(undefined);
                }}
                trackColor={{ true: '#22c55e' }}
                ios_backgroundColor="#383838"
              />
            </View>
            {error && (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            )}
            <View style={styles.actions}>
              {!creating && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Удалить тему"
                  accessibilityState={{
                    busy: pending === 'delete',
                    disabled: busy,
                  }}
                  disabled={busy}
                  onPress={confirmDelete}
                  style={[styles.action, styles.delete]}
                >
                  {pending === 'delete' ? (
                    <ActivityIndicator color="#ff9a9a" />
                  ) : (
                    <Text style={[styles.saveLabel, styles.deleteLabel]}>
                      Удалить тему
                    </Text>
                  )}
                </Pressable>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={buttonTitle}
                accessibilityState={{
                  busy: pending === 'save',
                  disabled: busy,
                }}
                disabled={busy}
                onPress={save}
                style={styles.action}
              >
                {pending === 'save' ? (
                  <ActivityIndicator color="#22c55e" />
                ) : (
                  <Text style={styles.saveLabel}>{buttonTitle}</Text>
                )}
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
    backgroundColor: '#000a',
  },
  dialog: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 420,
    maxHeight: '85%',
    backgroundColor: '#1c1c1c',
    borderWidth: 1,
    borderColor: '#383838',
    borderRadius: 9,
  },
  content: { padding: 20, gap: 10 },
  heading: { flexDirection: 'row', alignItems: 'center' },
  title: {
    flex: 1,
    color: '#f5f5f5',
    fontFamily: fonts.bold,
    fontSize: fontSizes.section,
  },
  topic: {
    color: '#f5f5f5',
    fontFamily: fonts.medium,
    fontSize: fontSizes.body,
  },
  label: {
    color: '#c4c4c4',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
  },
  input: {
    minHeight: 72,
    maxHeight: 160,
    padding: 12,
    textAlignVertical: 'top',
    color: '#f5f5f5',
    backgroundColor: '#181818',
    borderWidth: 1,
    borderColor: '#383838',
    borderRadius: 7,
    fontFamily: fonts.regular,
    fontSize: fontSizes.body,
  },
  options: { gap: 8 },
  notificationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
  },
  notificationLabel: { flex: 1 },
  option: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    backgroundColor: '#181818',
    borderWidth: 1,
    borderColor: '#383838',
    borderRadius: 7,
  },
  selectedOption: { borderColor: '#22c55e' },
  optionText: { flex: 1, gap: 4 },
  radio: {
    width: 18,
    height: 18,
    marginTop: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#b3b3b3',
    borderRadius: 9,
  },
  selectedRadio: { borderColor: '#22c55e' },
  radioDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#22c55e',
  },
  error: {
    color: '#ff9a9a',
    fontFamily: fonts.regular,
    fontSize: fontSizes.label,
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  action: {
    minHeight: 44,
    minWidth: 110,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#262626',
    borderWidth: 1,
    borderColor: '#383838',
    borderRadius: 7,
  },
  saveLabel: {
    color: '#22c55e',
    fontFamily: fonts.semibold,
    fontSize: fontSizes.label,
  },
  delete: {
    marginRight: 'auto',
    backgroundColor: 'transparent',
    borderWidth: 0,
  },
  deleteLabel: { color: '#ff9a9a' },
});
