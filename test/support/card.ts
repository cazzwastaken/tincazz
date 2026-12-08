import { ComponentType } from 'discord.js';

interface CardComponent {
  type?: number;
  content?: string;
  components?: CardComponent[];
  custom_id?: string;
  disabled?: boolean;
}

/** The JSON of a card component, whether it is a builder or already-built data. */
function plain(component: unknown): CardComponent {
  const builder = component as { toJSON?: () => CardComponent };
  return typeof builder.toJSON === 'function' ? builder.toJSON() : (component as CardComponent);
}

/**
 * The text a payload shows: its content, plus the text of every text display on its cards.
 */
export function cardText(payload: unknown): string {
  const { content, components } = (payload ?? {}) as {
    content?: string | null;
    components?: readonly unknown[];
  };
  const texts: string[] = [];
  const walk = (component: CardComponent) => {
    if (component.type === ComponentType.TextDisplay && typeof component.content === 'string') {
      texts.push(component.content);
    }
    for (const child of component.components ?? []) walk(child);
  };
  for (const component of components ?? []) walk(plain(component));
  if (content) texts.unshift(content);
  return texts.join('\n');
}

/** The custom IDs of the buttons a payload carries, enabled ones only. */
export function cardButtons(payload: unknown): string[] {
  const { components } = (payload ?? {}) as { components?: readonly unknown[] };
  const ids: string[] = [];
  const walk = (component: CardComponent) => {
    if (component.type === ComponentType.Button && component.custom_id && !component.disabled) {
      ids.push(component.custom_id);
    }
    for (const child of component.components ?? []) walk(child);
  };
  for (const component of components ?? []) walk(plain(component));
  return ids;
}
