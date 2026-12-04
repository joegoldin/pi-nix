import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

const modules = process.argv[2];
const load = (path) => import(pathToFileURL(`${modules}/${path}`));
const { InteractiveMode } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js");
const { initTheme } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
const { Text, TuiAltScreen, TuiMainScreen, visibleWidth } = await load("@earendil-works/pi-tui/dist/index.js");
initTheme("dark", false);

function start(Host) {
  const renderer = new Host({ columns: 80, rows: 25 });
  const layout = new Text("Normal UI", 0, 0);
  renderer.addChild(layout);
  let renders = 0;
  renderer.requestRender = () => { renders++; };
  renderer.setLayoutRoot?.(layout);
  const host = Object.assign(Object.create(InteractiveMode.prototype), {
    renderer, fullscreenLayoutRoot: layout,
  });
  host.startStartupAnimation();
  return { host, renderer, renderCount: () => renders };
}

function centered(renderer) {
  const { columns, rows } = renderer.terminal;
  const lines = renderer.render(columns).map(stripVTControlCharacters);
  const row = Math.floor((rows - 1) / 2);
  assert.equal(lines.length, row + 1);
  assert(lines.slice(0, row).every(line => line === ""), "normal UI must not render behind the splash");
  const line = lines[row];
  assert.equal(line.length - line.trimStart().length, Math.floor((columns - visibleWidth(line.trimStart())) / 2));
  assert(visibleWidth(line) <= columns);
  return line;
}

const regular = start(TuiMainScreen);
assert.equal(regular.host.stopStartupAnimation, undefined);
assert.match(regular.renderer.render(80).join(""), /Normal UI/);
const { host, renderer, renderCount } = start(TuiAltScreen);
try {
  assert.match(centered(renderer), /Waking up Pi…/);
  renderer.terminal.columns = 4;
  renderer.terminal.rows = 3;
  assert.match(centered(renderer), /✦/);
  renderer.terminal.columns = 1;
  renderer.terminal.rows = 1;
  assert.equal(centered(renderer), "✦");
  renderer.terminal.columns = 51;
  renderer.terminal.rows = 12;
  const firstFrame = centered(renderer);
  const deadline = Date.now() + 1500;
  while (centered(renderer) === firstFrame && Date.now() < deadline) await Bun.sleep(20);
  assert.notEqual(centered(renderer), firstFrame, "the star should move while startup is pending");
} finally {
  host.stopStartupAnimation();
}
assert.match(renderer.render(80).join(""), /Normal UI/, "handoff must restore the live layout");
const rendersAfterStop = renderCount();
await Bun.sleep(180);
assert.equal(renderCount(), rendersAfterStop, "animation must not repaint after handoff");

const withDialog = start(TuiAltScreen);
Object.assign(withDialog.host, {
  extensionDialogs: [], disposeActiveSelector() {}, showTopExtensionDialog() {
    assert.match(withDialog.renderer.render(80).join(""), /Normal UI/, "the editor slot must be visible for a startup dialog");
  },
});
withDialog.host.pushExtensionDialog(new Text("Answer me", 0, 0));
assert.equal(withDialog.host.stopStartupAnimation, undefined);
console.log("Fullscreen startup centers, animates, and yields to the normal UI or a startup dialog");
