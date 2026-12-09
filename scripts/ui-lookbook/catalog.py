"""Offline specimens. Each component appears in one domain; live is explicit."""
CHAT_QUESTION = 'How many plans would have passed the filter each hour?'
CHAT_ANSWER = (
    'The monthly filter would have hidden most of them at publication.\n\n'
    'fg|  Time (Central) │ Assigned │ Passed filter\n'
    'fg|  ───────────────┼──────────┼──────────────\n'
    'fg|  8 a.m.         │      300 │             9\n'
    'fg|  9 a.m.         │      300 │             9\n'
    'fg|  10 a.m.        │      300 │             3\n'
    'fg|  11 a.m.        │      300 │             0\n\n'
    'The live count can change after publication.\n'
    'choice|Open the unfiltered dashboard'
)
CHAT_DISCLOSURE = 'What I checked · Published batches and audit records'
CHAT_CHECKS = (
    '  Compared each published batch with audit records at its publication time.\n'
    '  Counted reviews on any plan on the account, as the filter does.\n'
    '  Could not verify the live count at the moment the dashboard was opened.'
)


def chat_disclosure_specimen(footer):
    return [('You', 'context', 'chat-user', False, CHAT_QUESTION),
            ('Every hour had 300 assigned plans.', 'fg', 'chat-assistant', False,
             CHAT_ANSWER + '\n\n' + footer)]

SKILL_CARD = '● Skill(finishing-a-development-branch)'
SKILL_PATH = '~/.agents/skills/finishing-a-development-branch/SKILL.md'
SKILL_DESCRIPTION = (
    'Integrate or retire a finished branch or jj stack and manage GitHub PR descriptions. '
    'Use when opening a PR, editing its description or attaching screenshots, merging, '
    'discarding a branch, or cleaning up its workspace.'
)
SKILL_BODY = (
    '\n'
    'key|     Finishing a Development Branch\n'
    '     Keep PR screenshots and Markdown drafts outside the worktree.\n'
    '     Publish images with gh pr create or gh pr edit and --attach.'
)

PAGES = [('Work',
  'Results and checkpoints',
  [('Result · Succeeded',
    'ok',
    'result',
    False,
    'Result navigation and Markdown copy passed in both terminal modes.\n'
    '\n'
    'Verification\n'
    '  Main screen   28 tests passed\n'
    '  Fullscreen    36 tests passed\n'
    '\n'
    'Copied text kept its line breaks and code fences at both tested widths. No changes were deployed.\n'
    'muted|/result  Jump to start'),
   ('Result · Failed',
    'bad',
    'result',
    False,
    'The requested check failed. Nothing was published.\nmuted|/result  Jump to start'),
   ('Result · Partial',
    'warn',
    'result',
    False,
    'warn|◐ Local checks passed; integration is unverified\nThe requested cross-platform build was unavailable.'),
   ('Interim result · Checking CI…',
    'accent',
    'result',
    False,
    'Local snapshots passed.\naccent|Still running: Linux integration'),
   ('Result update · Succeeded',
    'ok',
    'result',
    False,
    'The previously pending Linux check passed. This updates the interim report above.'),
   ('Result · Waiting for checks',
    'accent',
    'box',
    True,
    'Checking the narrow layout.\n'
    'accent|UI snapshots · ↻ Running · 14s\n'
    'ok|Markdown copy · ✓ Completed\n'
    '\n'
    'key|Alt+R  Show interim report\n'
    'muted|Checks will keep running.'),
   ('Result · Reviewing outcomes',
    'accent',
    'box',
    True,
    'bad|✕ Full suite · exit 1\nPi is checking which results change the report.')]),
 ('Work',
  'Goals and background work',
  [('Goal · Your turn',
    'warn',
    'box',
    False,
    'Resize the preview to 54 columns.\n'
    'key|Reply with the text that clips, or “fits”.\n'
    'muted|Meanwhile: snapshots are running.'),
   ('Goal · Building', 'accent', 'box', True, 'The Linux build is running. Pi will continue when it finishes.'),
   ('Goal · Waiting', 'accent', 'box', False, 'Next: Pi checks the service at the scheduled time.'),
   ('/goal status', 'fg', 'box', False, 'key|Objective: verify panel readability\nmuted|Turn 3 · budget 18k / 100k'),
   ('Goal complete', 'ok', 'box', False, 'Narrow and wide Result layouts verified.'),
   ('Goal blocked', 'bad', 'box', False, 'The test host is unavailable. Verification is paused.'),
   ('Automatic continuation', 'fg', 'plain', False, 'muted|▸ Goal continuation · Ctrl+O to expand'),
   ('Jobs dock and receipt',
    'fg',
    'plain',
    False,
    'accent|▾ Jobs · 1 running · 1 failed\n'
    '  Test browser Pi toolchain · × Failed · exit 1\n'
    '\n'
    '● Background(Test browser Pi toolchain)\n'
    'bad|  ⎿  × Failed · exit 1\n'
    'choice|     Logs · /logs bff694472'),
   ('/jobs',
    'accent',
    'box',
    False,
    'UI snapshots · Running · b012\nMarkdown copy · Completed · b013\nmuted|Select a job to inspect its logs'),
   ('/logs b013',
    'fg',
    'box',
    False,
    '   1  Checking wrapped Markdown…\nok|   2  PASS · selection text unchanged\nmuted|1–2/2 · Esc close')]),
 ('Work',
  'Tool output and review',
  [('Compact and folded',
    'fg',
    'plain',
    False,
    'ok|● Read(src/panel.ts) · 120 lines\n'
    'ok|● Find(**/*.test.ts) · 3 matches\n'
    'accent|● Grep(terminalTheme) · 2 matches\n'
    'muted|⎿  +8 lines · click or Ctrl+O'),
   ('Expanded tool card',
    'fg',
    'box',
    False,
    'key|● Read(src/panel.ts)\n  42 │ const title = panel.title;\n  43 │ return renderBox(title);\nmuted|Took 240ms'),
   ('Shell · bun test', 'fg', 'box', False, 'muted|$ bun test ui.test.ts\nok|✓ 12 passed\nmuted|Took 2s'),
   ('Update(src/ui.ts)',
    'fg',
    'plain',
    False,
    'ok|⎿  2 additions, 1 removal · click to expand\nok|● Write(docs/preview.md) · 18 lines'),
   ('Shell · build', 'bad', 'box', False, 'bad|✕ Exit 1 · missing fixture\nmuted|+12 output lines'),
   ('Collapsed exploration',
    'fg',
    'plain',
    False,
    'muted|▸ Thought for 19s, ran 3 commands, read 1 file\naccent|▾ Thinking for 4s, searching 2 paths…'),
   ('Expanded exploration',
    'fg',
    'box',
    False,
    'muted|∴ Check the current panel layout\n'
    'ok|● Read(src/frame.ts) · 60 lines\n'
    'ok|● Bash batch · 3 commands ran in parallel\n'
    'warn|⊘ Command blocked before execution'),
   ('Unified diff',
    'fg',
    'box',
    False,
    'muted|src/frame.ts · +1 −1\n'
    'context| 42 │ − const title = label;\n'
    'choice| 42 │ + const title = theme.accent(label);'),
   ('Side by side',
    'fg',
    'box',
    False,
    'muted|Before                   │ After\nfg|42 − title = label       │ 42 + title = fg(label)'),
   ('/changes',
    'choice',
    'box',
    False,
    'sel|› src/frame.ts       +1 −1\n  src/result.ts      +8 −2\nmuted|Enter Review diff · ↑↓ Select file · Esc Close'),
   ('Pi Lens · diagnostics',
    'warn',
    'box',
    False,
    'warn|△ src/panel.ts:24 · unused binding\nmuted|LSP checked 3 files'),
   ('Web search / fetch', 'fg', 'box', False, 'ok|● Search web · 3 results\naccent|  Pi theme schema · pi.dev'),
   ('MCP / codemode / generic',
    'fg',
    'box',
    False,
    'key|● Search tools · diagram layout\n  2 matching tools · inspect schema to continue')]),
 ('Interaction',
  'Questions and permissions',
  [('Question · Style · 1 / 2',
    'choice',
    'box',
    False,
    'Which panel fill should Pi use?\nsel|› Soft tint\n  No fill\n  Type something…'),
   ('Question · Surfaces · 2 / 2',
    'choice',
    'box',
    False,
    'Which surfaces should change?\n'
    'muted|2 selected\n'
    'sel|› ☑ Result\n'
    'choice|  ☑ Dialogs\n'
    '  ☐ Tool cards\n'
    'muted|Notes: Keep paragraph text at full contrast.\n'
    'key|Space Toggle · Tab Switch question · Esc Cancel'),
   ('Question · Pick a layout',
    'choice',
    'box',
    False,
    'sel|› Tinted fill       │ ╭─ Result ───────╮\n'
    '  Quiet fill        │ │ Report goes here │\n'
    '  Type something…   │ ╰──────────────────╯\n'
    'muted|↑↓  Choose   Enter  Confirm'),
   ('Approval needed',
    'warn',
    'box',
    False,
    'key|Run a command outside this worktree?\n'
    'muted|Scope: this invocation only · 30s to respond\n'
    'sel|› Allow once\n'
    '  Deny'),
   ('Request blocked',
    'bad',
    'box',
    False,
    'bad|Execution did not start.\nmuted|/permissions · View recorded decision'),
   ('/permissions',
    'choice',
    'box',
    False,
    'sel|› d1  Bash · denied · review available\n'
    '  d2  Read · timed out\n'
    '  d3  Path · hard restriction\n'
    'muted|↑↓ Select    Enter Inspect    Esc Close'),
   ('Review d1',
    'warn',
    'box',
    False,
    'Original action · Bash\nScope · one invocation\nkey|Allow once    Keep denied')]),
 ('Interaction',
  'Composer and input',
  [('Fullscreen composer',
    'fg',
    'box',
    False,
    'accent|⠹ Working…\n› Check copy behavior at 54 columns.▏\nmuted|[Pasted 24 lines] · paste again to expand'),
   ('Main-screen composer',
    'fg',
    'plain',
    False,
    '› Check copy behavior at 54 columns.▏\nmuted|Native selection · no frame'),
   ('Recording', 'accent', 'box', True, '› Add a test for\naccent|  wrapped markdown   ▂▄▆█'),
   ('Refining',
    'accent',
    'box',
    True,
    '› Add a test for\naccent|  wrapped Markdown   ⠋\nmuted|Ctrl+C keeps the live words'),
   ('/voice standalone', 'fg', 'plain', False, 'accent|Recording · Enter finish · Esc cancel'),
   ('Queued · 2 messages',
    'accent',
    'box',
    False,
    'accent|Steering     Also test long paths.\n'
    'Follow-up    Compare a light palette after this.\n'
    'muted|Alt+Up Edit · Ctrl+Enter Send next · Ctrl+Shift+Enter Abort then send'),
   ('Draft', 'fg', 'box', False, '› Also check…▏'),
   ('/stash · 3 drafts',
    'choice',
    'box',
    False,
    'sel|› 09:43  Compare narrow results\n'
    '  09:17  Check the light palette\n'
    'muted|Enter Restore · ↑↓ Select draft · Esc Close'),
   ('Ctrl+G · Chord hint', 'fg', 'plain', False, 'key|S  stash    U  unstash    L  list    C  copy    X  cut'),
   ('@ completion · FFF',
    'choice',
    'box',
    False,
    'sel|› src/ui/frame.ts             file\n'
    '  src/tools/work-result.ts     file\n'
    '  @session:6e19…               previous session'),
   ('Slash and skill completion',
    'choice',
    'box',
    False,
    'sel|› /changes      Review worktree changes\n'
    '  /context      Show context breakdown\n'
    '  /skill:rex    Rex terminal operations')]),
 ('Conversation',
  'Transcript and navigation',
  [('In the transcript',
    'fg',
    'plain',
    False,
    'key|↑ Result start\nkey|↑ Previous prompt    ↓ Latest prompt\naccent|↓ 2 new turns · Jump to latest message'),
   ('Run summary',
    'fg',
    'plain',
    False,
    'muted|Worked for 57s · done 11:11 AM · 1 shell still running\nbad|✕ Failed after 57s · provider disconnected'),
   ('Markdown in a result',
    'fg',
    'box',
    False,
    'accent|NOTE  Colors follow the active theme.\n'
    'accent|src/ui/frame.ts:24  ·  Open at source position\n'
    'muted|Check              │ Status\n'
    'ok|Markdown copy      │ Passed'),
   ('Code block · TypeScript',
    'fg',
    'box',
    False,
    "accent|const label = theme.fg('accent', title);\nsel|return label;"),
   ('Copy feedback', 'fg', 'plain', False, 'ok|✓ Copied selection · Markdown retained'),
   ('User prompt · 09:47',
    'fg',
    'box',
    False,
    'Preview tinted panels before changing the implementation.\nkey|↑ Jump to latest user prompt'),
   ('Transcript search',
    'choice',
    'box',
    False,
    'sel| tint  · 2 of 5 matches\nmuted|↑↓ Previous / next match · Esc Close'),
   ('Session picker',
    'choice',
    'box',
    False,
    'sel|› Theme previews · current worktree\n'
    '  Markdown copy · earlier session\n'
    'muted|/clone-session opens a separate conversation')]),
 ('Conversation',
  'Side threads and peers',
  [('btw · read-only · Contrast',
    'context',
    'box',
    False,
    'accent|You: What happens on a light theme?\n'
    'Pi: The background tint stays subtle and the text stays dark.\n'
    'key|› Compare the warning color▏\n'
    'muted|Alt+S Threads · Alt+B Focus · Ctrl+R Bring back'),
   ('Main prompt', 'fg', 'box', False, '› Draft stays here while the side conversation runs.'),
   ('Side conversations',
    'choice',
    'box',
    False,
    'sel|› Contrast · read-only · active\n'
    '  Terminal behavior · read-only\n'
    '  Theme implementation · editing\n'
    'muted|Alt+N New    Alt+F Fork    Alt+T Tool mode'),
   ('Intercom · Message',
    'context',
    'box',
    False,
    'key|From: snapshot-review\nThe narrow layout passed. The light fixture is still pending.'),
   ('/intercom · Peers', 'choice', 'box', False, 'sel|› snapshot-review   working\n  integration        idle'),
   ('Handover', 'context', 'plain', False, 'muted|Snapshot review · 1 finding · open peer session for detail')]),
 ('Workspace',
  'Context and planning',
  [('/context',
    'context',
    'box',
    False,
    'key|28.4k / 200k tokens · 14%\n'
    'accent|████░░░░░░░░░░░░░░░░\n'
    '  Messages 16.2k  ·  Tools 7.4k\n'
    '  System 3.1k    ·  Skills 1.7k'),
   ('@session reference',
    'context',
    'box',
    False,
    'key|Theme readability · previous session\nmuted|Asked to compare tinted terminal surfaces.'),
   ('MINIMAP · Luna',
    'context',
    'box',
    False,
    'accent|? ask    ◆ decision    • change\n'
    'muted|◇ check  ! issue       ✓ done\n'
    '  ◆ Use tinted surfaces · 8m ago\n'
    'ok|  ✓ Verified Markdown copy · 2m ago\n'
    'key|NOW  Compare Result verdicts\n'
    'muted|Idle · 1.2k tokens · $0.0042'),
   ('/minimap history',
    'context',
    'box',
    False,
    'sel|› 11:01  Call 8 · completed · 184 output tokens\n  11:00  Sidebar snapshot\n  10:58  Call 7 · canceled'),
   ('Open checklist',
    'choice',
    'box',
    False,
    'sel|› [Open] Theme lookbook · 2/4 done, 1 active\n  [Recent] Snapshots · 3/3 done'),
   ('Checklist preview',
    'fg',
    'box',
    False,
    'key|▾ Theme lookbook                  2/4 done\n'
    'ok|☑ #aa Inventory existing components\n'
    'accent|◩ #ab Review tinted mockups\n'
    '  □ #ac Choose final styles        π – review\n'
    'muted|Space Cycle · Enter Link · Ctrl+E Edit · Ctrl+X Quit')]),
 ('Workspace',
  'Settings and status',
  [('/ui · Pi settings',
    'choice',
    'box',
    False,
    'sel|› Tool cards           Compact\n'
    '  Group tool runs      On\n'
    '  Working shimmer      On\n'
    'muted|Enter Change value · ↑↓ Select setting · Esc Close'),
   ('Statusline · working',
    'accent',
    'plain',
    True,
    'accent|● Working · OpenAI · GPT-6.2 · medium\nmuted|~/Development/pi-nix · master · 14% context'),
   ('Statusline · waiting',
    'warn',
    'plain',
    False,
    'warn|◆ Waiting for your answer\nmuted|Weekly quota ▰▰▰▱▱▱▱▱ · /fast off'),
   ('Rex program state',
    'fg',
    'box',
    False,
    'accent|● Working · Running checks\nwarn|◆ Blocked · Approval needed\nok|✓ Idle · Result ready'),
   ('Model and speed',
    'choice',
    'box',
    False,
    'sel|› OpenAI · GPT-6.2\n  Cerebras · Qwen\nmuted|Reasoning: medium · Fast mode: off'),
   ('Toasts and external handoffs',
    'fg',
    'plain',
    False,
    'ok|✓ Browser opened\n'
    'accent|ⓘ Checklist preview closed · file unchanged\n'
    'warn|△ Viewer unavailable · path shown instead')]),
 ('Reference',
  'Help and color key',
  [('First launch or updated build',
    'fg',
    'plain',
    False,
    'Press ? in an empty prompt for shortcuts, then V for the visual key.'),
   ('? · Keyboard guide',
    'choice',
    'box',
    False,
    'key|Press ? in an empty prompt. V toggles the visual key.\n'
    'muted|Esc closes the guide. A question mark in your draft stays text.'),
   ('Ctrl+? · Shortcuts',
    'fg',
    'box',
    False,
    '  Ctrl+S   Stash or restore latest draft\n'
    '  Alt+I    Insert a literal tab\n'
    '  Alt+R    Show interim report when waiting'),
   ('Semantic roles',
    'fg',
    'box',
    False,
    'ok|Green   · confirmed success\n'
    'bad|Red     · failed or blocked\n'
    'warn|Amber   · attention or incomplete work\n'
    'accent|Teal    · activity in progress\n'
    'choice|Blue    · interactive choices and navigation\n'
    'context|Violet  · supporting context and references\n'
    'fg|Neutral · ordinary content\n'
    'muted|Diffs use + and − for edits, not success and failure.')]),
 ('Chat',
  'One live status',
  [('You', 'context', 'plain', False, 'Did the legacy redirect keep the filter?'),
   ('Tracing the dashboard redirect', 'accent', 'plain', True, ''),
   ('Status behavior', 'fg', 'plain', False,
    'muted|The same spinner row changes from “Checking the published batch” to'
    '\nmuted|“Tracing the dashboard redirect”. No trail of old statuses is left behind.'
    '\nmuted|The row disappears when the answer is ready.')]),
 ('Chat',
  'A · Evidence after the answer',
  [('You', 'context', 'plain', False, 'Did the legacy redirect keep the filter?'),
   ('The redirect dropped the filter.', 'fg', 'plain', False,
    'The monthly filter hid most of the assigned plans. The redirect did not carry it over.'
    '\nchoice|Open the unfiltered dashboard'
    '\n\nmuted|▸ What I checked'),
   ('Expanded state', 'fg', 'plain', False,
    'muted|▾ What I checked\n'
    '  Compared the 11 a.m. batch with audit records: 300 assigned, 0 passed the filter.\n'
    '  Checked the deployed redirect: it drops the query string.\n'
    '  Could not verify where the filter was added.')]),
 ('Chat',
  'B · Evidence before the answer',
  [('You', 'context', 'plain', False, 'Did the legacy redirect keep the filter?'),
   ('What I checked', 'fg', 'box', False,
    '  Compared the 11 a.m. batch with audit records: 300 assigned, 0 passed the filter.\n'
    '  Checked the deployed redirect: it drops the query string.\n'
    '  Could not verify where the filter was added.\n'
    'muted|▾ Collapse'),
   ('The redirect dropped the filter.', 'fg', 'plain', False,
    'The monthly filter hid most of the assigned plans. The redirect did not carry it over.'
    '\nchoice|Open the unfiltered dashboard')]),
 ('Chat',
  'C · Answer and table, sources tucked away',
  [('You', 'context', 'plain', False, CHAT_QUESTION),
   ('Every hour had 300 assigned plans.', 'fg', 'plain', False,
    CHAT_ANSWER + '\n\nmuted|▸ ' + CHAT_DISCLOSURE)]),
 ('Chat',
  'Combined 1/3 · Working',
  [('You', 'context', 'chat-user', False, CHAT_QUESTION),
   (('Checking published batches', 'Comparing audit timestamps'), 'accent', 'chat-assistant', True, '')]),
 ('Chat',
  'Combined 2/3 · Answer',
  [('You', 'context', 'chat-user', False, CHAT_QUESTION),
   ('Every hour had 300 assigned plans.', 'fg', 'chat-assistant', False,
    CHAT_ANSWER + '\n\nmuted|▸ ' + CHAT_DISCLOSURE)]),
 ('Chat',
  'Combined 3/3 · What I checked',
  [('You', 'context', 'chat-user', False, CHAT_QUESTION),
   ('Every hour had 300 assigned plans.', 'fg', 'chat-assistant', False,
    CHAT_ANSWER + '\n\nmuted|▾ ' + CHAT_DISCLOSURE + '\n' + CHAT_CHECKS)]),
 ('Chat',
  'Alternating backgrounds · Two turns',
  [('You', 'context', 'chat-user', False, 'Did the legacy redirect keep the filter?'),
   ('The redirect dropped the filter.', 'fg', 'chat-assistant', False,
    'It dropped the entire query string. I couldn’t verify where the filter was added.'
    '\nmuted|▸ What I checked · Deployed redirect'),
   ('You', 'context', 'chat-user', False, CHAT_QUESTION),
   ('Every hour had 300 assigned plans.', 'fg', 'chat-assistant', False,
    CHAT_ANSWER + '\n\nmuted|▸ ' + CHAT_DISCLOSURE)]),
 ('Chat',
  'Disclosure A · Compact button',
  chat_disclosure_specimen('choice|[ What I checked  ▾ ]')),
 ('Chat',
  'Disclosure A · Open',
  chat_disclosure_specimen('choice|[ What I checked  ▴ ]\n' + CHAT_CHECKS)),
 ('Chat',
  'Disclosure B · Named sources',
  chat_disclosure_specimen('muted|Sources: Published batches and audit records\n'
                           'choice|Show evidence  ▾')),
 ('Chat',
  'Disclosure C · Inline link',
  chat_disclosure_specimen('choice|+ Show verification details')),
 ('Chat',
  'Disclosure A2 · Filled button',
  chat_disclosure_specimen('button|What I checked  ▾')),
 ('Chat',
  'Disclosure A2 · Filled button open',
  chat_disclosure_specimen('button|What I checked  ▴\n' + CHAT_CHECKS)),
 ('Chat',
  'Disclosure C2 · Short text toggle',
  chat_disclosure_specimen('choice|[+ Show details]')),
 ('Chat',
  'Disclosure C2 · Short text toggle open',
  chat_disclosure_specimen('choice|[- Hide details]\n' + CHAT_CHECKS)),
 ('Skills',
  'A · Transcript card',
  [(SKILL_CARD, 'ok', 'tool-folded', False, SKILL_DESCRIPTION),
   (SKILL_CARD, 'ok', 'tool-open', False,
    f'muted|  ⎿  {SKILL_PATH}\n' + SKILL_BODY),
   (SKILL_CARD, 'ok', 'tool-open', False,
    'muted|  ⎿  Loaded via /skill:finishing-a-development-branch\n'
    f'muted|     {SKILL_PATH}\n' + SKILL_BODY)])]
