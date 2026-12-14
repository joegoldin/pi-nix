# Using fullscreen Pi

With `custom.enable`, press `?` at an empty prompt for shortcuts. Press `V` in the guide for the visual key. A literal `?` in a draft stays text. Use `/jobs` to inspect a job’s output, `/result` to revisit the saved work report, and `/chat` to switch views without starting a new session. A job that finished is not necessarily a successful Result. The [interface guide](INTERFACE.md) explains those states and which component draws each one.

## Sign in and choose a model

Use `/login openai` for ChatGPT sign-in, or configure an OpenAI API key. The legacy `openai-codex` provider and its quota display are not bundled. Changing sign-in methods does not erase existing credentials.

`/fast on` requests priority for subsequent OpenAI Responses calls on [supported models](../packages/extensions/pi-fast/src/index.ts), including GPT-6.2 Sol and Astra. The command loads with `custom.enable`; `fastMode.enable` overrides that default. The preference starts off in a new session, follows its branch, and is inactive on unsupported models. Priority can cost more; it does not change reasoning effort or a request already in flight.

`/session` shows cache-warming status. The module sets `cacheWarming` to `"idle"`; this is not a guarantee of a cache hit. Set it to `"off"` to forbid background refreshes. Leave `PI_CACHE_RETENTION` unset for GPT-6.2 Sol and Astra on OpenAI Responses unless you need a specific retention policy. Check the [provider’s cache lifetime and pricing](https://developers.openai.com/api/docs/guides/prompt-caching#cache-lifetime) rather than assuming an API rate applies to a ChatGPT subscription. A muted replay notice such as “earlier input changed” means the provider did not reuse earlier reasoning on that request, not that Pi deleted the conversation.

## Fullscreen selection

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

## Working-copy review

With `pi-custom` enabled, `/changes` lists local additions, modifications and
removals, including edits from shell commands. The baseline is `HEAD` for Git
and the working-copy commit’s parent for Git-backed Jujutsu. It reads the files
on disk without staging, committing or snapshotting. Jujutsu merge working
copies are not supported.

Press **Enter** for the patch, **n/p** to jump between hunks, and **o** to open
an in-Pi source preview at the selected line. **Space** toggles a review mark
for that version of the file. **r** refreshes the list; changed files lose their
marks. Marks are kept only while the panel is open.

Click a file link to open it on the machine running Pi. On Linux the opener uses `xdg-open`. In Rune, use a plain click; modified clicks follow the terminal client’s link policy. An interactive Linux terminal missing its desktop environment can recover display variables from the systemd user manager. Print, JSON, RPC and non-terminal runs do not do this.

## Dictation

With `voice.enable`, use `/voice`, or press Space in an empty prompt. Ctrl+Alt+V starts dictation at the insertion point in an existing draft. Pi shows live words and a microphone meter while AudioMemo records. Stopping recording does not send the draft. See the [editor controls](../packages/extensions/pi-custom/src/ui/README.md) for refinement, cancellation, and copying. Without the custom editor the extension uses a widget and pastes the final text.

AudioMemo reads its own device configuration and credential files. The Nix module adds the microphone permissions to its default Linux jail; if you replace that list you must account for `voice.jailPermissions`. A recorder with no exposed devices can return an empty device list without an error.

For the statusline, pi-voice writes recording state to `settings.local.json` under `$CLAUDE_CONFIG_DIR` (normally `~/.claude`). The `voice` widget reads that file in both Pi and Claude Code. A mode label there describes recorder state, not a shortcut.

## Peers and side conversations

Use [Intercom](../packages/extensions/pi-custom/src/intercom/README.md) for another Pi or Claude Code session on the same machine. Pi and Claude use local sockets. Another process running as the same user can send a message, so the sender name is not proof of identity. The base module wakes for replies by default; the shared agent-skills profile also wakes for new messages. Each session owns its permissions. A completion message reports a peer’s result; it does not grant permission to close a pane. Peer messages in full view and chat use the same expandable receipt.

`/btw` opens a side conversation inside the current Pi; it does not start a peer. `/btw list` reopens a saved side conversation. Edit mode requires the owner’s permission extension. The tool-output and thinking toggles act on the focused side panel. For the source-linked sidebar, use [`/minimap`](../packages/extensions/pi-minimap/README.md). Hiding it pauses its inference. [Program status](PROGRAM-STATUS.md) is separate: Pi reports activity over the terminal connection, and the terminal decides whether to alert you.
