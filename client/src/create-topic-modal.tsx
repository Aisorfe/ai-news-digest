import { Dialog } from './dialog';
import { useState } from 'react';
import type { Topic } from './api';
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
      const create = () =>
        apiFetch('/users/me/topics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: text.trim() }),
        });
      let response = await create();
      if (response.status === 404) {
        const profile = await apiFetch('/users/me', { method: 'POST' });
        if (!profile.ok) throw new Error('Не удалось создать профиль.');
        response = await create();
      }
      if (!response.ok) {
        if (response.status === 422) {
          throw new Error(
            'Не удалось обработать эту тему. Попробуйте уточнить описание.',
          );
        }
        throw new Error(`API вернул ошибку HTTP ${response.status}.`);
      }
      const topic: Topic = await response.json();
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
