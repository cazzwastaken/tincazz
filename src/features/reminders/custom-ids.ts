export type ReminderButton =
  | { kind: 'snooze'; id: number; preset: 0 | 1 | 2 }
  | { kind: 'stop'; id: number };

const prefix = 'rem';

export function encodeReminderButton(button: ReminderButton): string {
  return button.kind === 'snooze'
    ? `${prefix}:snooze:${button.id}:${button.preset}`
    : `${prefix}:stop:${button.id}`;
}

/** A row ID as the table makes them: a positive integer that fits SQLite and a safe number. */
function parseId(raw: string | undefined): number | null {
  if (raw === undefined || !/^[1-9]\d{0,15}$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

/** Null for anything this feature did not encode, so other handlers' IDs are ignored. */
export function decodeReminderButton(customId: string): ReminderButton | null {
  const parts = customId.split(':');
  if (parts[0] !== prefix) return null;
  const id = parseId(parts[2]);
  if (id === null) return null;
  if (parts[1] === 'stop' && parts.length === 3) return { kind: 'stop', id };
  if (parts[1] === 'snooze' && parts.length === 4) {
    const preset = parts[3];
    if (preset === '0' || preset === '1' || preset === '2') {
      return { kind: 'snooze', id, preset: Number(preset) as 0 | 1 | 2 };
    }
  }
  return null;
}
