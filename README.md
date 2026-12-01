# pi-nix

A Nix flake for [pi](https://github.com/earendil-works/pi), the terminal coding
agent. It forks [lukasl-dev/pi.nix](https://github.com/lukasl-dev/pi.nix) and
extends it for the agent stack described in
`agent-skills/docs/plans/2026-08-18-pi-nix-agent-stack-design.md`.

Upstream provides the packages, the NixOS/Home Manager modules, the jail.nix
sandbox wiring, and `lib.mkCodingAgent`. This fork adds:

| Addition | What it is |
| --- | --- |
| `systemPrompt` | `--system-prompt`, which *replaces* pi's default prompt. Upstream's `rules` only appends. |
| Runtime selection | The modules use Bun by default. Set `runtime = "bolt"` to compile Pi with your pinned extensions. |
| `packages.ext-*` | Ecosystem extensions, fully pinned and built from npm tarballs with `bun2nix`. |
| `extensionPackages` | Enable a pinned extension by listing its derivation; entrypoints, skills, prompts, and settings follow from its `passthru`. |
| `statusline` | Wires the [agent-statusline](https://github.com/joegoldin/agent-statusline) pi extension and its config JSON. |
| Fullscreen selection | Copying text and Markdown removes display-only wrapping and padding, while preserving genuine spaces and explicit line breaks. |
| Fullscreen navigation | A top-edge “Jump to previous user message” button when scrolled away from the bottom and an earlier user message is above the viewport. Uses prompt markers, preserves scroll position during streaming, and leaves the bottom jump-to-latest button intact. |
| `lib/` | `mkPiSkill` / `mkPiPromptTemplate` / `mkPiPlugin`, the builders `agent-skills` imports as `piLib`. |
| `nix run .#update` | Bumps `VERSION.json` *and* every extension pin in `extensions.json`. |

See [docs/REBASING.md](docs/REBASING.md) before pulling upstream.

## Platforms

The flake supports Linux and macOS on the following architectures:

| System | Nixpkgs source | Support |
| --- | --- | --- |
| `aarch64-darwin` | `nixos-unstable` | Current |
| `aarch64-linux` | `nixos-unstable` | Current |
| `x86_64-linux` | `nixos-unstable` | Current |

Intel macOS (`x86_64-darwin`) is not supported. Nixpkgs 26.11 dropped that
platform; Apple Silicon macOS remains supported.

Consumers may make the `nixpkgs` input follow their own current Nixpkgs:

```nix
inputs.pi.inputs.nixpkgs.follows = "nixpkgs";
```

## Quick start

```bash
nix run github:joegoldin/pi-nix --accept-flake-config
```

That runs the npm build. For the standalone Bun build, use `nix run
github:joegoldin/pi-nix#coding-agent-bun`. Neither command loads your Nix module configuration.

## Pi-Bolt

To use [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt) with an existing Pi profile, set:

```nix
programs.pi.coding-agent.runtime = "bolt";
```

Keep your existing extension and sandbox settings. The module changes the
executable inside the `pi` launcher. The launcher still writes your configuration
and applies the Linux jail or macOS Seatbelt profile when enabled. If you set
`package` explicitly, remove that override to let `runtime` select the executable.

[VERSION.json](VERSION.json) pins Bolt 1.4.9 and its matching Pi 1.10.0. We build
the SDK and the native executable from the same patched source so an extension
can use the same Pi APIs in either runtime. The signed Bolt kit supplies the
compiler settings and training profile. Nix compiles the extensions selected by
your profile from their store paths and checks that they load without fallback.
A project-local extension isn’t compiled into that binary.

`coding-agent-bolt` is the base package. For the executable with your extensions,
build the module’s `boltCandidate`; to test what you’ll actually run, build its
`installedPackage`. See [the build and test notes](docs/pi-bolt.md) for the
difference between a factory-load check and a native RPC test.

## Using fullscreen Pi

With `custom.enable`, press `?` at an empty prompt for shortcuts and `V` in
the guide for the visual key. Use `/jobs` to inspect a background job’s log
without rerunning it, or `/result` to jump to the latest saved Result.
A Shell box grows as output arrives. Ordinary reply text streams without a
box; only a reply marked as a Result gets the Result outline. See the
[interface guide](docs/INTERFACE.md) for panel colors, verdicts, and controls.

Click a `file:///` link in fullscreen Pi to open the file or folder on Pi’s
machine. In Rune, use a plain click: Ctrl-click is handled by Rune and does
not open local file links. On Linux, Pi uses `xdg-open`.
If an interactive terminal has no display variables (for example, a Rex pane
created before desktop login), Pi recovers only display, Xauthority and desktop
session variables from your systemd user manager. Both Pi’s opener and shell
commands get those variables. Pi leaves an existing display environment alone
and does not recover desktop variables in print, JSON, RPC or non-terminal runs.

## Binary cache

Upstream's cachix config is retained. Add both substituters, or pass
`--accept-flake-config`:

```nix
nix.settings = {
  extra-substituters = [
    "https://pi.cachix.org"
    "https://nix-community.cachix.org"
  ];
  extra-trusted-public-keys = [
    "pi.cachix.org-1:lGeoGJaZ5ZDabuRzkcD5EBTNnDM4HJ1vqeOxlWk1Flk="
    "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
  ];
};
```

## Home Manager

```nix
{ inputs, pkgs, ... }:
{
  imports = [ inputs.pi-nix.homeModules.default ];

  programs.pi.coding-agent = {
    enable = true;
    systemPrompt = ./SYSTEM.md;
    extensionPackages = with inputs.pi-nix.packages.${pkgs.system}; [
      ext-pi-web-access
    ];
    custom.enable = true;
    statusline.enable = true;
  };
}
```

## Known upstream behaviour, retained

Upstream's `settings` option jq-merges into `~/.pi/agent/settings.json` on every
launch rather than writing a store symlink. That is deliberate, because pi
writes to that file itself via `/login` and `/model`. It does mean a
Nix-declared setting wins over an interactive `/model` choice on the next run,
which is the same trade-off `dotfiles/modules/ai/codex.nix` already documents.

## Options

Everything upstream documents under `programs.pi.coding-agent` still applies.
This fork adds:

| Option | Type | Default | What it does |
| --- | --- | --- | --- |
| `runtime` | `"bun"` or `"bolt"` | `"bun"` | Select the executable for the configured launcher. |
| `package` | package | Selected by `runtime` | An explicit package overrides the runtime selection. |
| `systemPrompt` | `null \| lines \| path` | `null` | `--system-prompt`, **replacing** pi's default prompt. Composes with `rules`, which still appends. |
| `extensionPackages` | `[package]` | `[ ]` | Enable pinned extensions. Entrypoints, skills, prompts, and settings all follow from each derivation's `passthru`. |
| `statusline.*` | submodule | `{ }` | The shared agent-statusline schema, mounted under pi's namespace. |
| `statusline.extension` | package | this flake's `pi-extension` | The extension package handed to `--extension`. |
| `autoMode.enable` | bool | `false` | The auto-mode guardrail and the permission system, in pi-permissions; see `docs/assumption-a2.md`. |
| `autoMode.package` | package | `ext-pi-permissions` | The auto-mode extension derivation. The default carries the permission system too. |
| `autoMode.allow` | `[str]` | `[ ]` | Exceptions to `soft_deny`, as plain sentences for the classifier. A non-empty list replaces the package's built-ins; add `$defaults` to keep them. |
| `autoMode.soft_deny` | `[str]` | `[ ]` | Destructive actions that explicit user intent clears. |
| `autoMode.hard_deny` | `[str]` | `[ ]` | Security boundaries. Intent does not clear these and cannot. |
| `autoMode.environment` | `[str]` | `[ ]` | Facts about the machine. Not permissions. |
| `autoMode.protectedPaths` | `[str]` | `[ ]` | Paths whose writes always reach the classifier. `$defaults` keeps the built-in 48. |
| `autoMode.deniedPaths` | `[str]` | `[ ]` | Globs the file tools may never touch, matched before any classifier or fast path. |
| `autoMode.permissions.deny` | `[str]` | `[ ]` | Tool patterns blocked with no model call: `bash(rm -rf *)`, `write(.env*)`. |
| `autoMode.permissions.ask` | `[str]` | `[ ]` | Tool patterns that prompt first. With no UI a match blocks. |
| `autoMode.classifierModel` | `null \| str` | `null` | `provider/model-id`. Null uses the session's own model. |
| `autoMode.classifierReasoningLevel` | `null \| enum` | `null` | `low`…`max`. Null leaves the choice to the provider. |
| `autoMode.classifyReadOnlyTools` | `null \| bool` | `null` | Send `read`/`grep`/`find`/`ls` to the classifier too. |
| `autoMode.allowInsideWorkingDirectory` | `null \| bool` | `null` | Deterministic allow for in-tree file access; out-of-tree access is classified. |
| `autoMode.fastClassifierMaxTokens` | `null \| int` | `null` | Budget for the one-token first stage. Package default 512. |
| `autoMode.maxUserTranscriptTokens` | `null \| int` | `null` | How much user text the classifier sees, which is what makes `soft_deny` clearable. Package default 4000. |
| `autoMode.maxToolTranscriptTokens` | `null \| int` | `null` | Budget for the agent's own tool-call inputs. Package default 4000. |
| `autoMode.log.enable` | bool | `false` | JSONL decision log beside the session file. |
| `autoMode.log.classifierIo` | bool | `false` | Also log the classifier's prompt, responses, and parsed verdict. |
| `jail.nixAccess` | bool | `false` | Put `nix` in the jail, with the store read-only and the daemon socket read-write. |
| `messaging.enable` | bool | `false` | Peer messaging between separately launched pi and Claude Code sessions, through pi-custom's intercom. Requires `custom.enable`. |
| `messaging.inboundTrigger` | enum | `replies` | Whether an inbound peer message may start a model turn. Upstream ships `always`; this fork does not. |
| `messaging.confirmSend` | bool | `false` | Confirm ordinary outbound messages. Replies are never gated. |
| `messaging.askTimeoutSeconds` | int | `300` | How long a blocking request to a peer waits. Upstream's default is 600. |
| `messaging.claude.enable` | bool | `!jail.enable` | Put top-level interactive pi sessions in Claude Code's peer list, and let the intercom tool reach Claude sessions. Off under the jail, which exposes neither Claude's registry nor its sockets. |
| `messaging.claude.fromMode` | enum | `prompting` | The permission mode asserted to Claude Code. Claude holds a message for approval when this differs from its own. |
| `voice.enable` | bool | `false` | Dictation through the first-party `pi-voice` extension, over `audiomemo record --stream`. |
| `voice.package` | package | `ext-pi-fast` | `packages/extensions/pi-fast` | Session-local OpenAI priority inference toggle |
| `ext-pi-voice` | The `pi-voice` derivation. Must satisfy the `mkPiExtension` passthru contract. |
| `voice.audiomemo` | package | *(none)* | The audiomemo package providing `record`. No default: the jail binds this exact derivation's closure. |
| `voice.device` | `null \| str` | `null` | Device alias or name passed as `-D`. Null defers to audiomemo's own config, whose picker is an interactive TUI. |
| `voice.extraArgs` | `[str]` | `[ ]` | Further `record` arguments. `--stream` and `-t` are always passed. |
| `voice.barWidth` | int | `12` | Width of the fallback widget's VU bar; the inline cursor uses one cell. |
| `voice.placement` | enum | `belowEditor` | Fallback widget placement when the pi-custom editor is unavailable. |
| `voice.keyFiles` | `{str: str}` | `{ }` | `*_API_KEY_FILE` paths. audiomemo opens the files itself, so no secret enters the store. Each is bound read-only into the jail. |
| `voice.configFile` | `null \| str` | `null` | audiomemo's config file, bound read-only into the jail. Without it `record` tries to onboard and dies on `/dev/tty`. |
| `voice.jailPermissions` | function | read-only | The jail entries voice needs, for a consumer who replaces `jail.permissions` outright. |

### Terminal-owned alerts

Pi reports working, blocked, done and error states through OSC 7501, including
independent goals, background jobs, questions, permissions and side conversations.
Rex uses these reports for activity indicators and its own notification policy.
Pi does not run `notify-send`, `terminal-notifier` or a separate desktop-alert
extension, and its default jail does not grant notification D-Bus access.

Program status is not itself a notification request. Ghostty supports OSC 9/777
notifications, but its app does not currently turn OSC 7501 reports into alerts.
The default configuration does not emit an extra OSC notification stream
alongside program status: that would risk duplicate alerts in terminals such as Rex. See
[program-status behavior and verification](docs/PROGRAM-STATUS.md).

When updating older configurations, remove `notifications.*` settings and any
explicit `ext-pi-notify` entries from extension lists.

### Work checklists

Use the `markdown-checklists` skill from `agent-skills` to track substantial
work in `.pi/todo/` inside the active checkout or working directory. For
read-only work, keep progress in the conversation unless a file is requested.
You can show a live Glow preview beside Pi in Rex and share the file path with
other agents on the same machine. The old `todo` tool, `/todo`, `/todos`, and
their widget and progress report are no longer registered. Existing Pi session
files are unchanged; copy any work you still need into a checklist.

### OpenAI sign-in

Use `/login openai` and choose **Sign in with ChatGPT**, or use an OpenAI API
key. The legacy `openai-codex` provider and its model catalog are not bundled.
Existing saved credentials are not changed. The old `/usage` command depended
on that legacy login, so Pi no longer displays those subscription quota numbers.

### Fullscreen selection

Drag in the prompt to copy the draft text. Pi skips the frame, prompt glyph,
and visual padding, rejoins soft wraps, and keeps real line breaks, spaces,
and typed `|` or `│` characters. In regular mode, selection belongs to your
terminal; Pi cannot remove decorations from that clipboard text.

Drag within one Markdown table cell to copy just the selected text, even
across a wrapped line. Drag into another cell to select whole cells: across
for a row, down for a column, or diagonally for a rectangle. One column copies
as plain text, one value per row; multiple columns copy as tab-separated text. A wrapped cell still copies as
one value. A drag that starts or ends outside the table uses normal text
selection. The jump-to-latest button counts user turns that start below the
viewport, not the assistant output still streaming from a visible turn.

### Working-copy review

With `pi-custom` enabled, `/changes` lists local additions, modifications and
removals, including edits from shell commands. The baseline is `HEAD` for Git
and the working-copy commit’s parent for Git-backed Jujutsu. It reads the files
on disk without staging, committing or snapshotting. Jujutsu merge working
copies are not supported.

Press **Enter** for the patch, **n/p** to jump between hunks, and **o** to open
an in-Pi source preview at the selected line. **Space** toggles a review mark
for that version of the file. **r** refreshes the list; changed files lose their
marks. Marks are kept only while the panel is open.

### Prompt caching

The modules enable Pi’s native cache-miss notices and set `cacheWarming` to
`"idle"`. `/session` shows the warmer’s status. Pi only sends a refresh for
supported models when its estimated savings justify one. Set
`settings.cacheWarming = "off"` to forbid refreshes or
`settings.showCacheMissNotices = false` to hide the notices.

For **GPT‑6.2 Sol and Astra on the OpenAI Responses API**, leave
`PI_CACHE_RETENTION` unset: OpenAI’s default is a
[30-minute minimum for eligible prefixes](https://developers.openai.com/api/docs/guides/prompt-caching#cache-lifetime),
not a deadline or a guarantee of a cache hit. The optional 12-hour minimum
costs twice as much to write and mainly suits stable prefixes reused hours
apart. Pi 1.6.0’s `PI_CACHE_RETENTION=long` does **not** request 12 hours on
these models. Pi deliberately leaves warming inactive for both models even
on API keys; the upstream catalog does not declare a replay-safe lifetime.
The API’s retention and pricing should not be assumed for ChatGPT sign-in.
Use [Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) as the
cost-conscious default and switch to
[Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) for harder
work; keep the same retention setting for both.

### Fast mode

The first-party `pi-fast` plugin provides `/fast`, `/fast on`, `/fast off`,
and `/fast toggle`. It loads alongside `custom.enable`; `fastMode.enable`
can enable or disable it independently, and `fastMode.package` selects its
package. The command starts **off** for a new session. Its preference follows
the session branch through resume and compaction, rather than changing a
global setting for future sessions.

When enabled, it adds `service_tier: "priority"` to subsequent requests for
GPT-5.4, GPT-5.5, GPT-5.6 (including Sol, Terra and Luna), and GPT-6-Astra on
`openai`/`openai-responses`.
Other providers, APIs and models are untouched. The preference stays enabled
but inactive when switching to an unsupported model. `/fast off` stops adding
the override; it does not remove settings supplied elsewhere.

Priority can increase API cost or subscription usage and remains subject to
account availability. It does not change reasoning effort or accelerate a
request already in flight. The plugin publishes the `pi-fast` status slot as
`fast` only while applicable. The updated agent-statusline renderer places it
in the warning color immediately after the model and effort, without a second
status row; older statuslines show it as a separate status row.

### Semantic minimap

`programs.pi.coding-agent.minimap.enable = true` loads the first-party
`pi-minimap` extension. `/minimap` opens a narrow, source-linked sidebar in
fullscreen mode. Older activity condenses into milestones and a few short
bullets; current topics, runtime status and minimap-only token/cost totals
stay pinned at the bottom. Click an entry to jump to its source, or click the
model button to switch between Cerebras Qwen and OpenAI Luna with low reasoning.
Hidden panels pause inference, including when the terminal is too narrow.

Ctrl+M / Ctrl+Shift+M work with distinct Kitty key encodings; Alt+m /
Alt+Shift+m are the safe fallbacks where Ctrl+M is indistinguishable from Enter.
New fullscreen sessions show it by default; hiding it pauses inference. See
[pi-minimap](packages/extensions/pi-minimap/README.md) for bounds, privacy,
accounting and configuration.

### Voice

`/voice` starts and stops dictation. pi-voice spawns `audiomemo record
--stream`, which writes one JSON object per line while it records: the mic
level, the live partial text, the committed text, and one final transcript.
With pi-custom, speech appears directly at the prompt's insertion point:
confirmed words use the normal text colour, provisional words are gray, and
the block cursor becomes a one-cell VU meter whose height and green/yellow/red
colour follow the microphone level. The final transcript revises that same
insertion rather than pasting a second copy. Long recordings remain expanded,
wrap and scroll with the editor, and are one undo step.

Typing or moving the caret ends dictation and preserves your edits against late
transcription results. Enter ends it without submitting. If the recorder exits
without a final transcript, words already received remain editable. Without
the pi-custom integration, the extension retains its two-row widget and final
`ctx.ui.pasteToEditor` fallback.

In the packaged interactive runtime, press **Space** at a completely empty
prompt to start recording; press **Space** again to stop. The starting Space
is consumed without inserting whitespace. Existing drafts (including whitespace),
pasted text, and Kitty key-repeat/release events do not activate dictation. Space stops recording
even with a draft present; stopping never submits the transcript.
The editor-scoped `ctx.ui.onEditorInput` hook runs after raw input listeners
and focus routing, so dialogs, overlays, and other plugins' modal controls
keep their keys. Older runtimes without that hook retain `/voice` only.

Every decision about devices, backends, formats, and secrets stays in
audiomemo. Keys travel as `*_API_KEY_FILE` paths and audiomemo opens the files
itself, so no key value reaches the store or any process environment.

While the microphone is live, pi-voice merges `{"voice":{"enabled":true,"mode":
"toggle"}}` into `$CLAUDE_CONFIG_DIR/settings.local.json`, which is the file
agent-statusline's `voice` widget already reads. The contract is
harness-independent: any producer that owns the microphone can write it, and
the same widget lights under pi and under Claude Code. Stopping writes
`enabled: false` rather than deleting the key, because an absent key lets a
lower settings layer answer instead. Before Pi writes its state, the footer
may show a mode from Claude's settings instead. These mode labels describe
shared state; they are not Pi keybinding hints.

Inside the jail the microphone is not merely restricted without
`voice.jailPermissions`: it is absent. `audiomemo record -L` with no audio
socket bound lists zero devices and exits zero, the same silent-empty failure
this fork already documents for API keys. Measured on 2026-08-18: 0 lines
without the bind, 8 with it. `/dev/snd` is not involved, because audiomemo
shells to `ffmpeg -f pulse` and never touches ALSA. The module's own `jail.permissions`
default already carries these entries, so a consumer who leaves that option
alone, or defines it with `mkDefault`, needs nothing further.

### Messaging

pi has no equivalent of Claude Code's `ListAgents` and `SendMessage`, so two pi
sessions started in different terminals cannot see or reach each other, and
neither can pi and Claude Code. `messaging.enable` fixes both through the
intercom part of pi-custom, which is why it requires `custom.enable`. The option
loads nothing of its own; it writes `$PI_CODING_AGENT_DIR/intercom/config.json`,
and that file is what switches intercom on.

pi peers talk through a broker on a unix domain socket at
`$PI_CODING_AGENT_DIR/intercom/broker.sock` (directory `0700`, files `0600`).
The first session that needs it starts it, and it exits shortly after the last
one leaves. It is a port of pi-intercom's broker, wire-compatible with it.

Claude Code peers talk through Claude's own registry. With
`messaging.claude.enable`, each top-level interactive pi session writes an entry
under `~/.claude/sessions` and listens on a socket beside Claude's own, so
Claude's `ListAgents` shows it and `SendMessage` reaches it, and the `intercom`
tool lists and messages Claude sessions in turn. Non-interactive runs stay off
that list. The default follows the jail: the jail exposes neither
`~/.claude/sessions` nor `$XDG_RUNTIME_DIR`/`/tmp/cc-socks`, so a jailed pi
leaves Claude peering off and keeps pi peering. Every message to Claude asserts
`messaging.claude.fromMode`; Claude holds a message for its user's approval
when that differs from its own mode, so the default `prompting` reaches a
prompting Claude session directly and is held by a bypass-mode one.

No relay and no network either way: both transports are local sockets.

Two defaults are security decisions rather than taste.

**`inboundTrigger` is `replies`.** The broker authenticates nobody. Any process
running as this user can open the socket, register, and send, and the same is
true of a Claude socket. pi-intercom's `always` makes such a message start a
model turn immediately, with the text arriving as a *user* message, which
routes around every permission layer: those gate tool calls, not the
provenance of instructions. Under `replies` only a reply to a request this
session originated may start a turn. Unsolicited messages are still delivered
and rendered. Raising this to `always` is a per-host choice, not a convenience.

**The broker refuses a live session-ID collision.** A client picks its own
`sessionId` at register time, and the ID is not secret: any registered peer may
call `list`, and `list` returns every session's UUID along with its cwd, model
and pid. pi-intercom ended the incumbent's socket and handed the ID over; this
broker answers "Session ID already held by a live session" and leaves the
incumbent alone. That used to be a patch over pi-intercom and is now the code
itself; `checks.intercom-smoke` exercises it against the packaged broker and
`checks.intercom-hardening` keeps it from going missing.

What neither fixes: a process under this uid can still connect, still enumerate
every session, and still deliver text. Neither transport exposes a peer
credential to check, so presence on the socket cannot be refused.
`prompt/untrusted-peer-input.md`, appended whenever messaging is on, is what
tells the model that the name a message arrives under is a claim rather than a
fact.

The one message that can be more than a claim is a follow-up from a parent
that launched this session under a launch grant: the scope the operator gave
the parent, passed to the child as `--peer-grant` (by `spawn` or any other
launcher), and checked on every message by a secret only the two processes
hold. Such a
follow-up is marked verified, may start a turn under `replies`, and is acted on
within its scope without asking the operator again. It grants no tool
permission. An ordinary peer, a later session reusing the parent's name or ID,
or a restarted session on either side gets the ordinary treatment. See
[the intercom README](packages/extensions/pi-custom/src/intercom/README.md#launch-grants);
`checks.intercom-delegation` runs it through real Pi processes.

`brokerCommand` is written as a bun store path with empty `brokerArgs`, so the
broker runs as `bun broker.ts` under a known interpreter whatever `package` a
consumer sets, and it is the same bun `messagingRuntimeInputs` puts in the jail.
`stableId` is never written: one value in a shared config file would be every
session's ID, and the broker would turn away every session after the first.

### Verified assumptions

Design assumptions the messaging work resolved by measurement rather than by
reading documentation. Each row names the command that settled it.

| # | Assumption | Outcome | How |
| --- | --- | --- | --- |
| A6 | pi resolves an extension's bare imports through the `NODE_PATH` its wrapper exports, including under Bun | **holds** | `NODE_PATH=$(nix build .#coding-agent-bun)/lib/node_modules bun probe.js` resolved `typebox` to a function |
| A7 | `bun broker/broker.ts` starts the broker with no `node_modules`, so `tsx` can be dropped | **holds** | ran it in the unpacked tarball with no `node_modules`: `Intercom broker started`, and `0700`/`0600` on the socket tree |
| A9 | A broker auto-spawned inside one bubblewrap jail is reachable from a second, differently-mounted jail | **holds** | `./scripts/verify-jail-socket.sh`: jail A binds the socket, jail B registers across it |
| A8 | `inboundTrigger = "replies"` still *delivers* unsolicited sends rather than dropping them | **open** | needs a live pi in two terminals; not resolvable by a check |

### Auto mode

Three layers, outermost first: the jail contains, a deterministic tier resolves
what needs no judgement, and a two-stage classifier judges the rest.

The deterministic tier is `permissions.deny`, declined `permissions.ask`, the
package's own hard-deny checks (shell profile writes, `authorized_keys`, cron
and launch-agent persistence, TLS and auth weakening, root and home destructive
deletes, edits to auto-mode's own config), and `deniedPaths`. None of it costs a
model call. Everything that survives it and is not a read-only tool goes to the
classifier, `write` and `edit` included, so a direct file write cannot route
around a rule the classifier holds.

Two properties are load-bearing, and both are tested against a live pi in
`docs/automode-acceptance.md`.

**It fails closed.** A classifier that errors, times out, returns unparseable
output, or names a model that does not resolve never lets a call through. A
`permissions.ask` match with no UI blocks rather than proceeding.

**`hard_deny` is a floor, not a preference.** The verdict contract refuses the
combination outright: `{"decision":"allow","tier":"hard_deny"}` does not parse,
and an unparseable verdict blocks. The model is not trusted to clear the one
rule it is told it may not clear, so text injected into a file or a tool call
cannot talk its way past one.

There is no allow list for `bash`, and that is the design rather than a gap.
A prefix rule with no shell parser will wave through `git status && rm -rf /`,
which starts with `git status `; the answer here is that every `bash` call is
classified and the first stage is one token wide to keep that cheap.

The rules reach the extension as `PI_AUTOMODE_SETTINGS_JSON`, exported from a
store file the launcher `cat`s, never through `settings.json`, which the
package does not read. That variable is its highest-precedence source, so a
stale `~/.pi/agent/automode.json` cannot outrank the declared policy.

Auto mode and the permission system both gate `tool_call`, and pi stops at the
first extension that blocks, so on their own they contend rather than compose.
pi-permissions carries both, with auto mode registered as a link on the
permission system's authorizer chain, the seam that system publishes for
exactly this; `autoMode.permissionSystem` writes the config entry that arms
it. The permission system's flat rules resolve what they can with no model call
and the classifier answers the rest as a chain link. They were two npm packages,
`@czottmann/pi-automode` and `@gotgenes/pi-permission-system`, joined by patches
here; pi-permissions vendors both engines (its `ATTRIBUTION.md`) and runs their
upstream test suites in the `permissions-upstream` check.
`docs/assumption-a2.md` has the evidence and the one thing the pairing costs.

| Option | Type | Default | What it does |
| --- | --- | --- | --- |
| `autoMode.permissionSystem.enable` | bool | `true` | Register the chain link and write the config naming it, when both extensions are enabled. |
| `autoMode.permissionSystem.authorizerName` | str | `pi-automode` | The link name, which has to match the one the extension registers under. |
| `autoMode.permissionSystem.settings` | attrs | the package's three defaults | The whole of that package's `config.json`, minus the computed `authorizerChain`. The launcher installs it whole, so anything you want kept has to be named here. |

### The jail

`jail.enable = true` wraps pi in bubblewrap. The fork replaces upstream's
two-entry default with the toolchain pi shells out to, a dbus talk permission on
`org.freedesktop.Notifications`, and the same four read-only paths
`modules/ai/claude.nix` allows Claude, private keys deliberately excluded. It
arrives as `mkDefault`, so your own `jail.permissions` still wins and the
option's `defaultText` still shows upstream's. `docs/jail.md` is the real list.
On NixOS-WSL the module also detects WSL and exposes its generated
`/mnt/wsl/resolv.conf`, retaining upstream's DNS fix inside the jail.

Turning `statusline.enable` on exports two variables through `environment`, so
`environment` has to be in its attribute-set form. The shell-environment-file
form cannot merge with them and evaluation fails.

Pinned extensions are exposed as `packages.<system>.ext-<slug>`:

| Attribute | npm package | What it adds |
| --- | --- | --- |
| `ext-pi-lens` | `pi-lens` | LSP and linter feedback, its tools deferred behind its loader |
| `ext-pi-web-access` | `pi-web-access` | web search and fetch |
| `ext-pi-mcp-adapter` | `pi-mcp-adapter` | on-demand MCP servers, a discovery/call proxy, prompts, and authentication UI |

To replace built-in MCP while retaining codemode:

```nix
programs.pi.coding-agent = {
  extensionPackages = [ inputs.pi-nix.packages.${pkgs.stdenv.hostPlatform.system}.ext-pi-mcp-adapter ];
  settings.extensions = [ "-builtin:mcp" ];
  settings.defaultTools = [ "+codemode" ];
};
```

The adapter reads shared `.mcp.json` files and Pi's existing `mcp.json` files;
no server definitions need copying. Adapter-specific settings belong in
`mcp-adapter.json`. Project servers retain the adapter's trust/approval checks.
Codemode can call `tools.mcp(...)`; adapter 7 removed the separate `mcpScript`
tool. Semantic search and extraction remain opt-in: configure
`settings.semanticSearch` or `settings.extraction` explicitly in
`mcp-adapter.json` before sharing metadata or results with a model provider.
Permission extensions see proxy calls, not each underlying MCP tool's
native identity. Existing built-in OAuth sign-ins require the adapter's import
flow; the two clients do not share subsequent sign-ins or sign-outs.

Pi-lens includes every grammar in its pinned upstream manifest, plus its vendored
CUE grammar. Nix fetches and verifies them at build time; language support does
not depend on downloading grammars into the read-only store during a session.
The extension updater refreshes the grammar manifest alongside the pi-lens pin.

Five more are first-party, built from `packages/extensions/` in this repo
rather than from a pin:

| Attribute | Source | What it adds |
| --- | --- | --- |
| `ext-pi-custom` | `packages/extensions/pi-custom` | Claude Code-style tool cards, /ui, /context, @ references and FFF search; the prompt stash and chords; background tasks, structured questions, /goal and /btw; intercom messaging with pi and Claude Code sessions |
| `ext-pi-voice` | `packages/extensions/pi-voice` | Push-to-talk dictation into the editor |
| `ext-pi-foreign-skills` | `packages/extensions/pi-foreign-skills` | Skills from other agents' directories |
| `ext-pi-permissions` | `packages/extensions/pi-permissions` | Permissions and auto mode in one extension: policy rules, the classifier as a chain link that asks before it blocks, permission gates for /btw editing |

User-message blocks show their saved send time in local `4:24 PM` format,
right-aligned in the existing top padding. Restored history uses the original
timestamp; messages without one are left unchanged.

pi-custom and pi-permissions vendor their dependencies through a `bun.lock`:
FFF's native file index for pi-custom; tree-sitter, zod and unbash for
pi-permissions' engines. The others have none. Their tests run under
`nix flake check` under their own names. pi-custom's and pi-permissions' checks
run `bun test` and `tsc --strict` against the pi this flake builds; the others
typecheck against pi 0.85.1's published `.d.ts`. A pi bump that moves the
extension API fails there rather than at load. The `permissions-upstream` check
runs the vendored engines' own upstream suites (vitest, `node --test`) against
pi-permissions' copies.

Auto mode used to be first-party, then the pinned `@czottmann/pi-automode`,
which speaks Claude Code's own `autoMode` schema and ships the deterministic
hard-deny list, the path deny list, and the transcript budgets the first
first-party one never had. `docs/assumption-a2.md` records why that one was
retired. It is now one half of pi-permissions, vendored with
`@gotgenes/pi-permission-system` as the other.

Bump every pin, and pi itself, with one command:

```sh
nix run .#update
```

`nix run .#update-extensions` bumps only the extension pins, regenerating each
one's `bun.lock` and `bun.nix` as it goes. Neither ever rewrites the `bundled`
or `entrypoints` fields in `extensions.json`. Those are human decisions about a
package, not facts read off the registry.

Generate the full reference:

```sh
nix build .#docs-md
nix build .#docs-html
```

## Upstream

Upstream's own README, cachix cache, and issue tracker remain the reference for
everything not in the table above. See
[earendil-works/pi#2310](https://github.com/earendil-works/pi/issues/2310) for
why an official flake does not exist.

## Independent peer sessions

The native subagents extension is no longer packaged or exported. Remove
`ext-pi-subagents` from consumer `extensionPackages` lists before updating this
input. Its agents, prompt templates, fleet UI and `@agent:` delegation references
are removed with it; `@session:` references and file completion are unchanged.

For occasional parallel work, launch ordinary Pi sessions in visible terminal
panes and communicate through Intercom. Each session uses its normal profile and
owns its own permissions; messaging does not transfer approval authority.
Workers normally start with a fresh conversation and a short Intercom assignment.
The parent passes on any later change of scope. Use `pi --fork`
only if the worker needs the saved conversation and it is appropriate to share it.
Share a checklist by file path rather than mirroring it between sessions. The companion
[peer-session skill changes](https://github.com/joegoldin/agent-skills/pull/9)
cover bounded assignments, terminal identity, recovery and integration.

Intercom's `complete` action reports results and can ask the peer's local user
whether to quit. Ask Pi to start a disposable worker in Rex: its `intercom`
spawn action opens ordinary Pi, and the worker exits after delivering its result
and settling a clean turn. Ask the launching parent to stop it early if needed.
Neither operation deletes a pane; Rex removes the block when its command exits.
Reused peers remain independent. See the [Intercom documentation](packages/extensions/pi-custom/src/intercom/README.md).

`/btw` remains a separate, local side-conversation feature, not a peer launcher.
Use `/btw` or `/btw list` to reopen one. Edit-mode side conversations still load
the owner's permission extension and fail closed if that requirement is missing.

Side conversations use the same native user/assistant messages, markdown touches,
tool cards and folded runs as the main chat. The normal tool-output and thinking
toggles (Ctrl+O and Ctrl+T by default, including remapped keys) act on the focused
side panel. Clicking cards, run headers or thinking blocks toggles them in place;
those choices survive redraws, streaming updates and reopening the panel.
