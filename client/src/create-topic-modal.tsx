import { Alert, Form, Input, Modal } from 'antd';
import { useState } from 'react';
import type { Topic } from './api';
import { useSession } from './session';

type TopicInput = { text: string };

export function CreateTopicModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (topic: Topic) => void;
}) {
  const { apiFetch } = useSession();
  const [form] = Form.useForm<TopicInput>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function submit({ text }: TopicInput) {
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
    <Modal
      title="Новая тема"
      open={open}
      destroyOnHidden
      okText="Добавить тему"
      cancelText="Отмена"
      confirmLoading={saving}
      closable={!saving}
      keyboard={!saving}
      mask={{ closable: !saving }}
      cancelButtonProps={{ disabled: saving }}
      onOk={() => form.submit()}
      onCancel={() => {
        if (saving) return;
        setError(undefined);
        onClose();
      }}
    >
      <Form
        form={form}
        layout="vertical"
        preserve={false}
        disabled={saving}
        onFinish={submit}
      >
        <Form.Item
          name="text"
          label="Что отслеживать?"
          rules={[
            { required: true, whitespace: true, message: 'Опишите тему.' },
          ]}
        >
          <Input.TextArea autoFocus rows={3} />
        </Form.Item>
        {error && <Alert type="error" showIcon title={error} />}
      </Form>
    </Modal>
  );
}
