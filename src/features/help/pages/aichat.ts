import { aiChat } from '../../ai-chat/config.js';
import { type HelpPageContent, type HelpTopic, seconds } from '../page.js';

export const topic: HelpTopic = {
  emoji: '💬',
  label: 'AI chat',
  description: 'Mention the bot with a question for a short answer',
  summary: () => 'Mention me with a question and get a short answer',
  aliases: ['explain', 'ai', 'ask', 'chat'],
  page,
};

function page(): HelpPageContent {
  const hours = Math.round(aiChat.memory.ttlMs / 3_600_000);
  return {
    title: '# 💬 AI chat',
    body: [
      [
        '### Ask',
        `@-mention me with a question, e.g. \`@Tincazz how do I encrypt the $MFT from an NT AUTHORITY process?\`. Reply to any message and mention me (\`@Tincazz fact check this\`) and I read that message too, or use \`/explain message:<link or ID>\` (it translates or shortens first when needed). Reply to one of my answers to follow up without mentioning me again (or mention me again in the same channel within ${Math.round(aiChat.memory.followUpWindowMs / 60_000)} minutes): I keep the earlier questions and answers of that back-and-forth, up to about ${Math.round(aiChat.memory.maxTokens / 1000)}k tokens, for ${hours} hours. I can look at attached pictures, link previews and stickers, and read attached text or code files (\`@Tincazz what does this code do?\` with a \`.c\` file; never archives or documents). A sentence that starts with help (\`@Tincazz help me with this code\`) is a question; \`@Tincazz help\` is the help card. Buttons under an answer let you ask again (**Regenerate**) or for a **Shorter** one. Delete your question and I delete my answer; edit it within ${Math.round(aiChat.editWindowMs / 60_000)} minutes and I answer again. Staff set how I behave in their server. \`@everyone\`, role mentions and replies to other people don't count. A question is cut at ${aiChat.maxQuestionChars} characters.`,
      ].join('\n'),
      [
        '### Limits',
        `One question per ${seconds(aiChat.userCooldownMs)} seconds each, about ${aiChat.globalPerMinute} questions a minute across every server (a question held back gets a ${aiChat.heldReaction} instead of an answer), and a daily budget shared by all servers. When it runs out I say so once and stay quiet until the next UTC day. I remember each answer for ${hours} hours after it was posted, so older turns drop out of a conversation. Long or structured answers come as an embed, and an answer too long for that is attached as a file.`,
        `**Your question, the turns before it that I remember and any picture or file attached to it are sent to a third-party AI provider (the question and earlier turns are stored for ${hours} hours; pictures and file text are not)**, so keep private things out of it. If staff turned on reading recent messages, a question about the conversation ("summarize the last hour") also sends the last ${aiChat.channelContext.fetchLimit} messages of that channel to the provider (they are not stored). If staff turned on server lookups, I can look up members, roles, channels and coin stats, never warnings or bans; what I find goes to the provider too. When the operator enabled web search, questions that name a source or ask about something recent are searched first, and I can also search when I do not know something (my query may draw on the conversation); the results go to the model, the top result pages and links in your question are opened and read, and the search query is sent to our own search service, which asks public search engines. The model is uncensored: apart from one built-in rule (nothing sexual involving minors), how I behave is set by the server's staff. Answers come from an AI model and can be wrong. Do not rely on it for anything important.`,
      ].join('\n'),
      [
        '### Staff',
        'Off until a server turns it on, and only if the bot has an API key. Until then a mention gets a short reply saying so, which deletes itself.',
        '`/settings aichat set enabled:true` turns it on in every channel. `/settings aichat add channel:#ask` limits it to chosen channels (up to ' +
          aiChat.maxChannels +
          '), `remove` takes one off, and with none listed it answers everywhere. `/settings aichat bypass role:@role` lets that role ask in every channel (no role clears it). `/settings aichat prompt` opens a form for the instructions that shape how I answer in your server (persona, tone, topics; up to ' +
          aiChat.maxPromptChars +
          ' characters; send it empty to clear). `/settings aichat context enabled:true` lets questions about the conversation read the last few messages of the channel. `/settings aichat serverinfo enabled:true` lets me look up the server. `/settings show` (Games and community) lists it.',
        'I need View Channel, Send Messages (Send Messages in Threads in a thread) and Read Message History in a channel to answer there; without them I stay silent. Attach Files lets me send a very long answer as a file.',
      ].join('\n'),
    ],
  };
}
