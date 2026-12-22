import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import { createAgentSession, DefaultResourceLoader, initTheme, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { projectBranch, registerChatView } from "./chat-session.ts";
import { registerWorkResult } from "./work-result.ts";
import { chatScreenshot } from "./chat-artifact.ts";

const opaque = "private tool receipt fixture";
const original = "Page A is $14 delivered. Page B timed out.";
const concise = "Page A is $14. I could not verify delivery for Page B.\n\n## What I checked\n\nPage B timed out.";

test("real Pi settles once, toggles during a tool call, and replays without a model", async () => {
	initTheme("dark");
	const dir = mkdtempSync(join(tmpdir(), "pi-chat-sdk-"));
	const manager = SessionManager.create(dir, dir);
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
	const model = { id: "chat-test", name: "Chat fixture", api: "anthropic-messages", provider: "chat-test", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 20000, maxTokens: 2000 };
	const errors: unknown[] = [];
	let calls = 0, summaries = 0;
	let activeScreen = "";
	const thinkingScreens: string[] = [];
	let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
	let projection: any;
	const rows = (width = 32) => projection?.render(width).join("\n") ?? "";
	let settle: ReturnType<typeof registerChatView>;
	let liveCtx: any;
	const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, disabledBuiltinExtensions: ["mcp"], extensionFactories: [api => {
		settle = registerChatView(api, { chatView: "full" });
		registerWorkResult(api, () => false, undefined, settle);
		api.on("agent_settled", (_e, ctx) => { liveCtx = ctx; });
		api.on("message_update", () => { thinkingScreens.push(rows(100)); });
		api.registerTool({ name: "web_search", label: "Price", description: "Fixture", parameters: Type.Object({}), async execute(_id, args) {
			expect(args).toEqual({});
			await session!.prompt("/chat");
			await session!.prompt("/chat");
			activeScreen = rows(100);
			throw Error(opaque);
		} });
		api.registerProvider(model.provider, { api: "anthropic-messages", baseUrl: model.baseUrl, apiKey: "fixture", models: [model as never], streamSimple: (_m: unknown, context: any, options: any) => {
			const synth = context.messages[0]?.role === "system" && JSON.stringify(context.messages[0].content).includes("Summarize the settled answer");
			if (synth) {
				summaries++;
				expect(context.messages.some((m: any) => m.toolsAdded?.length)).toBe(false); expect(options.maxTokens).toBe(384);
				expect(JSON.stringify(context)).not.toContain(opaque);
			} else {
				calls++;
				const declaration = context.messages.flatMap((m: any) => m.toolsAdded ?? []).find((t: any) => t.name === "web_search");
				expect(!!declaration?.parameters.properties.activity).toBe(calls > 1);
				if (calls === 3) expect(JSON.stringify(context)).not.toContain("Compare delivered prices");
			}
			const usesTool = !synth && calls === 2;
			const finishing = !synth && calls === 3;
			const reasoning = "**Comparing the delivered prices**\nnot a public heading\n**Checking what the timeout leaves uncertain**";
			const content = usesTool ? [{ type: "text", text: "Premature" }, { type: "toolCall", id: "c1", name: "web_search", arguments: { activity: "Compare delivered prices" } }]
				: [...(finishing ? [{ type: "thinking", thinking: reasoning }] : []), { type: "text", text: synth ? concise : finishing ? original : "Hello." }];
			const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content, timestamp: Date.now(), stopReason: usesTool ? "toolUse" : "stop", usage: { input: 8, output: 4, totalTokens: 12, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 } } };
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				if (finishing) {
					stream.push({ type: "start", partial: { ...message, content: [] } } as never);
					for (const thinking of [reasoning.split("\n")[0], reasoning]) {
						stream.push({ type: "thinking_delta", contentIndex: 0, delta: thinking, partial: { ...message, content: [{ type: "thinking", thinking }] } } as never);
					}
				}
				stream.push({ type: "done", reason: message.stopReason, message } as never);
			});
			return stream;
		} });
	}] });
	try {
		await loader.reload();
		({ session } = await createAgentSession({ cwd: dir, agentDir: dir, model: model as never, thinkingLevel: "off", sessionManager: manager, settingsManager, resourceLoader: loader, tools: ["web_search"] }));
		await session.bindExtensions({ mode: "tui", onError: e => errors.push(e), uiContext: { setWidget() {}, notify() {}, setChatProjection(factory?: Function) { projection = factory?.({ requestRender() {} }, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s }); } } as never });
		await session.prompt("Hello https://example.test"); expect(summaries).toBe(0);
		await session.prompt("/chat");
		await session.prompt("Which page has the cheaper delivered price?");
		expect(activeScreen).toMatch(/Which page has the cheaper delivered price\?[^\n]*\n(?:[^\S\n]*\n)+[^\n]*Comparing delivered prices…/);
		expect(activeScreen).not.toContain("Premature");
		expect(thinkingScreens).toHaveLength(2);
		for (const screen of thinkingScreens) {
			expect(screen).toContain("× Failed to compare delivered prices.");
			expect(screen).not.toMatch(/Comparing the delivered|Checking what|not a public heading/);
		}
		expect(rows(100)).toContain("1 step · 1 failed");
		expect(rows(100)).toContain("× Failed to compare delivered prices.");
		await session.prompt("/chat activity");
		expect(rows(100)).toContain("▾ 1 step");
		expect(rows(100)).toContain("× Failed to compare delivered prices.");
		expect(rows(100)).not.toMatch(/Comparing the delivered|Checking what/);
		await session.prompt("/chat activity");
		expect(rows(100)).toContain("× Failed to compare delivered prices.");
		expect(calls).toBe(3); expect(summaries).toBe(1);
		const row = projection.render(32).findIndex((s: string) => s.includes("[+ Show details]"));
		expect(row).toBeGreaterThanOrEqual(0);
		projection.handleMouse({ type: "click", button: "left", x: 2, y: row, width: 32, height: projection.render(32).length });
		expect(rows()).toContain("[- Hide details]");
		expect(rows()).toContain("Page B timed out.");
		await session.prompt("/chat details"); expect(rows()).not.toContain("Page B timed out.");
		expect(rows()).not.toContain("Tool call");
		const projected = projectBranch(manager.getBranch(), false);
		expect(projected.map(t => t.reply)).toEqual(["Hello.", concise]);
		const turn = projected[1]; expect(turn.activity[0].state).toBe("failed");
		await settle!(turn.entryId!, liveCtx); expect(summaries).toBe(1);
		await session.prompt("/chat"); await session.prompt("/chat");
		expect(projectBranch(SessionManager.open(manager.getSessionFile()!).getBranch(), false)).toEqual(projected);
		expect(manager.buildSessionContext().messages.some(m => JSON.stringify(m).includes(concise))).toBe(false);
		expect(errors).toEqual([]);
	} finally { session?.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test("chat keeps live and replayed tool details on one phone row per step", () => {
	initTheme("dark");
	const manager = SessionManager.inMemory();
	manager.appendMessage({ role: "user", content: "Check", timestamp: 0 });
	const calls = [
		["read", { path: "/private/src/main.ts", offset: 42 }],
		["edit", { path: "src/view.ts", edits: [{ newText: opaque }, {}] }],
		["bash", { command: `cd /private && git diff ${opaque}` }],
		["bg_run", { name: "Check\n資料 builds", command: opaque }],
		["write", { path: `src/${"資料".repeat(20)}.ts`, content: opaque }],
	];
	manager.appendMessage({ role: "assistant", content: calls.map(([name, args], i) => ({ type: "toolCall", name, arguments: args, id: String(i) })) } as never);
	for (const i of [0, 1, 2, 3]) manager.appendMessage({ role: "toolResult", toolCallId: String(i), toolName: String(calls[i][0]), content: [], timestamp: 0, isError: i === 1 });
	const events: Record<string, Function> = {};
	let projection: any, chat!: Function;
	registerChatView({ on(event: string, fn: Function) { events[event] = fn; }, registerCommand(_: string, c: any) { chat = c.handler; }, registerShortcut() {} } as never, { chatView: "chat" });
	const ctx = { mode: "tui", cwd: process.cwd(), sessionManager: manager, ui: { setChatProjection(factory: Function) {
		projection = factory({ requestRender() {} }, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s });
	} } };
	events.session_start({}, ctx);
	events.agent_start({}, ctx);
	events.tool_execution_start({ toolCallId: "4" }, ctx);
	try {
		for (const width of [24, 32, 100]) {
			const rows: string[] = projection.render(width).filter((s: string) => s.trim());
			expect(rows).toHaveLength(6);
			expect(rows.every(row => visibleWidth(row) <= width)).toBe(true);
			const screen = rows.join("\n");
			for (const text of ["Read main.ts:42", "× Failed to update", "Reviewed the changes", "Started the job:", "Writing 資料"]) expect(screen).toContain(text);
			expect(screen).not.toContain(opaque);
			expect(screen).not.toContain("/private");
			if (width === 100) {
				expect(screen).toContain("Failed to update view.ts.");
				expect(screen).toContain("Started the job: Check 資料 builds.");
			}
		}
		events.agent_settled({}, ctx);
		chat("activity", ctx);
		expect(projection.render(24).filter((s: string) => s.trim())).toHaveLength(8);
	} finally { events.session_shutdown(); }
});

test("chat tracks queued, concurrent and completed calls in issue order and replays a folded process", () => {
	initTheme("dark");
	const manager = SessionManager.inMemory();
	manager.appendMessage({ role: "user", content: "Check", timestamp: 0 });
	const commands = [`for f in files; do statix check "$f"; done`, `rg ${opaque}`, "git diff"];
	manager.appendMessage({ role: "assistant", content: commands.map((command, i) => ({ type: "toolCall", name: "bash", arguments: { command }, id: String(i) })) } as never);
	const events: Record<string, Function> = {};
	let projection: any, chat!: Function;
	registerChatView({ on(event: string, fn: Function) { events[event] = fn; }, registerCommand(_: string, c: any) { chat = c.handler; }, registerShortcut() {} } as never, { chatView: "chat" });
	const ctx = { mode: "tui", cwd: process.cwd(), sessionManager: manager, ui: { setChatProjection(factory: Function) {
		projection = factory({ requestRender() {} }, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s });
	} } };
	const screen = () => projection.render(100).join("\n");
	events.session_start({}, ctx);
	events.agent_start({}, ctx);
	try {
		events.tool_execution_start({ toolCallId: "0" }, ctx);
		expect(screen()).toContain("◇ No description · bash");
		expect(screen()).toContain("⌛ Queued to search the codebase.");
		events.tool_execution_start({ toolCallId: "1" }, ctx);
		expect(screen()).toContain("Searching the codebase…");
		events.tool_execution_end({ toolCallId: "1", durationMs: 42, isError: false }, ctx);
		expect(screen()).toContain("✓ Searched the codebase.");
		expect(screen()).not.toContain(opaque);
		for (const i of [1, 0, 2]) manager.appendMessage({ role: "toolResult", toolCallId: String(i), toolName: "bash", content: [], timestamp: Date.now(), durationMs: i === 0 ? 1432 : 42, isError: i === 2 });
		events.agent_settled({}, ctx);
		expect(screen()).toContain("3 steps · 1 failed · ◇ 1 undescribed");
		expect(screen()).toContain("✓ ◇ No description · bash");
		expect(screen()).toContain("▸ Searched the codebase.");
		chat("activity", ctx);
		expect(screen()).toMatch(/✓ ◇ No description · bash.*\n.*✓ Searched the codebase\..*\n.*× Failed to review the changes\./);
		expect(screen()).not.toMatch(/42ms|1\.4s|❯|`/);
		expect(screen()).not.toContain(opaque);
	} finally { events.session_shutdown(); }
});

test("collapsed Chat keeps denials, timeouts, and blocked reviews outside the disclosure after a retry", () => {
	initTheme("dark");
	const manager = SessionManager.inMemory();
	manager.appendMessage({ role: "user", content: "Check", timestamp: 0 });
	const results = [
		`[pi-permission-system] The 'pi-automode' authorizer denied this call. ${opaque} Denial reference: d1.`,
		`[pi-automode] Action blocked; the tool did not run. The approval prompt timed out after 30s. Denial reference: d2.`,
		`Command timed out after 15 seconds`, `[pi-automode] The user interrupted the turn. This was not a denial.`, opaque, opaque, `ENOENT: ${opaque}`, `Cannot find module ${opaque}`, `${opaque}\n\nCommand aborted`,
	];
	for (const [i, text] of results.entries()) {
		const name = i === 4 ? "ask_for_approval" : "bash";
		manager.appendMessage({ role: "assistant", content: [{ type: "toolCall", id: String(i), name, arguments: { command: `rg ${opaque}`, denialId: "d1" } }] } as never);
		manager.appendMessage({ role: "toolResult", toolCallId: String(i), toolName: name, content: [{ type: "text", text }], timestamp: Date.now(), isError: i < 4 || i > 5, details: i === 4 ? { status: "blocked" } : undefined });
	}
	let projection: any, start!: Function;
	registerChatView({ on(name: string, handler: Function) { if (name === "session_start") start = handler; }, registerCommand() {}, registerShortcut() {} } as never, { chatView: "chat" });
	start({}, { mode: "tui", cwd: process.cwd(), sessionManager: manager, ui: { setChatProjection(factory: Function) {
		projection = factory({ requestRender() {} }, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s });
	} } });
	const screen = projection.render(100).join("\n");
	for (const label of ["▸", "× Auto mode denied d1", "× Approval timed out d2", "× Timed out", "– Review interrupted", "– Cancelled: search the codebase.", "6 failed · 2 interrupted", "× Review blocked", "× File not found", "× Missing dependency"]) expect(screen).toContain(label);
	expect(screen).not.toContain(opaque);
});

test("only explicitly referenced bounded screenshots render", () => {
	const screenshot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5pEs8AAAAASUVORK5CYII=", "base64");
	const turn = { turnId: "u", question: "Compare", activity: [], artifacts: [{ label: "Delivery quote", ref: "quote" }] };
	const theme = { fallbackColor: (s: string) => s };
	expect(chatScreenshot(turn, "other", screenshot, theme)).toBeUndefined();
	expect(chatScreenshot(turn, "quote", new Uint8Array(4), theme)).toBeUndefined();
	expect(chatScreenshot(turn, "quote", screenshot, theme)?.render(30).length).toBeGreaterThan(0);
});


test("chat replays both directions as bounded expandable peer cards, even before the first prompt", async () => {
	initTheme("dark");
	const manager = SessionManager.inMemory();
	const body = "Checking the terminal.\n" + "資料 ".repeat(65) + "END_OF_MESSAGE";
	manager.appendCustomMessageEntry("intercom_message", "unrendered envelope", true,
		{ from: { id: "worker", name: "Rae" }, message: { content: { text: body } } });
	manager.appendMessage({ role: "user", content: "Please reply", timestamp: 0 });
	manager.appendMessage({ role: "assistant", content: [{ type: "toolCall", name: "intercom", id: "call", arguments: { action: "send", to: "Rae", message: body } }] } as never);
	manager.appendMessage({ role: "toolResult", toolCallId: "call", toolName: "intercom", content: [{ type: "text", text: opaque }], timestamp: 0, isError: false });
	let start!: Function, projection: any;
	registerChatView({ on: (event: string, fn: Function) => { if (event === "session_start") start = fn; }, registerCommand() {}, registerShortcut() {} } as never, { chatView: "chat" });
	const identity = (s: string) => s;
	start({}, { mode: "tui", cwd: process.cwd(), sessionManager: manager, ui: { setChatProjection(factory: Function) {
		projection = factory({ requestRender() {} }, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s, bold: identity, italic: identity });
	} } });
	for (const width of [24, 54, 140]) {
		const rows: string[] = projection.render(width);
		expect(rows.every(row => visibleWidth(row) <= width)).toBe(true);
		expect(rows.filter(row => row.includes("Intercom"))).toHaveLength(2);
		expect(rows.filter(row => row.includes("⎿") && row.includes("…"))).toHaveLength(2);
		expect(rows.join("\n")).not.toContain(opaque);
		for (const direction of ["receive", "send"]) {
			const click = () => {
				const frame: string[] = projection.render(width);
				const y = frame.findIndex(line => line.includes(`Intercom(${direction}`));
				expect(y).toBeGreaterThanOrEqual(0);
				projection.handleMouse({ type: "click", button: "left", x: 3, y, width, height: frame.length });
			};
			click(); expect(projection.render(width).join("\n")).toContain("END_OF_MESSAGE");
			click(); expect(projection.render(width).join("\n")).not.toContain("END_OF_MESSAGE");
		}
	}
});

test("Chat pairs public purposes with real calls and resolves ambiguous paths on replay", () => {
	const events: Record<string, Function> = {};
	let chat!: Function;
	registerChatView({ on(name: string, handler: Function) { events[name] = handler; }, registerCommand(_: string, c: any) { chat = c.handler; }, registerShortcut() {} } as never, { chatView: "chat" });
	const manager = SessionManager.inMemory();
	manager.appendMessage({ role: "user", content: "Update", timestamp: 0 });
	manager.appendMessage({ role: "assistant", content: [
		{ type: "thinking", thinking: `Activity: read inspect ${opaque}` },
		{ type: "text", text: "Activity: read inspect how {file} renders steps\nActivity: edit update the Pi version in {file}\nActivity: bash test the chat renderer" },
		{ type: "toolCall", name: "read", arguments: { path: "/private/old/ui/main.ts", offset: 42 }, id: "1" },
		{ type: "toolCall", name: "edit", arguments: { path: "/private/new/ui/main.ts" }, id: "2" },
		{ type: "toolCall", name: "bash", arguments: { command: opaque }, id: "3" },
	] } as never);
	let projection: any;
	const ctx = { mode: "tui", cwd: process.cwd(), sessionManager: manager, ui: { setChatProjection(factory?: Function) {
		projection = factory?.({ requestRender() {} }, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s });
	} } };
	const screen = () => projection.render(100).join("\n");
	events.session_start({}, ctx);
	try {
		expect(events.context_with_system({ messages: [] }, ctx)).toBeUndefined();
		events.agent_start({}, ctx);
		events.tool_execution_start({ toolCallId: "1" }, ctx);
		expect(screen()).toContain("Inspecting how old/ui/main.ts:42 renders steps…");
		expect(screen()).toContain("Queued to update the Pi version in new/ui/main.ts.");
		for (const [i, name] of ["read", "edit", "bash"].entries()) manager.appendMessage({ role: "toolResult", toolCallId: String(i + 1), toolName: name, content: [], timestamp: 0, isError: i === 1 });
		events.agent_settled({}, ctx);
		chat("activity", ctx);
		expect(screen()).toContain("Inspected how old/ui/main.ts:42 renders steps.");
		expect(screen()).toContain("Failed to update the Pi version in new/ui/main.ts.");
		expect(screen()).toContain("Tested the chat renderer.");
		expect(screen()).not.toContain(opaque);
		expect(screen()).not.toContain("private");
		chat("", ctx);
		expect(events.context_with_system({ messages: [] }, ctx)).toBeUndefined();
	} finally { events.session_shutdown(); }
});

function chatHarness(prompt = "Investigate") {
	initTheme("dark");
	const manager = SessionManager.inMemory();
	manager.appendMessage({ role: "user", content: prompt, timestamp: 0 });
	const events: Record<string, Function> = {};
	let projection: any, chat!: Function;
	const theme = { fg: (_: string, text: string) => text, bg: (_: string, text: string) => text, bold: (text: string) => text };
	registerChatView({
		on(name: string, handler: Function) { events[name] = handler; }, events: { on(name: string, handler: Function) { events[name] = handler; } },
		registerCommand(_: string, c: any) { chat = c.handler; }, registerShortcut() {},
		appendEntry(name: string, data: unknown) { manager.appendCustomEntry(name, data); },
	} as never, { chatView: "chat" });
	const ctx = { mode: "tui", cwd: process.cwd(), sessionManager: manager, ui: { setChatProjection(factory?: Function) {
		projection = factory?.({ requestRender() {} }, theme);
	} } };
	events.session_start({}, ctx);
	events.agent_start({}, ctx);
	const messages = [{ role: "system", content: "base", toolsAdded: ["bash", "read", "edit"].map(name => ({ name, parameters: { type: "object", properties: {} } })) }];
	const request = () => events.context_with_system({ messages }, ctx);
	request();
	const screen = (width = 90) => projection.render(width).join("\n");
	function calls(...calls: [string, string, Record<string, unknown>][]) {
		const message = { role: "assistant", api: "anthropic-messages", content: calls.map(([id, name, args]) => ({ type: "toolCall", name, arguments: args, id })) };
		const cleaned = events.message_end({ message }, ctx)?.message ?? message;
		manager.appendMessage(cleaned);
		events.turn_end({}, ctx);
		return cleaned.content;
	}
	function result(id: string, name: string, details: unknown = {}, error = false) {
		manager.appendMessage({ role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: opaque }], timestamp: 0, isError: error, details });
		events.turn_end({}, ctx);
	}
	return { events, manager, screen, request, messages, calls, result, toggle: (args = "") => chat(args, ctx), settle: () => events.agent_settled({}, ctx), close: () => events.session_shutdown(),
		click(text: string) {
			const rows = screen().split("\n");
			const y = rows.findIndex((s: string) => s.includes(text));
			expect(y).toBeGreaterThanOrEqual(0);
			projection.handleMouse({ type: "click", button: "left", x: 3, y, width: 90, height: rows.length });
		} };
}

test("descriptions are per request, survive a view switch and never enter execution or normal provider history", () => {
	const h = chatHarness();
	try {
		expect(h.request().messages[0].toolsAdded[0].parameters.properties.activity.type).toBe("string");
		expect(h.messages[0].toolsAdded[0].parameters.properties).toEqual({});
		h.toggle();
		const cleaned = h.calls(["a", "bash", { activity: "Check the migration", command: opaque }], ["b", "read", { activity: "Read /private", path: "view.ts" }]);
		expect(cleaned.map((b: any) => b.arguments)).toEqual([{ command: opaque }, { path: "view.ts" }]);
		expect(JSON.stringify(h.manager.buildSessionContext())).not.toContain("Check the migration");
		expect(h.request()).toBeUndefined();
		h.toggle();
		h.result("a", "bash"); h.result("b", "read");
		expect(h.screen()).toContain("Checked the migration.");
		expect(h.screen()).toContain("Read view.ts.");
		expect(h.screen()).not.toContain(opaque);
	} finally { h.close(); }
});

test("groups use issue order, remain expandable after folding and never hide a failed child", () => {
	const h = chatHarness();
	try {
		h.calls(["a", "bash", { activity: "Check domain records" }], ["b", "bash", { activity: "+ Compare DNS responses" }], ["c", "bash", { activity: "+", command: "git diff" }]);
		h.result("c", "bash"); h.result("a", "bash"); h.result("b", "bash", {}, true);
		expect(h.screen()).toContain("▸ 3");
		expect(h.screen()).toContain("Failed to compare DNS responses.");
		expect(h.screen()).not.toContain("Reviewed the changes.");
		h.click("▸ 3"); expect(h.screen()).toContain("Reviewed the changes.");
		h.click("▾ 3");
		h.settle();
		expect(h.screen()).toContain("1 failed");
		expect(h.screen()).not.toContain("Checked domain records.");
		h.toggle("activity"); h.click("▸ 3");
		expect(h.screen()).toContain("Reviewed the changes.");
	} finally { h.close(); }
});

test("job completion updates the launch and its inspections without conflating identical job names", () => {
	const h = chatHarness();
	try {
		for (const id of ["a", "b"]) {
			h.calls([id, "bg_run", { name: "Verify production", command: opaque }]);
			h.result(id, "bg_run", { task: { id, status: "running" } });
		}
		h.calls(["c", "bg_logs", { taskId: "a" }]);
		h.result("c", "bg_logs", { task: { id: "a", status: "running" } });
		expect(h.screen()).toContain("Verifying production…");
		h.click("▸ 2"); expect(h.screen()).toContain("Reviewed logs for Verify production.");
		h.settle();
		h.events["pi-custom:chat-job"]({ id: "a", status: "failed", exitCode: 1 });
		h.events["pi-custom:chat-job"]({ id: "b", status: "killed" });
		expect(h.screen()).toContain("1 failed · 1 interrupted");
		expect(h.screen()).toContain("Exit 1");
		expect(h.screen()).not.toContain("Verified production.");
		expect(h.screen()).not.toContain(opaque);
	} finally { h.close(); }
});

test("goal instructions stay out of Chat; questions and waits survive folding", () => {
	const h = chatHarness("Continue the active /goal until it is complete:\n\n<goal_objective>\nFix A &amp; B\n</goal_objective>\n\n<goal_id>hidden</goal_id>\nGoal-mode rules:\nInternal guidance\n<!-- pi-goal-continuation:id:3:nonce -->");
	try {
		h.calls(["q", "ask_user_question", {}]);
		h.result("q", "ask_user_question", { answers: [{ question: "Which target?", answer: "Staging" }] });
		h.calls(["w", "goal_wait", {}]);
		h.result("w", "goal_wait", { waiting_for: "background", reason: "The browser checks are running." });
		h.settle();
		for (const text of ["Goal · Continuation #3", "Fix A & B", "Which target?", "Staging", "Goal · Waiting for a background task", "The browser checks are running."]) expect(h.screen()).toContain(text);
		expect(h.screen()).not.toMatch(/Internal guidance|goal_id|private tool/);
		for (const width of [24, 32, 80]) expect(h.screen(width).split("\n").every((s: string) => visibleWidth(s) <= width)).toBe(true);
	} finally { h.close(); }
});
