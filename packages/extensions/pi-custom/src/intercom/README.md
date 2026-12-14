# intercom: talking to other agent sessions on this machine

Entry: `index.ts`. One `intercom` tool and one inbox, with two kinds of peer:

- **pi sessions**, through a broker process on a Unix socket under
  `$PI_CODING_AGENT_DIR/intercom/` ([`broker/`](broker/README.md), ported from
  pi-intercom).
- **Claude Code sessions**, through Claude's own peer registry: this session
  appears in Claude's ListAgents, Claude's SendMessage reaches it, and the
  intercom tool reaches Claude sessions ([`claude/`](claude/README.md)).

Nothing is registered unless `intercom/config.json` exists; pi-nix's
`messaging` option writes it.

## The tool

`intercom` keeps pi-intercom's actions: `list`, `list-cwd`,
`send`, `ask` (blocks for the reply), `reply`, `pending`, `handover`, `cancel`,
`status`, and adds `complete` for cooperative peer completion and `grant` for
launch grants (below). `list` shows pi sessions and Claude Code sessions in separate
sections. A `to` is resolved by exact id, then by name across both lists, then
by id prefix; `pi:<name>` or `claude:<name>` picks one when both lists hold the
name, and a `uds:` address is always Claude's.

Pi peers in Rex advertise their session and block (pane) IDs in `list` and
`list-cwd`. `status` shows the current Pi session's location. A bounded,
read-only `rex whoami` lookup confirms the inherited block and any legacy
session ID, and adds the live session, window (tab) and host IDs. On current
Rex, which only sets `REX_BLOCK`, a failed lookup leaves the block visible in
local `status` but not the roster: the broker requires a session ID. These are
hints, not message addresses or proof of pane ownership.
Verify the location and occupant in Rex before any authorized terminal action.
Claude Code's peer registry does not report Rex locations. An older broker
still works but cannot relay other peers' Rex metadata; the new broker takes
over once the older one exits normally.

Claude Code peers take text only: attachments are inlined, and `cancel`,
`supersedes` and `retryOf` are refused. An `ask` to Claude resolves on the next
message from that session (Claude has no reply ids) and fails early if Claude
reports the message denied, refused, expired or dropped.

## Completion and graceful exit

`intercom({ action: "complete", to, message, requestCleanup: true, quit: "ask" })`
reports a contribution and offers a graceful quit in this peer's local UI.
`quit` defaults to `keep` except for a tracked worker reporting to its launcher;
that worker defaults to `auto`. `auto` requires the explicitly user-authorized,
one-shot `--peer-auto-exit` launch flag. Completion waits for transport delivery
and a clean, saved final reply before requesting native shutdown. New user or
custom messages, pending work, other tools, active `/goal`, `/btw` turns,
background tasks and unresolved peer asks prevent exit. A missing UI or declined
confirmation leaves it open.

The `pi-peer-completion-v1` context attachment carries the native Pi session ID,
quit policy and a cleanup request. It is a self-report, not an integration
verdict or user authorization. No Intercom action deletes a pane or worktree.
Rex removes a disposable command block when Pi itself exits. The flag is registered only
when Intercom is enabled.

## The inbox

Every inbound message, from either transport, is de-duplicated, matched to a
waiting `ask`, recorded as answerable, then held or shown:

- **Trigger policy** (`inboundTrigger`, `replies` by default): a message starts
  a turn only if it answers something this session sent. For pi peers that is
  a `replyTo`; for Claude peers, coming from a session this one messaged in the
  last hour. Anything else is shown and waits for the next turn.
- **Holding**: during compaction, while a session with no one at the keyboard
  is busy, and under `busyDelivery: "human-first"`, messages wait and are
  delivered when it is safe.
- **Replies are explicit.** Nothing is ever sent on the model's behalf; it
  answers with `reply` or `send`. If the original ask closed but the broker
  still knows both sides of it, a late reply arrives as a regular message.
  It does not satisfy another ask or wake a session set to `replies`.

Incoming and outgoing messages use the same two-row card in the transcript and `/chat`. The header shows the direction and peer; expand the preview to read the whole message. Clicking the card never sends a reply.

## Commands

- `/intercom` (alt+j): pick a session and write it a message.
- `/handover [target] [next task]`: summarise this session with the current
  model, edit the summary, send it.
- `/intercom-id`: put a snippet addressing this session into the editor.
- `/child-list`: inspect this parent's recorded local child IDs and Rex blocks.

## Disposable desktop workers

Ask Pi for a worker. It calls `intercom({action: "spawn", cwd})` and sends the
assignment to the returned full Pi ID. With a launch grant (below) it passes
`grant` too, so the worker can act on the parent's follow-ups within that scope. No slash command is needed. This is
ordinary Pi in an unfocused Rex split, not a fork of your transcript or ledger.
A successful `complete` to the original parent defaults to graceful exit after
settlement. New work, an inspected (focused) pane or unknown focus keeps it
open. Use `quit: "keep"` for failures or to leave evidence on screen.

Ask the parent to stop the worker: `intercom({action: "stop", to: childId})`.
The launcher pins the child PID reported by Rex and the live broker epoch. Only
the launching parent holds the in-memory signing key; a fresh signed control
is scoped to that child session, block, PID and epoch. The child aborts its own
work and shuts down natively. The parent checks endpoint departure and actual
block disappearance; a delivery receipt alone is not confirmation. No action
calls `block.close`, sends terminal input or approves permissions.

After reconnect or restart the parent can still report a missing pane once,
without a watcher, but cannot adopt a replacement endpoint or recover a signing
key from transcript data. If startup times out, inspect Rex before retrying.
Run `bun tests/intercom/desktop-child-smoke.ts` with Rex and the Pi SDK installed
to exercise both shutdown paths on a private Unix socket with a local test provider.
`tests/intercom/desktop-child-grant-smoke.ts` does the same for a spawn under a
launch grant.

## Session identity

Ordinary Pi peers use the native session header id by default, making terminal
session metadata match the Intercom roster. `PI_INTERCOM_SESSION_ID` exposes the
active Intercom id; an explicit `PI_INTERCOM_STABLE_ID` or `stableId` config can
still override it. Unnamed sessions appear as `pi-<first 18 id characters>`.
Names and abbreviated list ids are conveniences; the full roster id identifies
the session.

There is no child-plugin identity claim, result/control relay or supervisor
channel. A peer is an independent session, not a managed child. Each session owns
its permissions, and peer-authored messages remain untrusted input, with the one
exception below.

## Launch grants

A parent launching a child Pi for an operator-authorized task records the
scope once, so the operator is not asked again for each follow-up
([`delegation.ts`](delegation.ts)):

1. `intercom({ action: "grant", message: task, paths, access })` records the
   scope the operator stated in the parent's conversation, without a dialog,
   writes a 0600 grant file under `intercom/grants/`, and returns `launchArgs`
   (`--peer-grant <id>`).
2. The child is launched with `intercom({ action: "spawn", grant })`, which
   adds the flag to the Rex split and waits briefly for the claim, or as
   ordinary `pi` with the flag through any other launcher. At its first
   session start it claims the file by renaming it away: one claimer, within
   15 minutes. It then sends the parent a claim proof, and the parent learns
   the child's id without a rendezvous token.
3. `send`, `ask` or `reply` with `grant` and `paths` signs a follow-up with the
   grant's secret, which now lives only in the two processes. The parent
   refuses paths or access beyond the grant.
4. The child puts a `Delegation check:` line first, above the sender header. It
   is verified only when the broker-stamped sender is the parent's session id
   and the proof matches this message, recipient and grant. Lines that imitate
   it in peer text, names or attachments are defused. A verified message can
   start a turn under `replies`.
5. Widening is `grant` with `grant: <id>`: one operator confirmation in the
   parent, then a signed amendment to the child. A declined widening is not
   asked again.

Missing scope, an unclaimed or already-claimed grant, a restarted or replaced
session on either side, or a later session reusing a name or id all fail
closed: the message is an ordinary peer message. A grant records intent and
grants no tool permission; the child's checks, denials and approvals are
unchanged. Claude Code peers cannot carry grants. Paths are compared
lexically, not through symlinks. Like the rest of the channel, this does not
defend against another process running as the same user that reads the
grant file before the child claims it.

## Config

`$PI_CODING_AGENT_DIR/intercom/config.json`, read once at load:

| Key | Default | Meaning |
|---|---|---|
| `enabled` | true (when the file exists) | Off without the file |
| `brokerCommand`, `brokerArgs` | this process's runtime, `[]` | How the broker is started |
| `inboundTrigger` | `replies` | `always`, `replies` or `never` |
| `busyDelivery` | `steer` | Or `human-first` |
| `confirmSend` | false | Ask before non-reply sends |
| `replyHint` | true | Show the reply call under asks |
| `status`, `stableId` | — | Status suffix; fixed id (avoid in a shared file) |
| `claude.enabled` | true | Join Claude Code's peer list |
| `claude.fromMode` | `prompting` | Mode asserted to Claude; a session in another mode holds our messages for approval |

A malformed file turns intercom off and says why once, instead of failing the
extension. `PI_INTERCOM_ASK_TIMEOUT_MS` sets how long an `ask` waits.

## Tracked children (isolated controller only)

`tracked-child.ts` is a controller library, not an Intercom action. Construct one
`TrackedChildren` per single-writer, worker-inaccessible SQLite database. Its
`ChildOwner` launches the normal worker and returns identity from the launcher,
not environment variables, a roster entry or peer text. Do not start a worker
with management capabilities enabled until its registration is committed. If
reservation, registration or arming fails, the tracker calls `release(parent,
generation)` even when the placement is invalid. The owner must revoke its own
reservation and confirm cleanup or throw; never adopt a block by its name. There is no default owner for ordinary Rex.

The controller binds `settle` and `selfClose` to the authenticated process
channel; the `Attempt` object is an identifier, **not a credential**. Settle
with an immutable delivery reference before accepting self-close. The owner
must confirm delivery of that reference and compare-and-close only the still
owned block. A separate occupant lookup followed by unconditional close is
not safe. Unknown focus, inspection or new work vetoes self-close. If the
adapter cannot enforce these conditions, return false and leave the pane open.
`stop` requires the authenticated parent and confirmed process cleanup. Closing
a pane manually says nothing about the process or a pending human review.

Install `registerTrackedChildReconciliation(pi, children)` in the trusted parent
or call `reconcile(parent)` on controller resume. Inventory is the complete
`session.list_blocks` result from the live parent on the registered Rex server.
No watcher runs. A missing parent or failed lookup consumes nothing. Only a
matching close receipt establishes the cause; after a crash in the gap between
Rex closure and receipt persistence, report `worker_pane_closed`. Durable
`history(parent)` survives loss of the hook's transient notice. Never relaunch
work on reconnect.

For `destination: "local"`, use the child's normal interactive Pi. For
`"parent"`, launch managed RPC and call `registerTrackedParentReview` from
pi-permissions' `src/remote-review.ts` in the trusted child companion. Pass
only the launcher-bound attempt and the isolated, authenticated human adapter;
its `isLive` must invalidate on stop, lost ownership or pane closure, and its
`select` must resolve the original question at most once. Dispose it on
cancellation. If registration fails, do not arm managed review. The native
child retains eligibility, original choices and ledger; tracked reviews get
one 300-second deadline. Intercom messages are never candidate answers.

## Files

| File | Role |
|---|---|
| `index.ts` | Registration, commands, message renderer |
| `runtime.ts` | Lifecycle, both transports, inbox, tool actions |
| `completion.ts` | Completion reports and consented, idle-only graceful exit |
| `delegation.ts` | Launch grants: grant files, claim, proofs, scope and the delegation check |
| `tool.ts` | The tool schema and dispatch |
| `peers.ts` | Rosters, target resolution, list text (pure) |
| `reply-tracker.ts` | Which asks are owed an answer (pure) |
| `handover.ts` | Handover summaries |
| `render.ts` | The message box |
| `config.ts` | The config file |
| `broker/` | pi↔pi transport |
| `claude/` | pi↔Claude Code transport |

On Pi 1.4, an idle wake uses the native custom-message turn lifecycle, not an
extra user prompt. Queued broker mail keeps the broker alive while all sessions
are disconnected, until delivery or the existing 24-hour expiry. Mail is still
in memory and does not survive a broker crash or reboot.
