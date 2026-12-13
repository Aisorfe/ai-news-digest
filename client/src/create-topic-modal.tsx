import { Dialog } from './dialog';
import { useState } from 'react';
import { createTopic, type Topic } from './api';
import { useSession } from './session';

export function CreateTopicModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (topic: Topic) => void;
}) {
  const { apiFetch } = useSession();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(text: string) {
    if (saving) return;
    setSaving(true);
    setError(undefined);
    try {
      const topic = await createTopic(apiFetch, text);
      onCreated(topic);
    } catch (cause) {
      setError(
        cause instanceof TypeError
          ? 'Проверьте, что локальный API запущен.'
          : cause instanceof Error
            ? cause.message
            : 'Повторите попытку.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog title="Новая тема" busy={saving} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const text = String(
            new FormData(event.currentTarget).get('text') ?? '',
          ).trim();
          if (text) void submit(text);
          else setError('Опишите тему.');
        }}
      >
        <label className="dialog-field">
          Что отслеживать?
          <textarea name="text" autoFocus required rows={3} disabled={saving} />
        </label>
        {error && (
          <p className="ui-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onClose} disabled={saving}>
            Отмена
          </button>
          <button className="primary-button" disabled={saving}>
            {saving ? 'Добавляем…' : 'Добавить тему'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
