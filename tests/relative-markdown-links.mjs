import assert from "node:assert/strict";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";

const modules = process.argv[2];
const load = (path) => import(pathToFileURL(`${modules}/@earendil-works/${path}`).href);
const { InteractiveMode } = await load("pi-coding-agent/dist/modes/interactive/interactive-mode.js");
const { initTheme, getMarkdownTheme } = await load("pi-coding-agent/dist/modes/interactive/theme/theme.js");
const { Markdown, setCapabilityOverrides } = await load("pi-tui/dist/index.js");
initTheme("dark", false);
setCapabilityOverrides({ hyperlinks: true });

let cwd = "/work/A #1";
const mode = {
  sessionManager: { getCwd: () => cwd },
  settingsManager: { getCodeBlockIndent: () => 0 },
};
const getTheme = () => InteractiveMode.prototype.getMarkdownThemeWithSettings.call(mode);
const targets = (markdown, theme = getTheme()) => Array.from(
  new Markdown(markdown, 0, 0, theme).render(400).join("\n").matchAll(/\x1b\]8;;([^\x1b]+)\x1b\\/g),
  (match) => match[1],
);

const relative = "[Preview](.pi/todo/desktop-ui.ifYDZM4o/caption-dual.png)";
assert.deepEqual(targets(relative), ["file:///work/A%20%231/.pi/todo/desktop-ui.ifYDZM4o/caption-dual.png"]);
assert.deepEqual(targets("[Source](modules/home/rex-listed.nix#L3)"), ["file:///work/A%20%231/modules/home/rex-listed.nix?line=3"]);
assert.deepEqual(targets("[Docs](../docs/with%20space%23.md#L5)"), ["file:///work/docs/with%20space%23.md?line=5"]);
assert.deepEqual(targets("[Range](/tmp/log.txt#L12C4-L16C9) [Absolute](file:///tmp/log.txt#L24)"),
  ["file:///tmp/log.txt?line=12&column=4", "file:///tmp/log.txt?line=24"]);
assert.deepEqual(targets("[Home source](~/source.ts#L5-L8)"), [pathToFileURL(`${homedir()}/source.ts`).href + "?line=5"]);
assert.deepEqual(targets("[Web lines](https://example.com/src.ts#L3) [Remote file](file://other-host/tmp/src.ts#L3)"),
  ["https://example.com/src.ts#L3", "file://other-host/tmp/src.ts#L3"]);
assert.deepEqual(targets("[Section](README.md#usage) [Encoded hash](src%23L3.ts) [Anchor only](#L3) [Invalid](/tmp/log.txt#L0)"),
  ["file:///work/A%20%231/README.md#usage", "file:///work/A%20%231/src%23L3.ts", "#L3", "file:///tmp/log.txt#L0"]);
assert.deepEqual(targets("[Log](/tmp/log.txt)"), ["file:///tmp/log.txt"]);
assert.deepEqual(targets("[Home](~/Downloads)"), [pathToFileURL(`${homedir()}/Downloads`).href]);
assert.deepEqual(targets("[Authorize](https://auth.example/authorize?client_id=test)"), ["https://auth.example/authorize?client_id=test"]);
assert.deepEqual(targets("[Mail](mailto:foo@example.com) [File](file:///tmp/test) [Section](#usage) [Network](//example.org/file)"),
  ["mailto:foo@example.com", "file:///tmp/test", "#usage", "//example.org/file"]);
assert.deepEqual(targets("`[Code](./x)`\n\n```md\n[Code](./x)\n```"), []);
assert.deepEqual(targets("[Reference][docs]\n\n[docs]: ./README.md"), ["file:///work/A%20%231/README.md"]);
assert.deepEqual(targets(relative, getMarkdownTheme()), [pathToFileURL(`${process.cwd()}/.pi/todo/desktop-ui.ifYDZM4o/caption-dual.png`).href]);

for (const theme of [getTheme(), getMarkdownTheme(cwd)]) {
  const expected = "file:///work/A%20%231/copilot/services/sla_calendar.py?line=15";
  for (const href of ["copilot/services/sla_calendar.py:15", "copilot/services/sla_calendar.py#L15", "copilot/services/sla_calendar.py?line=15"]) {
    assert.deepEqual(targets(`[\`copilot/services/sla_calendar.py:15\`](${href})`, theme), [expected]);
  }
  assert.deepEqual(targets("[documented projection rebuild](runbook.md:15:2)", theme), ["file:///work/A%20%231/runbook.md?line=15&column=2"]);
  assert.deepEqual(targets("[literal](./name%3A15)", theme), ["file:///work/A%20%231/name%3A15"]);
}

const previous = getTheme();
cwd = "/other/session";
assert.deepEqual(targets("[New](README.md)"), ["file:///other/session/README.md"]);
assert.deepEqual(targets("[Old](README.md)", previous), ["file:///work/A%20%231/README.md"]);

setCapabilityOverrides({ hyperlinks: false });
assert.match(new Markdown("[Docs](./README.md)", 0, 0, getTheme()).render(100).join("\n"), /\(\.\/README\.md\)/);
console.log("PASS: Pi emits absolute Markdown file links and preserves local line positions in editor syntax");
