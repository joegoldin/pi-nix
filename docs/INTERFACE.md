# Pi interface: where a change has to land

The [lookbook](../scripts/ui-lookbook/catalog.py) is a set of design specimens. It does not run a terminal, launch a job, make a permission decision or open a file. Use it to compare layout and color; use the owners below to check behavior.

## Follow one failed job

| Where | What to look for | Owner |
|---|---|---|
| Launch | The human name identifies the command. A successful launch is **not** a passed check. | `pi-custom/src/ui/tools.ts`, `tools/bg.ts` |
| Jobs dock | Click the heading to expand. Click a job, not the heading, to inspect its log. Ctrl+O also exposes acknowledged history. | `tools/bg-ui.ts` |
| `/jobs` | Select by name and status. The ID distinguishes jobs with the same name. Selecting a job reads its output; it never restarts or cancels the command. | `tools/bg.ts` |
| `/logs ID` | Bounded snapshot of stdout and stderr, not a live tail. The file path is available for the rest. Empty output, truncated output and a missing file are distinct. | `tools/bg.ts`, `tools/bg-format.ts` |
| `bg_status`, `bg_logs`, `bg_kill` | The visual card describes the underlying job. The model receives the machine-readable task metadata separately. Only the kill action stops the job. | `ui/tools.ts`, `tools/bg.ts` |
| Receipt | `Background(Test browser Pi toolchain)` → `× Failed · exit 1` → `Logs · /logs ID`. Keep a distinct diagnostic such as a timeout; do not print “Exited with code 1” again. Expand to see command and file. On replay the file, not an expired job ID, is the durable reference. | `tools/bg-ui.ts`, `tools/bg.ts` |
| Checkpoint | Alt+R requests an **interim report**. The jobs keep running. A later failure may require further work, not merely a different title. | `tools/work-result-ui.ts`, `tools/work-result.ts` |
| Final Result | The agent can assess the request as Succeeded, Partial or Failed. No assessment means a neutral title. The verdict is metadata; the original reply, including evidence and limits, is still the Markdown you copy. | `tools/work-result.ts`, `coding-agent/transcript-result.patch` |

Paths abbreviated to `tools/`, `ui/`, `intercom/` and `extras/` below and above are under `packages/extensions/pi-custom/src/`.

## Other surfaces and seams

| Surface | Interaction or distinction to preserve | Owner / check |
|---|---|---|
| Goal status, waits, completion and interruption | A manual action belongs first. Background work is secondary during a user wait; an external wait is not a running build. The visible widget and the persisted wait serve different readers. | `tools/goal.ts`, `goal-text.ts`; `goal.test.ts` |
| Questions and previews | Pointer = focus; checkbox = membership. Space toggles, Tab changes question, notes and free text have their own editors. A cancelled dialog grants nothing. | `tools/ask.ts`, `ask-state.ts`; `tests/extension-dialogs.mjs` |
| Approvals, denials and permissions menu | Selected action is not approval. Preserve scope, exact-action review, cancellation and timeout. Permission dialogs have a separate frame from the questionnaire. | `packages/extensions/pi-permissions/src/ui/`; `tests/extension-dialogs.mjs` |
| Read, write, edit, list, find and grep | A link label can be short; its destination must use the tool's directory. Directory entries and search results are not relative to the Pi process. A diff sign means an edit, not success or failure. | `ui/tools.ts`, `file-link.ts`, `fff.ts`, `diff.ts`, `review-diff.ts` |
| Shell, streamed output, tool cards, folded exploration | Compact, expanded, grouped, pending and failed are distinct states. Keep line wrapping, hidden-row counts, replay, hover and copy independent of the card decoration. Native `!` shell and extension Bash cards are separate renderers. | `ui/card.ts`, `render.ts`, `group.ts`; `coding-agent/shell-card-frame.patch`, `tool-result-replay.patch` |
| Changes, stash and settings | Enter opens a diff, restores a draft, or changes a value according to the view. In Changes, Esc returns from source to diff to files. In Stash it leaves the filter before closing. A settings hint must follow the configured keys. | `ui/changes.ts`, `extras/overlay.ts`, `ui/settings.ts`, native `SettingsList` |
| Composer, voice, queue, autocomplete and chords | Main-screen native selection differs from fullscreen copy. A recording, provisional transcript and final text are distinct. Opening a picker must not send a queued message or lose a draft. | `ui/editor.ts`, `complete.ts`, `extras/`, `packages/extensions/pi-voice/src/`, `coding-agent/native-queue-controls.patch`; `editor-input`, `selection-copy` checks |
| Transcript, Markdown, links and navigation | Preserve literal text, code, table cells and logical newlines on copy. `/result` targets the marked reply on its branch; not all modes have a scrollable transcript. Bare-link punctuation belongs to the sentence. | `ui/markdown.ts`, `selection-content.ts`; `coding-agent/{selection-copy,relative-markdown-links,jump-to-last-user,transcript-result}.patch` |
| Side conversations and Intercom | A side answer is not main-thread completion. Keep sender identity visible, distinguish a reply from an instruction, and keep click-to-expand separate from sending a reply. | `tools/btw*.ts`, `intercom/render.ts`; `tests/custom-message-expansion.mjs` |
| Context, session references, minimap, history and checklists | Estimates are not measurements; a reference is not a new instruction. The sidebar and editor must retain independent focus. Checklist state lives in the Markdown file. | `ui/context.ts`, `references.ts`, `packages/extensions/pi-minimap/src/`, `coding-agent/sidebar.patch`; `/todos` lives in `agent-skills` |
| Help, run timing, external state and model controls | The `?` guide needs an empty prompt. Do not repeat a first-launch hint on every session. Time spent working and Rex activity are not an assessment of the user's request. | `guide-hint.ts`, `tools/turn*.ts`, `program-status.ts`, `coding-agent/shortcuts-popup.patch`, `packages/extensions/pi-fast/src/` |
| Third-party and fallback renderers | Pi Lens diagnostics, web search/fetch, MCP results, provider and usage surfaces may own their own rendering. The custom resolver generally preserves an existing renderer rather than redrawing it as a first-party card. A shared-frame test is not proof about those surfaces. | `ui/render.ts`, `extensions.json`, `packages/extensions/`; `tests/{pi-lens-widget,web-access-smoke,mcp-adapter-smoke}.mjs` |

## Boundaries found in the review

- A rounded box does not identify its owner. The shell, shortcut guide, saved Result, Intercom envelope, permission dialogs, blocked tool cards, and untitled composer share the theme’s panel paint without sharing input or copy handling. The MCP manager and setup patch their own frame; web search, fetch and lookup errors frame only the collapsed receipt. Expanded diagnostics and successful searches keep the provider’s layout. `tests/panel-paint.mjs`, `mcp-panels.mjs` and `web-access-smoke.mjs` exercise the real renderers; those checks are not a Rune desktop test.
- A plain click and a modified click take different paths. In Pi’s fullscreen TUI, a left press and release on the same OSC 8 link calls Pi’s desktop opener (`xdg-open` on Linux), on the **pane host**. A user confirmed this works for a local Markdown file link. Rune’s Ctrl and Ctrl+Shift hover and click instead use the **client’s** link policy: Rune 0.16.2 recognizes web URLs but not `file:`, and Shift keeps local selection rather than forwarding the click to Pi. Changing Pi’s link labels cannot enable that gesture. `/jobs` and `/logs` do not require a desktop opener.
- A model-selected verdict is optional. Never derive the overall Result from the most recent exit code or rewrite an old reply to make its first sentence fit the title.
- A source inspection or atlas specimen is not a live client test. A native desktop, remote-pane file transfer, and third-party extension UI should not be reported as verified by the in-process TUI tests.
