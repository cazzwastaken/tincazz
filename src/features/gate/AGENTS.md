# gate: the join gate

Settings live in `guild_settings` columns (`store.ts`). Role and channel checks, the Verify panel
(kept posted with `ui/card-sync.ts`), the stateless `gate:verify` button logic, account age, the
age kick on join (automatic `gate:<user>:<joined at>` cases, one at a time per server, a DM cap
and a burst summary card) and the `/settings gate` handlers (`settings-command.ts`, kept out of
`index.ts` and `commands/`).

## Where to change things

`config.ts` (limits, burst window, DM cap, `gateRoleForbiddenPermissions`, the stricter role
mask), `checks.ts` (role, channel overwrite and channel rules, `gateRoleTaken` for the features
that refuse its role), `verify.ts` (the button), `kick.ts` (age kicks), `settings-command.ts` for
`/settings gate`, then `test/gate-*.test.ts`, the `/help` protection page,
`docs/moderation.md#join-gate`.

## Discord notes

- View Channel and Send Messages in the panel's channel, Manage Roles for the role, Kick Members
  for the age kick.
- Its role can never be an auto-role, always-role, the jackpot role or on a role panel (each side
  refuses the other; role panels reuse `gateRoleAssignProblem` and `gateOverwriteProblem`), and `/settings gate` needs Manage Server and Manage Roles (and Kick Members to turn the
  age kick on).
- Channel permissions stay the admin's job.
- The age kick DM names the server as `src/features/ui/AGENTS.md` says: never a raw name.
- Successful verifications are not logged; age kicks are automatic cases, the first few per minute
  with a card and the rest in one `gate_kicks` summary.
