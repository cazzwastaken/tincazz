# Moderation live test checklist

Use a private server, a separate Discord application, and disposable accounts, channels and roles.
Enable **Message Content** and **Server Members** intents. Set `DEV_GUILD_ID` so slash commands
register in the test server. Do not run destructive drills against production members or channels.

- [ ] **Setup and access.** Open `/setup` as a member without Manage Server, then as an admin.
      Walk through the card. Set all routes to a staff-only channel and then set distinct routes.
      Change message logging modes. Reopen the card and compare its state with `/settings show`.
      Remove a bot permission and check that the card names what it blocks. Revoke the caller's Manage
      Server with the card open and verify that its next action cannot make a change.
- [ ] **Cases and logs.** Try warning, timeout, reversal and lock/unlock with real roles. Check
      that staff cannot act on a peer or superior. Open `/case`, both directions of `/history`
      and the **Mod history** user menu. Repeat those checks with `?case` and `?history`: the card
      should arrive by DM and no note or history text should appear in the channel. Try both purge buttons and repeat a confirmation; only one
      case and one delete request should result. Revoke Manage Messages before confirming another
      purge and verify that no messages are deleted. Move the mod log to a wider channel with
      test-only data, and verify that restricted message and AutoMod events are not copied there.
- [ ] **Corrected reasons.** Ban a test account, run `/edit-case` on the ban and check that Discord's
      ban list keeps the original reason. Appeal the ban and accept it: the card shows the new reason
      and the unban goes through. As another moderator without Manage Server, the edit is refused.
- [ ] **Join and leave log.** Turn on `/settings logs joins`. Join and leave with a test account, then
      kick it with `/kick`, then in Discord's own menu: each removal has one card, and only the
      voluntary leave has a leave card.
- [ ] **Ban wipe and AutoMod.** Ban with `delete-hours` using cached and uncached messages. Compare
      Discord's audit and delete events to the mod log: check for duplicate bot-generated cards and
      confirm a later unrelated deletion is logged normally. Trigger a real AutoMod timeout. Compare
      the audit entry type and delivery order to the AutoMod execution event. If both signals create
      cards for the same timeout, record the order before relying on the logs. Discord documents
      [45 days of audit retention](https://discord.com/developers/docs/resources/audit-log), not a
      guarantee that gateway events arrive in the same order.
- [ ] **Timed bans and escalation.** Compare the ban reason returned by Discord with the audit
      reason sent by Tincazz, including a reason with punctuation or emoji. Restart before expiry and
      verify one unban. Lift and replace a separate ban outside Tincazz; the original expiry must not
      lift the replacement. Temporarily remove View Audit Log or Ban Members and check status and log
      feedback. Trigger a warning rule at its exact threshold; check hierarchy refusal, one combined
      DM and that warning reversal changes the active count.
- [ ] **Join gate and appeals.** Test accounts above and below the minimum age, both `block` and
      `kick`, and Membership Screening. Move or delete the Verify panel, and add a forbidden permission
      to the verification role. Only the current panel should grant a safe role. Check a real ban DM:
      open and submit its appeal, deny with and without a reason, and accept a separate appeal. Test
      lost staff permissions, another user's attempt, and a replacement ban. Delete the appeal card
      and exercise recovery before deciding. Verify that the gate refuses a channel with appeal
      cards even after moving the appeals destination. Decision details must not go to a channel
      newly opened to `@everyone`.
- [ ] **Anti-nuke.** Drill in `mode:alert` first, then in `quarantine`. Check that trusted users and
      bots still trigger alerts but are not quarantined. Test role restore, by the owner and by a
      quarantined highest-role administrator on themselves (`?antinuke restore` once they lost
      Administrator), regrant a held-back role,
      and separately reduce the bot's hierarchy or permissions. Inspect the mod log, status and owner
      DM. Remove the bot from the test guild to check the best-effort departure DM. A Discord outage
      must not be reported as removal. At the default **5 actions in 60 seconds**, a non-owner admin
      responding to a raid can also be quarantined. Check role-removal rate limits during the drill.
- [ ] **Raid tools.** Run `/raid pause duration:10m` and try to join with an invite from an outside
      account; compare **Server Settings** with `/raid status`. Pause only DMs, then check that the
      invite pause kept its end. Pause invites in Server Settings too, run `/raid resume`, and check
      that `status` still shows that one. Then run `/raid ban` on disposable accounts: one in the
      server, one that left, one already banned, one with a role above yours, a repeat and a typo.
      Compare the prompt with the result, `/history` of each user, Discord's audit log and the single
      mod log card. No one should get a DM. Use `delete-hours` and check that the wiped messages are
      not logged. Move a target's role above yours between the prompt and Confirm: they must be
      skipped. With anti-nuke on at 5 actions, a list of 4 should pass and a list of 5 be refused; the
      owner has no limit. If a list where Discord can ban nobody can be produced, note the HTTP status
      of error 500000: with a 4xx the cases read **failed**, with a 5xx **unconfirmed**.
- [ ] **Honeypot.** Set a honeypot with `/settings honeypot set` and post in it as a plain member:
      check the DM, the softban (their last hour of messages gone, then unbanned) and the
      **Honeypot kick** card. Have a member run a command of an app installed only on their
      account in the channel: the member is softbanned, the app's message is deleted and the card
      names the app. Have another member press a button on someone else's user-installed app message
      in the honeypot: the press is ignored (no softban, no card). Repeat with a server-installed bot and with an app installed both ways: both
      replies are ignored. Rename the channel twice in Discord, then run `/settings honeypot
      rename` within 10 minutes: the reply ("Discord is limiting renames") comes at once, with no
      hang. After 10 minutes, rename it with emoji, accents and capitals in `name:` and compare the
      name Discord saved with the reply and the config log card (`parseChannelName` lowercases and
      turns spaces into dashes; Discord may change more). Turn `rotate` on, restart the bot and
      check that the next hourly run renames once, at the expected time. Check that the card's kick
      count and "last" time update a few seconds after a catch, once for a burst. If a 5xx on the
      fetch of the member behind a user-installed app's reply can be simulated, check that the bot
      only deletes the message and posts **Honeypot failed** rather than softbanning. Details:
      [Honeypot](honeypot.md).
- [ ] **Dyno import.** Use a private Dyno log with test cases in the actual embed format. Preview
      and compare the count to the messages, then save and rerun the same batch. Confirm no duplicates,
      DMs, bans, appeal buttons, active warnings or timers result. Check case and history visibility
      with and without read access to the source. Review unrecognised formats before removing Dyno.

[Return to the moderation handover guide](moderation.md#replacing-a-moderation-bot).
