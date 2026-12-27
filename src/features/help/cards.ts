import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { accents } from '../ui/index.js';
import { encodeHelpMenuId, encodeHelpPageId } from './custom-ids.js';
import { home } from './pages/home.js';
import { type HelpPage, helpTopics, topicPages } from './topics.js';

/**
 * One page of `/help`: a title and sections, a topic menu with the current page marked and, on
 * every page but home, a Home button. The text of each page is in `pages/`.
 */
export function helpPage(page: HelpPage, prefix: string, ownerId: string): ContainerBuilder {
  const { title, body } = page === 'home' ? home(prefix) : helpTopics[page].page(prefix);
  const container = new ContainerBuilder()
    .setAccentColor(accents.brand)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(title))
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );
  body.forEach((text, index) => {
    if (index > 0 && page === 'home' && index < body.length - 1) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small),
      );
    }
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  });
  const select = new StringSelectMenuBuilder()
    .setCustomId(encodeHelpMenuId(ownerId))
    .setPlaceholder('Jump to a topic')
    .addOptions(
      topicPages.map((value) => ({
        label: helpTopics[value].label,
        description: helpTopics[value].description,
        emoji: helpTopics[value].emoji,
        value,
        default: value === page,
      })),
    );
  container
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    )
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  if (page !== 'home') {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeHelpPageId('home', ownerId))
          .setLabel('Home')
          .setEmoji('🏠')
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }
  return container;
}
