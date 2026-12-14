import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const [modules, custom, permission] = process.argv.slice(2);
const load = path => import(pathToFileURL(path));
const mode = `${modules}/@earendil-works/pi-coding-agent/dist/modes/interactive`;
const { getMarkdownTheme, setTerminalColors, setThemeInstance, loadThemeFromPath } = await load(`${mode}/theme/theme.js`);
const { BashExecutionComponent } = await load(`${mode}/components/bash-execution.js`);
const { InteractiveMode } = await load(`${mode}/interactive-mode.js`);
const { AssistantMessageComponent } = await load(`${mode}/components/assistant-message.js`);
const { Container, Text, visibleWidth } = await load(`${modules}/@earendil-works/pi-tui/dist/index.js`);
const { Framed } = await load(`${custom}/ui/frame.ts`);
const { messageComponent } = await load(`${custom}/intercom/render.ts`);
const { Framed: Permission } = await load(permission);
const content = { render: () => ["Plain text"], invalidate() {} };
const peer = { from: { id: "test", name: "Rae" }, message: { content: { text: "Plain text" } } };
// A background pane may report palette slots but omit its actual default background.
const unreported = loadThemeFromPath(`${mode}/theme/dark.json`, "truecolor");
for (const report of [{}, {foreground: {r:235,g:219,b:178}}]) {
  setTerminalColors(report);
  for (const rim of [false, true]) assert.equal(unreported.panelFill("error", rim), "\x1b[49m");
}
const { InteractiveThemeController } = await load(`${mode}/theme/theme-controller.js`);
const { TuiAltScreen } = await load(`${modules}/@earendil-works/pi-tui/dist/index.js`);
const tui = new TuiAltScreen({columns:80, rows:30, write(){}}, false);
const replies = [{}, {background:{r:29,g:32,b:33}}];
let queries = 0;
tui.queryTerminalColors = async () => replies[queries++];
tui.invalidate = tui.requestRender = () => {};
const controller = new InteractiveThemeController(tui, {
  getSettingsManager: () => ({getThemeSetting: () => "dark"}), showError: assert.fail, onChanged() {},
});
controller.applyFromSettings();
await controller.waitForTerminalColors();
assert.equal(unreported.panelFill("error", false), "\x1b[49m");
assert.deepEqual(tui.handleViewportInput("\x1b[I"), {consume:true});
await controller.waitForTerminalColors();
assert.match(unreported.panelFill("error", false), /^\x1b\[48;2;/);
tui.handleViewportInput("\x1b[I");
assert.equal(queries, 2, "known backgrounds need no focus retry");
controller.dispose();
assert.equal(tui.onTerminalFocus, undefined);
const silent = new InteractiveThemeController(tui, {
  getSettingsManager: () => ({getThemeSetting: () => "light"}), showError: assert.fail, onChanged() {},
});
let unanswered = 0;
tui.queryTerminalColors = async () => { unanswered++; return {}; };
silent.applyFromSettings();
await silent.waitForTerminalColors();
for (let i = 0; i < 3; i++) {
  tui.handleViewportInput("\x1b[I");
  await silent.waitForTerminalColors();
}
assert.equal(unanswered, 2, "unanswered queries are not repeated on every focus");
assert.equal(unreported.panelFill("error", true), "\x1b[49m");
silent.dispose();
const now = Date.now;
for (const [name, background] of [["dark", { r: 29, g: 32, b: 33 }], ["light", { r: 255, g: 255, b: 255 }]]) {
  setTerminalColors({ background });
  const theme = loadThemeFromPath(`${mode}/theme/${name}.json`, "truecolor");
  setThemeInstance(theme);
  const shell = new BashExecutionComponent("printf hello", { requestRender() {} });
  try {
    let guide;
    InteractiveMode.prototype.showShortcutGuide.call({
      getHotkeysMarkdown: () => "Ctrl+O expands details", getMarkdownThemeWithSettings: getMarkdownTheme,
      ui: {terminal:{rows:32}, requestRender(){}, showOverlay(component) { guide = component; return {hide(){}}; }},
    });
    const result = new AssistantMessageComponent({role:"assistant", content:[{type:"text", text:"Saved evidence."}]});
    result.setWorkResult("Result · Partial");
    const header = (ms, width = 54) => { Date.now = () => ms; return shell.render(width).find(line => line.includes("╭")); };
    assert.notEqual(header(800), header(1040), "working Shell animates its title");
    const firstHeight = shell.render(54).length;
    shell.appendOutput("First chunk\nSecond chunk\nThird chunk");
    const running = shell.render(54);
    assert(running.length > firstHeight && running.some(row => row.includes("Third chunk")) && running.some(row => row.includes("╰")), "Shell grows before completion");
    shell.setComplete(0, false);
    assert.equal(header(800), header(1040), "finished Shell must not animate");
    // Bolt #339: the writable output field is not the mounted display. Copy must follow the latter too.
    const mounted = shell.contentContainer;
    const replacement = new Container();
    shell.contentContainer = replacement;
    shell.appendOutput("\nreplacement-only output");
    shell.addChild(new Text("extension row", 0, 0));
    const framed = shell.renderShared(54).join("\n");
    assert.match(framed, /Third chunk/);
    assert.match(framed, /extension row/);
    assert.doesNotMatch(framed, /replacement-only output/);
    assert.match(replacement.render(52).join("\n"), /replacement-only output/);
    assert.equal(shell.getSelectionLayout().component, mounted);
    // Streaming alone is not a Result classification. Never flash a provisional box around ordinary prose.
    const plain = new AssistantMessageComponent(), marked = new AssistantMessageComponent();
    marked.setWorkResult("Result");
    let lastHeight = 0;
    for (const text of ["First chunk", "First chunk\n\n**Second** paragraph"]) {
      const message = {role:"assistant", content:[{type:"text", text}]};
      plain.updateContent(message, true);
      assert(!plain.render(54).some(row => row.includes("╭")));
      marked.updateContent(message, true);
      const rows = marked.render(54);
      assert.equal(rows.filter(row => row.includes("╭")).length, 1);
      assert(rows.some(row => row.includes("╰")) && rows.length > lastHeight);
      lastHeight = rows.length;
    }
    const receipt = messageComponent(peer, { expanded:false }, theme);
    for (const width of [22,54,100]) {
      const rows = receipt.render(width);
      assert.equal(rows.length, 2);
      assert(rows.every(row => visibleWidth(row) <= width));
      assert(rows[0].includes("Intercom") && rows[1].includes("Plain text"));
    }
    for (const [title, role, draw] of [
      ["Shared", "accent", w => new Framed(content, "Shared", theme).render(w)],
      ["Permission", "warning", w => new Permission(content, "Permission", theme).render(w)],
      ["Shell", "borderMuted", w => shell.render(w)],
      ["Keyboard shortcuts", "mdLink", w => guide.render(w)],
      ["Result · Partial", "warning", w => {
        const rows = result.render(w);
        return rows.slice(rows.findIndex(row => row.includes("╭")), rows.findIndex(row => row.includes("╰")) + 1);
      }],
    ]) {
      const paper = theme.panelFill(role, false), rim = theme.panelFill(role, true);
      assert.notEqual(paper, rim);
      for (const width of [22, 54, 100]) {
        const rows = draw(width).filter(Boolean), top = rows[0];
        assert(rows.every(row => visibleWidth(row) === width), `${title}: resize`);
        const label = title === "Keyboard shortcuts" && width < 23 ? "Shortcuts" : title;
        assert(top.includes(label) && top.includes("\x1b[1m"), `${title}: bold label`);
        assert(top.startsWith(rim) && top.includes(paper) && top.lastIndexOf(rim) > top.indexOf(paper), `${title}: title uses body, rules use rim`);
        assert(rows.slice(1,-1).every(row => row.includes(paper) && row.startsWith(rim)), `${title}: body and sides`);
        // Saved replies retain their OSC 133 zone markers before the first painted cell.
        const zone = title === "Result · Partial" ? "\x1b]133;B\x07\x1b]133;C\x07" : "";
        assert(rows.at(-1).startsWith(zone + rim), `${title}: lower rim`);
      }
    }
  } finally { Date.now = now; shell.setComplete(0, false); }
}
console.log("Packaged dark/light frame paints, titles, resizing and Shell animation passed");
