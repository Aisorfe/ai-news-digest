export type NotificationHistory = {
  subject: string;
  userId: string;
  session: number;
  seen: string[];
};

export function parseNotificationHistory(
  text: string,
): NotificationHistory | undefined {
  const value: unknown = JSON.parse(text);
  if (
    !value ||
    typeof value !== 'object' ||
    !('subject' in value) ||
    typeof value.subject !== 'string' ||
    !('userId' in value) ||
    typeof value.userId !== 'string' ||
    !('session' in value) ||
    typeof value.session !== 'number' ||
    !('seen' in value) ||
    !Array.isArray(value.seen) ||
    !value.seen.every((id) => typeof id === 'string')
  )
    return undefined;
  return {
    subject: value.subject,
    userId: value.userId,
    session: value.session,
    seen: value.seen,
  };
}

export function collectNewEvents<T extends { id: string }>(
  known: ReadonlySet<string>,
  events: readonly T[],
): T[] {
  const seen = new Set(known);
  return events.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
