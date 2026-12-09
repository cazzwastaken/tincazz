# honeypot: per-guild honeypot channel

The softban trigger with its in-memory guard (and the moderation per-member guard), the warning
card sync (debounced, re-posted when deleted), the store and copy.

## Discord notes

Ban Members is required (`/settings honeypot`), together with View Channel, Send Messages and
Manage Messages in the honeypot channel. It softbans with `deleteMessageSeconds: 3600` and cannot
ban members whose highest role is at or above the bot's. A ban with `deleteMessageSeconds` above 0
calls `markOwnBanPurge` first (see the root notes).
