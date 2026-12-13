import { useEffect, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ApiFetch } from '../../client/src/api';
import { getWorkerStatus } from '../../client/src/worker-status';
import { fonts, fontSizes, IconButton } from './feed-ui';

export function WorkerStatus({
  apiFetch,
  onClose,
}: {
  apiFetch: ApiFetch;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void getWorkerStatus(apiFetch, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setStatus(value);
      },
      () => {
        if (!controller.signal.aborted) setError(true);
      },
    );
    return () => controller.abort();
  }, [apiFetch]);

  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.dialog}>
          <View style={styles.heading}>
            <Text accessibilityRole="header" style={styles.title}>
              Диагностика воркера
            </Text>
            <IconButton icon="close" label="Закрыть" onPress={onClose} />
          </View>
          {status ? (
            <ScrollView style={styles.code}>
              <Text style={styles.codeText}>{status}</Text>
            </ScrollView>
          ) : (
            <Text style={error ? styles.error : styles.text}>
              {error ? 'Не удалось загрузить состояние воркера' : 'Загрузка…'}
            </Text>
          )}
        </View>
      </View>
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
    backgroundColor: '#1c1c1c',
    borderWidth: 1,
    borderColor: '#383838',
    borderRadius: 9,
    padding: 20,
    maxHeight: '85%',
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  title: {
    color: '#f5f5f5',
    fontFamily: fonts.bold,
    fontSize: fontSizes.section,
    flexShrink: 1,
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
  },
  code: { backgroundColor: '#f6f8fa', padding: 12, borderRadius: 8 },
  codeText: {
    color: '#24292f',
    fontFamily: 'Menlo',
    fontSize: fontSizes.caption,
    lineHeight: 20,
  },
});
