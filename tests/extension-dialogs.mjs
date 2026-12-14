import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const modules = process.argv[2];
const load = (path) => import(pathToFileURL(`${modules}/${path}`));
const { InteractiveMode } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js");
const { initTheme } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
initTheme("dark", false);
const editor = { text: "draft", getText() { return this.text; }, setText(text) { this.text = text; } };
const container = { children: [editor], clear() { this.children = []; }, addChild(c) { this.children.push(c); } };
const mode = Object.assign(Object.create(InteractiveMode.prototype), {
  editor, editorContainer: container, extensionDialogs: [],
  ui: { setFocus() {}, requestRender() {} }, keybindings: {}, disposeActiveSelector() {},
  programStatus: { setBlocked() {} }, extensionOverlays: new Map(), nextBlockingOverlayId: 0,
});
const api = mode.createExtensionUIContext();
// The measurement includes the live editor-slot dialog, below-editor widgets,
// and footer, so side panels never cover input as it grows.
mode.ui.terminal = { columns: 100, rows: 40 };
mode.editorContainer.render = () => ["editor", "editor", "editor"];
mode.widgetContainerBelow = { render: () => ["widget"] };
mode.footerContainer = { render: () => ["footer", "footer"] };
assert.equal(api.getInputDockHeight(), 6);
mode.editorContainer.render = () => Array(9).fill("multiline editor");
assert.equal(api.getInputDockHeight(), 12);
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
let finishQuestion;
const question = { render: () => ["QUESTION"], invalidate() {}, dispose() {} };
const pendingQuestion = api.custom((_tui, _theme, _kb, done) => { finishQuestion = done; return question; });
await flush();
assert.equal(container.children[0], question);
const permission = api.confirm("Concurrent child permission", "Allow the operation?");
await flush();
assert.notEqual(container.children[0], question, "Nested permission must be answerable while its parent waits");
assert.equal(mode.extensionDialogs.length, 2);
container.children[0].handleInput("\x1b");
assert.equal(await permission, false, "Cancelling permission must not grant authority");
assert.equal(container.children[0], question, "The unanswered question must return intact");
finishQuestion("answer");
assert.equal(await pendingQuestion, "answer");
assert.equal(container.children[0], editor);
assert.equal(editor.text, "draft");

// A failed custom factory must leave subsequent dialogs usable.
await assert.rejects(api.custom(() => { throw new Error("factory failed"); }), /factory failed/);
const final = api.custom((_tui, _theme, _kb, done) => { done("next"); return question; });
assert.equal(await final, "next");
console.log("Native dialog stacking, nested permission cancellation, rejection recovery and draft preservation passed");

if (process.argv[3]) {
  const { registerAsk } = await import(pathToFileURL(process.argv[3]));
  let tool; const decisions = [];
  registerAsk({ on() {}, registerTool(value) { tool = value; }, appendEntry(...args) { decisions.push(args); }, events: { emit() {} } });
  const controller = new AbortController();
  const asking = tool.execute("question", { questions: [{ header: "Scratch", question: "Allow scratch writes?", options: [{ label: "Yes", description: "Allow only scratch writes." }, { label: "No", description: "Do not allow writes." }] }] }, controller.signal, undefined, { mode: "tui", hasUI: true, ui: api });
  await flush();
  const actions = [];
  Object.defineProperty(mode, "session", { value: {
    pendingMessageCount: 1, isCompacting: false, isStreaming: true,
    async abort() { controller.abort(); await asking; actions.push("aborted"); },
    async sendQueuedMessagesNow() { actions.push(controller.signal.aborted ? "sent" : "prioritized"); },
  } });
  mode.sendNowGeneration = 0;
  mode.updatePendingMessagesDisplay = () => {};
  mode.showError = (message) => { throw new Error(message); };
  const activeQuestion = container.children[0];
  await mode.handleSendQueuedNow();
  assert.equal(controller.signal.aborted, false, "Ctrl+Enter must not cancel a waiting questionnaire");
  assert.equal(container.children[0], activeQuestion);
  assert.deepEqual(actions, ["prioritized"]);
  assert.deepEqual(decisions, [], "Safe queue delivery must not answer the question");
  actions.length = 0;
  const sending = mode.handleSendQueuedNow(true);
  const completed = await Promise.race([sending.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 1000))]);
  assert(completed, "Ctrl+Shift+Enter remained blocked waiting for an abandoned questionnaire");
  assert.deepEqual(actions, ["aborted", "sent"]);
  assert.equal((await asking).details.cancelled, true);
  assert.deepEqual(decisions, [], "Interrupted questions must not become approval records");
  assert.equal(container.children[0], editor);
  console.log("Safe send preserves the questionnaire; interrupt-and-send cancels it before sending queued input, without granting approval");
}

// A background editor-slot dialog must not steal input from a visible inspector.
const { TuiMainScreen, TuiAltScreen, Container } = await load("@earendil-works/pi-tui/dist/index.js");
for (const Host of [TuiMainScreen, TuiAltScreen]) {
  const terminal = { columns: 100, rows: 30, start() {}, stop() {}, write() {}, hideCursor() {}, showCursor() {} };
  const ui = new Host(terminal);
  ui.requestRender = () => {};
  const editor = { text: "draft", render: () => ["EDITOR"], invalidate() {}, getText() { return this.text; }, setText(text) { this.text = text; } };
  const editorContainer = new Container();
  editorContainer.addChild(editor);
  ui.addChild(editorContainer);
  ui.setFocus(editor);
  const host = Object.assign(Object.create(InteractiveMode.prototype), {
    editor, editorContainer, extensionDialogs: [], ui, keybindings: {}, disposeActiveSelector() {},
    programStatus: { setBlocked() {} }, extensionOverlays: new Map(), nextBlockingOverlayId: 0,
  });
  const api = host.createExtensionUIContext();
  let inspector;
  const inspection = api.custom((_ui, _theme, _keys, done) => {
    inspector = { render: () => ["INSPECTOR"], invalidate() {}, handleInput(key) { if (key === "\x1b") done("closed"); } };
    return inspector;
  }, { overlay: true });
  await flush();
  let answered = false;
  const permission = api.confirm("Background permission", "Allow?").then(value => { answered = true; return value; });
  await flush();
  assert.equal(ui.getFocusedComponent(), inspector, `${Host.name}: hidden prompt stole focus`);
  ui.handleTerminalInput("\r");
  await flush();
  assert.equal(answered, false, "Enter must not approve a hidden permission");
  const abort = new AbortController();
  const cancelled = api.confirm("Cancelled background prompt", "Allow?", { signal: abort.signal });
  await flush();
  abort.abort();
  assert.equal(await cancelled, false);
  assert.equal(ui.getFocusedComponent(), inspector, "Aborting a hidden prompt must leave inspector focused");
  let nestedHandle;
  nestedHandle = ui.showOverlay({ render: () => ["NESTED"], invalidate() {}, handleInput(key) { if (key === "\x1b") nestedHandle.hide(); } });
  ui.handleTerminalInput("\x1b");
  assert.equal(ui.getFocusedComponent(), inspector, "Nested overlay closes before inspector");
  ui.handleTerminalInput("\x1b");
  await flush();
  assert.equal(await inspection, "closed");
  assert.equal(answered, false, "Inspector Escape must not answer the hidden permission");
  assert.equal(ui.getFocusedComponent(), editorContainer.children[0], "Pending permission must receive focus after inspector closes");
  ui.handleTerminalInput("\x1b");
  assert.equal(await permission, false);
  assert.equal(ui.getFocusedComponent(), editor);
  assert.equal(editor.text, "draft");
  ui.stop();
}
console.log("Both TUI modes defer hidden permission input until the inspector closes");

// Non-modal side panels release input on a click in the main conversation,
// but clicks on a nested capturing dialog must not bypass that dialog.
{
  const ui = new TuiAltScreen({ columns: 100, rows: 30, start() {}, stop() {}, write() {}, hideCursor() {}, showCursor() {} });
  ui.requestRender = () => {};
  const mainKeys = [], sideKeys = [];
  const main = { render: () => ["MAIN"], invalidate() {}, handleInput: key => mainKeys.push(key) };
  const side = { render: () => ["SIDE", "SIDE INPUT"], invalidate() {}, handleInput: key => sideKeys.push(key),
    handleMouse: event => event.button === "left" ? { handled: true, focus: true } : undefined };
  ui.setFocus(main);
  const handle = ui.showOverlay(side, { width: "50%", anchor: "top-right", nonCapturing: true, unfocusOnOutsideClick: true });
  const paint = () => ui.compositeOverlays(Array(30).fill("MAIN"), 100, 30);
  const click = (x, y) => {
    ui.handleTerminalInput(`\x1b[<0;${x + 1};${y + 1}M`);
    ui.handleTerminalInput(`\x1b[<0;${x + 1};${y + 1}m`);
  };
  handle.focus(); paint();
  click(5, 5); // Main transcript, not just its editor.
  assert.equal(handle.isFocused(), false, "clicking the main panel must return input to main");
  ui.handleTerminalInput("m");
  assert.deepEqual(mainKeys, ["m"]);
  for (const y of [0, 1]) {
    click(75, y);
    assert.equal(handle.isFocused(), true, "both side history and side input can take focus");
    ui.handleTerminalInput("s");
    click(5, 28); // Main input dock.
    assert.equal(handle.isFocused(), false);
  }
  assert.deepEqual(sideKeys, ["s", "s"]);
  handle.focus();
  const nested = { render: () => ["PERMISSION"], invalidate() {} };
  const modal = ui.showOverlay(nested, { width: 20, anchor: "center" });
  paint(); click(5, 5);
  assert.equal(ui.getFocusedComponent(), nested, "outside clicks cannot escape a permission dialog");
  modal.hide(); handle.hide();
  assert.equal(ui.getFocusedComponent(), main);
}
console.log("Side-panel mouse focus, independent keyboard routing and nested modal protection passed");

// A side panel uses its handle for Alt+B. Neither that shortcut nor an exposed
// strip of its content may take input from a log or a newer capturing dialog.
if (process.argv[3]) {
  const { taskPanel } = await import(new URL("./bg-ui.ts", pathToFileURL(process.argv[3])));
  const ui = new TuiAltScreen({ columns: 90, rows: 30, write() {}, hideCursor() {}, showCursor() {} });
  ui.requestRender = () => {};
  const { registerBtw } = await import(new URL("./btw.ts", pathToFileURL(process.argv[3])));
  const { SessionManager } = await load("@earendil-works/pi-coding-agent/dist/index.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const cwd = mkdtempSync(join(tmpdir(), "btw-log-stack-"));
  try {
    const main = { render: () => ["main draft"], invalidate() {}, getText: () => "main draft" };
    const host = Object.assign(Object.create(InteractiveMode.prototype), { editor: main, ui, keybindings: {}, extensionOverlays: new Map(), nextBlockingOverlayId: 0, programStatus: { setBlocked() {} } });
    const ctx = { cwd, sessionManager: SessionManager.create(cwd, cwd), mode: "tui", ui: {
      ...host.createExtensionUIContext(), getInputDockHeight: () => 4, notify(message) { assert.fail(message); },
    } };
    let btw;
    registerBtw({ registerCommand(_name, command) { btw = command; }, on() {}, appendEntry() {} });
    ui.setFocus(main);
    const opened = btw.handler("new", ctx);
    await flush();
    const side = ui.getFocusedComponent();
    assert.notEqual(side, main);
    ui.handleTerminalInput("side draft");
    const theme = { fg: (_, text) => text, bold: text => text };
    const log = taskPanel("Logs · test", ["output"], [], theme, { height: () => 30, repaint() {} }, () => inspector.hide());
    const inspector = ui.showOverlay(log, { width: "90%", anchor: "center", modalInput: true });
    const paint = () => ui.compositeOverlays(Array(30).fill(""), 90, 30);
    const click = (x, y) => { ui.handleTerminalInput(`\x1b[<0;${x};${y}M`); ui.handleTerminalInput(`\x1b[<0;${x};${y}m`); };
    paint(); click(2, 2);
    assert.equal(ui.getFocusedComponent(), log, "an exposed part of /btw must not take the click");
    ui.handleTerminalInput("\x1b[<64;2;2M"); ui.handleTerminalInput("\x1bb");
    assert.equal(ui.getFocusedComponent(), log, "Alt+B must not raise /btw over the inspector");
    assert(side.render(90).join("\n").includes("side draft"));
    const nested = { render: () => ["other popup"], invalidate() {}, handleInput(key) { if (key === "\x1b") other.hide(); } };
    const other = ui.showOverlay(nested, { width: 20, anchor: "center" });
    paint(); inspector.focus(); click(2, 2); ui.handleTerminalInput("\x1bb");
    assert.equal(ui.getFocusedComponent(), nested);
    ui.handleTerminalInput("\x1b"); assert.equal(ui.getFocusedComponent(), log);
    ui.handleTerminalInput("\x1b"); assert.equal(ui.getFocusedComponent(), side);
    assert(side.render(90).join("\n").includes("side draft"));
    ui.handleTerminalInput("s");
    assert(side.render(90).join("\n").includes("side drafts"));
    ui.handleTerminalInput("\x1b"); await opened;
    assert.equal(ui.getFocusedComponent(), main);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
  console.log("Escape closes the nested dialog, then the job log, preserving the /btw draft and focus");
}
