import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const [modules, custom, permission] = process.argv.slice(2);
const load = path => import(pathToFileURL(path));
const mode = `${modules}/@earendil-works/pi-coding-agent/dist/modes/interactive`;
const { getMarkdownTheme, setTerminalColors, setThemeInstance, loadThemeFromPath } = await load(`${mode}/theme/theme.js`);
const { BashExecutionComponent } = await load(`${mode}/components/bash-execution.js`);
const { InteractiveMode } = await load(`${mode}/interactive-mode.js`);
const { AssistantMessageComponent } = await load(`${mode}/components/assistant-message.js`);
const { visibleWidth } = await load(`${modules}/@earendil-works/pi-tui/dist/index.js`);
const { Framed } = await load(`${custom}/ui/frame.ts`);
const { messageLines } = await load(`${custom}/intercom/render.ts`);
const { Framed: Permission } = await load(permission);
const content = { render: () => ["Plain text"], invalidate() {} };
const peer = { from: { id: "test", name: "Rae" }, message: { content: { text: "Plain text" } } };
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
    shell.setComplete(0, false);
    assert.equal(header(800), header(1040), "finished Shell must not animate");
    for (const [title, role, draw] of [
      ["Shared", "accent", w => new Framed(content, "Shared", theme).render(w)],
      ["Permission", "warning", w => new Permission(content, "Permission", theme).render(w)],
      ["Rae", "customMessageLabel", w => messageLines(peer, w, true, theme)],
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
