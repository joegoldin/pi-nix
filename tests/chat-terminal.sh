#!/usr/bin/env bash
# Exercise the shipped fullscreen runtime, not a string-width approximation.
set -euo pipefail
pi=$1
chat=$2
work=$(mktemp -d)
socket="$work/tmux"
cleanup() { tmux -S "$socket" kill-server 2>/dev/null || :; rm -rf "$work"; }
trap cleanup EXIT
export HOME="$work/home" PI_CODING_AGENT_DIR="$work/agent" PI_OFFLINE=1 PI_HYPERLINKS=1
mkdir -p "$HOME" "$PI_CODING_AGENT_DIR"
printf '%s\n' '{"chatView":"chat","quietStartup":true}' > "$PI_CODING_AGENT_DIR/settings.json"
# A provider without host credentials keeps Pi's long onboarding notice out of the viewport.
cat > "$PI_CODING_AGENT_DIR/models.json" <<'JSON'
{"providers":{"fixture":{"api":"anthropic-messages","baseUrl":"http://127.0.0.1:1","apiKey":"fixture-only","models":[{"id":"fixture","name":"Fixture"}]}}}
JSON
cat > "$work/extension.ts" <<TS
import { registerChatView } from "$chat/chat-session.ts";
import { createCompleter } from "$chat/../ui/complete.ts";
export default pi => {
  registerChatView(pi);
  pi.registerMessageRenderer("fixture-review", () => ({ render: () => ["Permission review · Confirmed"], invalidate() {} }));
  pi.on("session_start", (_, ctx) => {
    ctx.ui.setWidget("pi-custom:background", ["Jobs · 1 running"], { placement: "belowEditor" });
    ctx.ui.setWidget("goal-wait", ["Goal · Running task"], { placement: "aboveEditor" });
    ctx.ui.setWidget("pi-custom:work-result", ["Result · Waiting for checks"], { placement: "aboveEditor" });
  });
  pi.on("session_start", (_, ctx) => ctx.ui.addAutocompleteProvider(createCompleter({
    sessionsEnabled: () => false, files: () => undefined, sessions: async () => [],
    currentSessionId: () => undefined, trackFile: () => {},
  })));
  pi.registerCommand("chatnotice", { description:"Fixture", handler(_, ctx) { ctx.ui.notify("Auto mode blocked bash: private command arguments", "warning"); } });
  pi.registerCommand("chatquestion", { description:"Fixture", async handler(_, ctx) { await ctx.ui.confirm("Review request", "Allow this exact action?"); } });
};
TS
mkdir "$work/brainstorming"
cat > "$work/brainstorming/SKILL.md" <<'SKILL'
---
name: brainstorming
description: Compare alternatives.
disable-model-invocation: true
---
Discuss alternatives together.
SKILL
mkdir "$work/review"
sed s/brainstorming/review/g "$work/brainstorming/SKILL.md" > "$work/review/SKILL.md"
cat > "$work/sample.jsonl" <<'JSON'
{"type":"session","version":3,"id":"17a16803-7d14-4ece-b3a7-572b586b52de","timestamp":"2026-01-01T00:00:00Z","cwd":"/tmp"}
{"type":"message","id":"user","parentId":null,"timestamp":"2026-01-01T00:00:01Z","message":{"role":"user","content":"Which delivered price?","timestamp":1}}
{"type":"custom_message","id":"review","parentId":"user","timestamp":"2026-01-01T00:00:01Z","customType":"fixture-review","content":"private review fixture","display":true}
{"type":"message","id":"calls","parentId":"review","timestamp":"2026-01-01T00:00:02Z","message":{"role":"assistant","api":"anthropic-messages","provider":"fixture","model":"fixture","content":[{"type":"thinking","thinking":"**Checking the price evidence**\nNot a public heading."},{"type":"toolCall","id":"a","name":"read","arguments":{"path":"/tmp/brainstorming/SKILL.md"}},{"type":"toolCall","id":"b","name":"bash","arguments":{"command":"git status private command arguments"}},{"type":"toolCall","id":"c","name":"bash","arguments":{"command":"git status other private command arguments"}}],"stopReason":"toolUse","timestamp":2,"usage":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"totalTokens":0,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}}}}
{"type":"message","id":"skill","parentId":"calls","timestamp":"2026-01-01T00:00:02Z","message":{"role":"toolResult","toolCallId":"a","toolName":"read","content":[{"type":"text","text":"---\nname: brainstorming\ndescription: Compare alternatives.\n---\nPrivate skill instructions."}],"isError":false,"timestamp":2}}
{"type":"message","id":"shell1","parentId":"skill","timestamp":"2026-01-01T00:00:02Z","message":{"role":"toolResult","toolCallId":"b","toolName":"bash","content":[{"type":"text","text":"Raw command output."}],"isError":false,"timestamp":2}}
{"type":"message","id":"shell2","parentId":"shell1","timestamp":"2026-01-01T00:00:02Z","message":{"role":"toolResult","toolCallId":"c","toolName":"bash","content":[{"type":"text","text":"More raw command output."}],"isError":false,"timestamp":2}}
{"type":"message","id":"reply","parentId":"shell2","timestamp":"2026-01-01T00:00:02Z","message":{"role":"assistant","api":"anthropic-messages","provider":"fixture","model":"fixture","content":[{"type":"text","text":"Original evidence."}],"stopReason":"stop","timestamp":2,"usage":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"totalTokens":0,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}}}}
{"type":"custom_message","id":"mark","parentId":"reply","timestamp":"2026-01-01T00:00:03Z","customType":"pi-custom:work-result","content":"Result","display":true,"details":{"entryId":"reply","assessment":"Partial"}}
{"type":"custom","id":"display","parentId":"mark","timestamp":"2026-01-01T00:00:04Z","customType":"pi-custom:chat-reply","data":{"entryId":"reply","result":{"text":"Delivery unknown.\n\n[Invoice](https://example.test/invoice)\n\n| Page | Price |\n|---|---|\n| A | $14 |\n\n## What I checked\n\nInvoice total verified.","tokens":10,"elapsedMs":8,"fallback":false}}}
JSON
cd "$work"
tmux -S "$socket" -f /dev/null new-session -d -x 32 -y 24 -s test "$pi" --model fixture/fixture --offline --no-approve --no-extensions --no-mcp --no-skills --skill "$work/brainstorming" --skill "$work/review" --no-tools --no-context-files --session "$work/sample.jsonl" -e "$work/extension.ts"
screen() { tmux -S "$socket" capture-pane -t test -p; }
wait_for() {
  for ((i=0; i<100; i++)); do
    if [[ ${2:-visible} = hidden ]]; then
      if ! screen | grep -Fq "$1"; then return; fi
    elif screen | grep -Fq "$1"; then return; fi
    sleep 0.1
  done
  screen >&2; echo "Missing screen text: $1" >&2; return 1
}
wait_for 'Delivery unknown.'
wait_for 'Invoice'
wait_for 'Price'
wait_for '[+ Show details]'
! screen | grep -Fq 'https://example.test/invoice' || exit 1
! screen | grep -Fq 'Invoice total verified.' || exit 1
! screen | grep -Fq 'Original evidence.' || exit 1
tmux -S "$socket" send-keys -t test -l '/chat details'
tmux -S "$socket" send-keys -t test Enter
wait_for '[- Hide details]'
wait_for 'Invoice total verified.'
tmux -S "$socket" send-keys -t test -l '/chat details'
tmux -S "$socket" send-keys -t test Enter
wait_for '[+ Show details]'
tmux -S "$socket" send-keys -t test -l /chatquestion
tmux -S "$socket" send-keys -t test Enter
wait_for 'Review request'
tmux -S "$socket" send-keys -t test Escape
wait_for 'Review request' hidden
wait_for 'Delivery unknown.'
tmux -S "$socket" send-keys -t test -l /chat
tmux -S "$socket" send-keys -t test Enter
wait_for 'Original evidence.'
! screen | grep -Fq 'Delivery unknown.' || exit 1
tmux -S "$socket" send-keys -t test -l '/name Manual pin'
tmux -S "$socket" send-keys -t test Enter
wait_for 'Session name set: Manual pin'
grep -Eq '"type":"session_info".*"name":"Manual pin"' "$work/sample.jsonl"
[[ $(tmux -S "$socket" display-message -t test -p '#{pane_title}') == *'Manual pin'* ]]
tmux -S "$socket" send-keys -t test -l '/name reset'
tmux -S "$socket" send-keys -t test Enter
wait_for 'Session name cleared'
grep -Eq '"type":"session_info".*"name":""' "$work/sample.jsonl"
[[ $(tmux -S "$socket" display-message -t test -p '#{pane_title}') != *'Manual pin'* ]]
printf '32×24 packaged Pi: Markdown Chat, details, native confirmation, Full view and naming verified offline.\n'
tmux -S "$socket" resize-window -t test -x 100 -y 32
tmux -S "$socket" send-keys -t test -l /chat
tmux -S "$socket" send-keys -t test Enter
wait_for '▸ Read the brainstorming skill. Checked for uncommitted changes.'
wait_for '3 steps'
! screen | grep -Fq '✓ Read the brainstorming skill.' || exit 1
wait_for 'Jobs · 1 running'
wait_for 'Goal · Running task'
wait_for 'Result · Waiting for checks'
wait_for 'Permission review · Confirmed'
wait_for 'Result · Partial'
! screen | grep -Fq 'private review fixture' || exit 1
wait_for 'Checking the price evidence' hidden
tmux -S "$socket" send-keys -t test C-o
wait_for '✓ Read the brainstorming skill.'
wait_for '✓ Checked for uncommitted changes.'
[[ $(screen | grep -Fc '✓ Checked for uncommitted changes.') == 2 ]]
! screen | grep -Eq 'Checking the price evidence|private command arguments|raw command output|Private skill instructions|Not a public heading' || exit 1
tmux -S "$socket" send-keys -t test C-o
wait_for '✓ Checked for uncommitted changes.' hidden
wait_for '▸ Read the brainstorming skill. Checked for uncommitted changes.'
wait_for '3 steps'
! screen | grep -Fq '✓ Read the brainstorming skill.' || exit 1
tmux -S "$socket" send-keys -t test -l /chatnotice
tmux -S "$socket" send-keys -t test Enter
wait_for 'Blocked bash. See /permissions for details.'
! screen | grep -Fq 'private command arguments' || exit 1
printf 'Packaged Pi: Ctrl+O expands and collapses the Chat process without exposing raw tool output.\n'
tmux -S "$socket" send-keys -t test -l 'Read the notes and /brnstr'
wait_for 'skill:brainstorming'
tmux -S "$socket" send-keys -t test Tab
wait_for 'Read the notes and /skill:brainstorming'
printf 'Packaged Pi: fuzzy inline skill suggestion and Tab replacement verified offline.\n'
tmux -S "$socket" send-keys -t test C-u
tmux -S "$socket" send-keys -t test -l '/brnstr'
wait_for 'skill:brainstorming'
tmux -S "$socket" send-keys -t test Tab
wait_for '/skill:brainstorming'
tmux -S "$socket" send-keys -t test -l '/rvw'
wait_for 'skill:review'
tmux -S "$socket" send-keys -t test Tab
wait_for '/skill:brainstorming /skill:review'
