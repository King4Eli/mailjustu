# HTTP API

Everything is under `/api`, as JSON unless noted. Auth is the `mj_session`
cookie set by `POST /api/auth/login`. Every non-GET request must send
`X-Requested-With: mailjustu`. Errors look like `{ "error": "message" }`
with a matching status (400 validation, 401 not signed in, 403 not
allowed, 404, 409 conflict/limit, 429 throttled, 502 Sieve failure, 503
backend down).

Routes live in `app/src/server/routes/`. The API tests in `app/tests/api/`
show request and response shapes.

## Auth (`routes/auth.ts`)

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| POST | `/auth/login` | `{ email, password }` | → `{ email, role, domain }` + cookie. Throttled per mailbox and per IP |
| POST | `/auth/logout` | | Ends the session server-side |
| GET | `/auth/me` | | → `{ email, role, domain }`, 401 if signed out |
| POST | `/auth/password` | `{ currentPassword, newPassword }` | Signs out other sessions |
| GET | `/ping` | | Public: `{ version, hostname }` |

`role` is `user`, `domain` (domain admin) or `super`.

## Mail (any signed-in mailbox)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/mail/folders` | `{ folders: [{ path, name, specialUse, unseen, messages }] }` |
| POST/DELETE | `/mail/folders` | `{ name }` / `{ path }`. Folder limit; only empty, non-system folders can be deleted |
| GET | `/mail/messages?folder=&before=` | A page, newest first; `nextBefore` is the cursor |
| GET | `/mail/messages?folder=&q=` | Server-side search |
| DELETE | `/mail/messages?folder=` | Empty Trash or Junk only |
| GET | `/mail/messages/:uid?folder=&images=1` | Detail, marks read. `html` is sanitized; remote images are stripped unless `images=1` (`remoteContentBlocked`) |
| PATCH | `/mail/messages/:uid?folder=` | `{ flag: "read"\|"starred", value }` |
| DELETE | `/mail/messages/:uid?folder=` | To Trash (deletes if already in Trash) |
| POST | `/mail/messages/:uid/move?folder=` | `{ to }`: special-use name (`Archive`, `Trash`, `Junk`, `Inbox`) or a folder path. To/from Junk trains the spam filter |
| GET | `/mail/messages/:uid/attachments/:index?folder=` | Download (always `application/octet-stream`) |
| POST | `/mail/send` | multipart: `to, cc, bcc, subject, body, html, from, inReplyTo, references, attachments[]` |
| POST | `/mail/scheduled-sends` | Same as send, plus `delaySeconds` (0–300, Undo Send) or `sendAt` (ISO) |
| GET/DELETE | `/mail/scheduled-sends[/:id]` | List pending; cancel |
| POST | `/mail/drafts` | multipart like send, plus `draftUid`/`draftFolder` to replace a draft |
| DELETE | `/mail/drafts/:uid` | |
| GET/POST/DELETE | `/mail/aliases[/:id]` | `{ alias }`. Own domain only, per-mailbox limit |
| GET/POST/PATCH/DELETE | `/mail/filters[/:id]` | `{ name, field, matchType, value, action, actionFolder?, enabled? }`. Each change reinstalls the Sieve script |
| GET/PUT | `/mail/settings` | `{ signature }` |
| GET | `/mail/usage` | `{ usedBytes, quotaMb }` |

`from` must be the mailbox itself or one of its aliases (403 otherwise).

## Admin

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/admin/domains` | domain admin (own domain), super | With `dnsRecords` and limit `defaults` |
| POST | `/admin/domains` | super | `{ name, maxMailboxes?, maxAliasesPerMailbox?, quotaMb? }`, creates a DKIM key |
| PATCH/DELETE | `/admin/domains/:id` | super | |
| GET/POST | `/admin/mailboxes` | domain admin (own domain), super | POST `{ email, password, role? }`. Only super may create admins |
| PATCH | `/admin/mailboxes/:id` | domain admin, super | `{ password?, active?, role? (super), quotaMb? (super) }` |
| DELETE | `/admin/mailboxes/:id` | domain admin, super | Not yourself |
| GET | `/admin/health` | super | TCP checks plus worker/mailctl heartbeats |
| GET | `/admin/stats` | super | Counts and rspamd stats |
| GET | `/admin/services` | super | Optional services with status, `controllerOnline` |
| PUT | `/admin/services/:name` | super | `{ enabled }`; `mailctl` applies it |
| GET | `/admin/settings` | super | Every setting: label, group, limits and current `value` |
| PUT | `/admin/settings` | super | `{ values: { name: value } }`. All validated before any is saved |
