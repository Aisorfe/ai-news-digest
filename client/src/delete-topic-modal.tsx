import { Alert, Modal } from 'antd';
import { useState } from 'react';
import type { Topic } from './api';
import { useSession } from './session';

export function DeleteTopicModal({
  topic,
  onClose,
  onDeleted,
}: {
  topic: Topic;
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const { apiFetch } = useSession();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();

  async function remove() {
    if (deleting) return;
    setDeleting(true);
    setError(undefined);
    try {
      const response = await apiFetch(
        `/users/me/topics/${encodeURIComponent(topic.id)}`,
        { method: 'DELETE' },
      );
      if (!response.ok)
        throw new Error(`API вернул ошибку HTTP ${response.status}.`);
      onDeleted(topic.id);
    } catch (cause) {
      setError(
        cause instanceof TypeError
          ? 'Проверьте, что локальный API запущен.'
          : cause instanceof Error
            ? cause.message
            : 'Повторите попытку.',
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Modal
      open
      title="Удалить тему?"
      okText="Удалить"
      cancelText="Отмена"
      okButtonProps={{ danger: true }}
      cancelButtonProps={{ disabled: deleting }}
      confirmLoading={deleting}
      closable={!deleting}
      keyboard={!deleting}
      mask={{ closable: !deleting }}
      onOk={() => void remove()}
      onCancel={() => {
        if (!deleting) onClose();
      }}
    >
      <p>Тема «{topic.text}» исчезнет из вашего списка и ленты.</p>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}
