import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const [adapter, modules] = process.argv.slice(2);
const load = path => import(pathToFileURL(path));
const dir = `${modules}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme`;
const { setTerminalColors, setThemeInstance, loadThemeFromPath } = await load(`${dir}/theme.js`);
const { visibleWidth, stripTerminalSequences } = await load(`${modules}/@earendil-works/pi-tui/dist/index.js`);
const { createMcpPanel } = await load(`${adapter}/mcp-panel.ts`);
const { createMcpSetupPanel } = await load(`${adapter}/mcp-setup-panel.ts`);
const { formatMcpFooterStatus } = await load(`${adapter}/utils.ts`);
// The idle badge counts connections, not healthy servers: lazy servers can be enabled but idle.
assert.equal(formatMcpFooterStatus({}, 4, 0, 0), "MCP 0/4");
assert.equal(formatMcpFooterStatus({}, 4, 2, 3), "MCP 3/4");
assert.equal(formatMcpFooterStatus({}, 0, 0, 0), undefined);
assert.equal(formatMcpFooterStatus({settings: {mcpFooterStatus: "off"}}, 4, 0, 1), undefined);
assert.match(formatMcpFooterStatus({settings: {mcpFooterStatus: "full"}}, 4, 2, 1), /4 servers enabled .*1 connected.*2 disabled/);
const discovery = { sources: [], imports: [], hostConfigs: [], knownServerPresets: [], conflicts: [], repoPrompt: {}, totalServerCount: 0 };
const tui = { requestRender() {}, terminal: { rows: 32 } };
for (const name of ["dark", "light"]) {
  setTerminalColors({background: name === "dark" ? {r:29,g:32,b:33} : {r:255,g:255,b:255}});
  const theme = loadThemeFromPath(`${dir}/${name}.json`, "truecolor");
  setThemeInstance(theme);
  for (const panel of [createMcpPanel({mcpServers:{}}, null, new Map(), {}, tui, () => {}, {theme}),
    createMcpSetupPanel(discovery, {}, {mode:"empty", onboardingState:{}, theme}, tui, () => {})]) {
    try {
      for (const width of [22,24,54,100]) {
        const rows = panel.render(width);
        assert(rows.every(row => visibleWidth(row) === width));
        assert(stripTerminalSequences(rows[0]).includes("MCP"));
        assert(rows[0].includes(theme.panelFill("mdLink", true)) && rows[0].includes(theme.panelFill("mdLink", false)));
        assert(rows.some(row => stripTerminalSequences(row).startsWith("│") && row.includes(theme.panelFill("mdLink", false))));
      }
      if (stripTerminalSequences(panel.render(54)[0]).includes("MCP setup")) {
        assert.deepEqual(panel.render(0), []);
        for (const width of [1, 6, 7, 12]) assert(panel.render(width).every(row => visibleWidth(row) === width));
      }
    } finally { panel.dispose(); }
  }
}
console.log("Packaged MCP manager and setup: real borders, titles and body paint on dark/light themes");
