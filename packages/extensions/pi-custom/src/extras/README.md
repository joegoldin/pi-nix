# extras: prompt and session handling

Entry: `index.ts`. Only the terminal UI has an editor, a title and raw input,
so each feature checks for its surface and is skipped where it is missing.
There is no footer here; the status line belongs to another extension.

## Keys

| Key | Action |
|---|---|
| ctrl+s | Stash the prompt, or bring the last stash back when the prompt is empty |
| ctrl+g s / u / U | Stash, unstash, unstash all |
| ctrl+g l | Open the stash list (restore, copy, delete, clear) |
| ctrl+g c / x | Copy or cut the prompt to the system clipboard |
| alt+i | Insert a literal tab |
| Ctrl+Enter (with messages queued) | Finish the current operation (the next completed line or summary while thinking), then send queued messages without interrupting the run or goal. The draft stays in the editor |
| Ctrl+Shift+Enter (with messages queued) | Abort the current operation, then send queued messages and continue the goal. The draft stays in the editor |
| Escape | Cancel a pending send request. With queued guidance, restore it to the editor and keep the goal active; otherwise interrupt normally |
| ctrl+? | Show these keys |

While a ctrl+g chord is half-typed, a hint above the editor names the second
keys.

## Commands

- `/exit` (and `/e`): exit pi.
- `/clear`: start a new session.
- `/clone-session`: copy this session into a new one, leaving the original.
- `/stash`: open the stash list.
- `/name <name>`: pin a name so automatic updates cannot replace it. `/name reset` clears the pin and lets Pi name the conversation again.

## Also

- **Automatic names.** After the first settled turn, Pi gives an unnamed conversation a short title. Every six more user messages it can add or update a short focus suffix, keeping the opening title. Existing names are treated as manual. The resume picker and Rex read the saved name. Naming makes a small background request to the session’s selected model with excerpts of recent user messages; set `PI_CUSTOM_AUTO_TITLE=0` to disable it.
- **Tab title.** Shows a working indicator while the agent runs and restores
  pi's title when it stops.
- **Git editor.** Sets `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR` (unless already
  set) so `git commit` without `-m` or `git rebase -i` can't hang a tool call
  waiting on an editor. `PI_CUSTOM_GIT_EDITOR` picks the command.
- **Clipboard.** `PI_CUSTOM_CLIPBOARD` overrides the wl-copy, xclip,
  pbcopy chain; with none available, copy and cut are simply unavailable.

## Files

| File | Role |
|---|---|
| `index.ts` | Registration, chord dispatch, commands |
| `chord.ts` | Raw-input chord reader (ctrl+g prefix, ctrl+s, alt+i, ctrl+?) |
| `hint.ts` | The half-typed chord hint |
| `shortcuts.ts` | The ctrl+? panel |
| `stash.ts` | Stash list and its persistence |
| `filter.ts` | Filtering and windowing for the stash list (pure) |
| `overlay.ts` | The stash list view |
| `input.ts` | Prompt text transforms |
| `clipboard.ts` | Clipboard command resolution |
| `gitenv.ts` | Git editor overrides |
| `title.ts` | The working tab title |
| `auto-title.ts` | Automatic session names and refresh cadence |
| `steer.ts` | Preserve the goal when Escape restores queued guidance; native Pi owns queue display and send-now |
| `usage.ts` | Bounded, cancellable, GET-only account quota reporting |

Ctrl+Enter promotes already queued input to the next safe turn boundary, after
running tools finish. Ctrl+Shift+Enter aborts first, waits for the run to settle,
and starts the queued input. Neither shortcut submits the editor draft or drops
image attachments. The interrupted run cannot consume unsent messages, including
input selected just before turn preparation. Cancellation does not pause the goal;
genuine provider failures still do.

The native hint beside Alt+Up advertises both shortcuts; there is no second
extension queue widget. Alt+Enter retains its normal follow-up behavior. Escape
cancels a pending send request and keeps its normal restore-to-editor behavior.
