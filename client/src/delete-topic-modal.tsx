import { Dialog } from './dialog';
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
    <Dialog title="Удалить тему?" busy={deleting} onClose={onClose}>
      <p>Тема «{topic.text}» исчезнет из вашего списка и ленты.</p>
      {error && (
        <p className="ui-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" disabled={deleting} onClick={onClose}>
          Отмена
        </button>
        <button
          type="button"
          className="danger-button"
          disabled={deleting}
          onClick={() => void remove()}
        >
          {deleting ? 'Удаляем…' : 'Удалить'}
        </button>
      </div>
    </Dialog>
  );
}
