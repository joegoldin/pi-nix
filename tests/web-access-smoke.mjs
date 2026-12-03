import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [extension, modules] = process.argv.slice(2);
const root = await mkdtemp(join(tmpdir(), "pi-web-smoke-"));
process.env.HOME = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
await mkdir(process.env.PI_CODING_AGENT_DIR);
const originalFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error("Smoke checks must not make external requests"); };
try {
  const { DefaultResourceLoader, SettingsManager } = await import(pathToFileURL(join(modules, "@earendil-works/pi-coding-agent/dist/index.js")).href);
  const loader = new DefaultResourceLoader({ cwd: root, agentDir: process.env.PI_CODING_AGENT_DIR,
    settingsManager: SettingsManager.inMemory({ extensions: ["-builtin:mcp"] }), additionalExtensionPaths: [extension] });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  const tools = loader.getExtensions().extensions.flatMap(ext => [...ext.tools.values()].map(tool => tool.definition));
  for (const name of ["web_search", "source_check", "fetch_content", "get_search_content"]) {
    assert(tools.some(tool => tool.name === name), `Missing ${name}`);
  }
  const fetch = tools.find(tool => tool.name === "fetch_content");
  assert(!fetch.parameters.properties.fields, "Cloudflare extraction must stay opt-in");
  const mode = join(modules, "@earendil-works/pi-coding-agent/dist/modes/interactive/theme");
  const { loadThemeFromPath, setThemeInstance, setTerminalColors } = await import(pathToFileURL(join(mode, "theme.js")));
  const { stripTerminalSequences, visibleWidth } = await import(pathToFileURL(join(modules, "@earendil-works/pi-tui/dist/index.js")));
  const { ToolExecutionComponent } = await import(pathToFileURL(join(mode, "../components/tool-execution.js")));
  const search = tools.find(tool => tool.name === "web_search");
  const call = (tool, details, expanded, theme) => tool.renderResult({ details, content: [] }, { expanded, isPartial: false }, theme);
  for (const name of ["light", "dark"]) {
    setTerminalColors({ background: name === "dark" ? {r:29,g:32,b:33} : {r:255,g:255,b:255} });
    const theme = loadThemeFromPath(join(mode, `${name}.json`), "truecolor");
    setThemeInstance(theme);
    for (const [tool, details, title, role] of [
      [search, {error:"Provider timed out."}, "Search failed", "error"],
      [search, {error:"User cancelled.", cancelled:true, cancelReason:"user"}, "Search cancelled", "warning"],
      [fetch, {error:"Fetch timed out.", responseId:"fixture", urls:["https://example.com"]}, "Fetch failed", "error"],
      [tools.find(tool => tool.name === "get_search_content"), {error:"Missing result.", query:"fixture"}, "Lookup failed", "error"],
    ]) {
      const card = call(tool, details, false, theme);
      for (const width of [22, 54, 100]) {
        const rows = card.render(width), top = rows[0];
        assert(rows.every(line => visibleWidth(line) === width));
        assert(stripTerminalSequences(top).includes(title));
        assert(top.includes(theme.panelFill(role, true)) && top.includes(theme.panelFill(role, false)));
        assert.deepEqual(rows, card.render(width));
      }
      const receipt = new ToolExecutionComponent(tool.name, "fixture", {query:"fixture"}, {}, tool, {requestRender() {}}, root);
      receipt.updateResult({content:[], details, isError:true});
      const outer = theme.getBgAnsi("toolErrorBg");
      for (const width of [22, 54, 100]) {
        const collapsed = receipt.render(width).join("\n");
        assert(!collapsed.includes(outer), `${title}: no outer tool background`);
        assert(collapsed.includes(theme.panelFill(role, true)));
      }
      assert(receipt.render(100).join("\n").includes(theme.fg("text", details.error)), `${title}: neutral diagnostic`);
      receipt.setExpanded(true);
      assert(receipt.render(100).join("\n").includes(outer), "expanded diagnostics keep their upstream background");
      receipt.setExpanded(false);
      assert(!receipt.render(100).join("\n").includes(outer));
      const full = call(tool, details, true, theme).render(100).map(stripTerminalSequences).join("\n");
      assert(full.includes(details.error));
      if (details.responseId) assert(full.includes("response id: fixture"));
      if (details.cancelled) assert(full.includes("cancel reason   : user"));
    }
    const success = call(search, { queryCount:1, totalResults:1 }, false, theme).render(80).map(stripTerminalSequences).join("\n");
    assert(/1 source/.test(success) && !success.includes("╭"));
  }
  console.log("Packaged web receipts: static light/dark failure and cancellation, expanded diagnostics, compact success, no network");
} finally {
  globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
