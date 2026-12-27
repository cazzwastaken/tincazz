import type { HelpPageContent } from '../page.js';
import { helpTopics, topicPages } from '../topics.js';

/** The first page of `/help`: one summary per topic, in the registry's order. */
export function home(prefix: string): HelpPageContent {
  return {
    title: '# 📖 Tincazz help',
    body: [
      `Pick a topic below to dive in. Prefix commands use \`${prefix}\`, and every game also works as a slash command.\nGames, coins and server tools need Tincazz added to the server. Images, \`/ship\`, \`/act\`, \`/remind\`, \`/privacy\`, \`/help\` and \`/ping\` also work as a user app.`,
      ...topicPages.map(
        (page) =>
          `### ${helpTopics[page].emoji} ${helpTopics[page].label}\n${helpTopics[page].summary(prefix)}`,
      ),
      `-# Also: \`/ping\`, \`/help\`, \`/remind\` (personal reminders, also \`${prefix}remind\`), \`/privacy export\` (privately sends you a file with what I store about you, in every server). Members: \`/ticket\` (close or handle the ticket you are in). Admins: \`/setup\` (private guided setup), \`/tickets\` (support ticket panels), \`/settings\` (prefix, log channels, auto-roles, always-roles, jackpot role, game channels, AI chat, honeypot, join gate, Hall of Fame), \`/role\` (Manage Roles) and \`/eco\`.`,
    ],
  };
}
