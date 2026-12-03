import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const modules = process.argv[2];
const agent = join(modules, "@earendil-works/pi-coding-agent");
const require = createRequire(join(agent, "package.json"));
const manifest = JSON.parse(readFileSync(join(agent, "package.json")));
assert(existsSync(join(agent, manifest.bin.pi)), "Missing package CLI entry");
execFileSync("npm", ["--version"], { stdio: "pipe" });

const { builtinProviders, getAllBuiltinModels, getBuiltinModel, getBuiltinProviders } = await import(
  pathToFileURL(join(modules, "@earendil-works/pi-ai/dist/providers/all.js"))
);
const providers = builtinProviders();
assert(!providers.some((provider) => provider.id === "openai-codex"), "Legacy Codex must not register an OAuth login");
assert(!getBuiltinProviders().includes("openai-codex"), "Legacy Codex must not appear in the static model catalog");
assert.deepEqual(getAllBuiltinModels("openai-codex"), []);
assert.equal(providers.find((provider) => provider.id === "openai")?.auth?.oauth?.loginLabel, "Sign in with ChatGPT");
const openaiModel = getBuiltinModel("openai", "gpt-6.2-astra");
assert.ok(openaiModel, "The native OpenAI model remains available");

const { convertResponsesMessages } = await import(
  pathToFileURL(join(modules, "@earendil-works/pi-ai/dist/api/openai-responses-shared.js"))
);
const assistantCall = (id, stopReason = "toolUse") => ({
  role: "assistant", api: openaiModel.api, provider: openaiModel.provider, model: openaiModel.id, stopReason,
  content: [{ type: "toolCall", id, name: "read", arguments: { path: "example.txt" } }], timestamp: 1,
});
const toolResult = (id, text) => ({
  role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text }], isError: false, timestamp: 2,
});
const replay = convertResponsesMessages(openaiModel, { messages: [
  toolResult("call_compacted", "result whose call was cut out of history"),
  assistantCall("call_aborted", "aborted"),
  toolResult("call_aborted", "parent result after cancellation"),
  assistantCall("call_valid"),
  toolResult("call_valid", "real result"),
  toolResult("call_valid", "duplicate result"),
  assistantCall("call_failed", "error"),
  toolResult("call_failed", "output for failed assistant turn"),
  assistantCall("call_pending"),
  { role: "user", content: "side question after fork", timestamp: 3 },
] }, new Set(["openai"]));
assert.deepEqual(replay.filter((item) => item.type === "function_call").map((item) => item.call_id), ["call_valid", "call_pending"]);
assert.deepEqual(replay.filter((item) => item.type === "function_call_output").map((item) => [item.call_id, item.output]), [
  ["call_valid", "real result"],
  ["call_pending", "No result provided"],
], "Replaying side context never emits outputs without a surviving call");

// Model selection and package filters rely on the upgraded minimatch API.
const { minimatch } = require("minimatch");
assert.equal(require("minimatch/package.json").version, "11.0.10");
assert.equal(require("cross-spawn/package.json").version, "7.1.2");
assert.equal(require("ws/package.json").version, "8.23.1");
for (const [value, pattern, options, expected] of [
  ["openai/GPT-6", "openai/gpt-*", { nocase: true }, true],
  ["anthropic/claude-sonnet", "openai/*", { nocase: true }, false],
  ["src/tools/todo.ts", "src/**/*.{ts,js}", {}, true],
  ["todo.test.ts", "*.test.ts", {}, true],
  ["src/.private/key", "src/**/*", {}, false],
  ["README.md", "!*.ts", {}, true],
]) assert.equal(minimatch(value, pattern, options), expected, `${value} vs ${pattern}`);

// Detached extension workers need Chord even when the CLI does not import it.
const chordManifestPath = require.resolve("@earendil-works/chord/package.json");
const chordManifest = JSON.parse(readFileSync(chordManifestPath));
assert.equal(chordManifest.version, manifest.version);
for (const subpath of [".", "./context"]) {
  await import(pathToFileURL(join(dirname(chordManifestPath), chordManifest.exports[subpath].import)));
}

for (const name of [
  "typescript", "vitest", "shx", "braces", "node-forge", "@earendil-works/gondolin", "canvas",
]) {
  assert(!existsSync(join(modules, name)), `Build/example dependency shipped: ${name}`);
}
for (const file of [
  "README.md", "CHANGELOG.md", "docs", "examples",
  "dist/modes/interactive/theme/dark.json", "dist/core/export-html/template.html",
]) {
  assert(existsSync(join(agent, file)), `Missing package asset: ${file}`);
}

await import(pathToFileURL(join(agent, "dist/index.js")));
const { loadExtensions } = await import(pathToFileURL(join(agent, "dist/core/extensions/loader.js")));
const extensionDir = mkdtempSync(join(tmpdir(), "pi-extension-check-"));
try {
  const extension = join(extensionDir, "extension.ts");
  writeFileSync(extension, `
    import { getProviders } from "@earendil-works/pi-ai";
    export default function(pi: any) {
      if (getProviders().length === 0) throw new Error("Missing host model catalog");
      pi.registerCommand("packaging-check", { description: "Test", handler: async () => {} });
    }
  `);
  const loaded = await loadExtensions([extension], extensionDir);
  assert.equal(loaded.errors.length, 0, JSON.stringify(loaded.errors));
  assert.equal(loaded.extensions.length, 1);
} finally {
  rmSync(extensionDir, { recursive: true });
}

const { CodemodeSandbox } = await import(pathToFileURL(join(modules, "@earendil-works/pi-codemode/dist/index.js")));
const result = await new CodemodeSandbox().execute("return 6 * 7;");
assert.equal(result.ok, true, JSON.stringify(result));
assert.equal(result.value, 42);
const photon = require("@silvia-odwyer/photon-node");
const image = new photon.PhotonImage(new Uint8Array(100 * 100 * 4).fill(255), 100, 100);
const png = image.get_bytes();
image.free();
const { resizeImage } = await import(pathToFileURL(join(agent, "dist/utils/image-resize.js")));
const resized = await resizeImage(png, "image/png", { maxWidth: 32, maxHeight: 32 });
assert(resized && resized.wasResized, "Image resize worker failed");
assert.equal(resized.width, 32);
assert.equal(resized.height, 32);

const native = join(
  modules, "@earendil-works/pi-tui/native", process.platform,
  "prebuilds", `${process.platform}-${process.arch}`,
);
if (existsSync(native)) {
  for (const file of readdirSync(native)) {
    if (file.endsWith(".node")) require(join(native, file));
  }
}
