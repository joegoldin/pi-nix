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
		api.registerTool({ name: "price", label: "Price", description: "Fixture", parameters: Type.Object({}), async execute() {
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
			} else calls++;
			const usesTool = !synth && calls === 2;
			const finishing = !synth && calls === 3;
			const reasoning = "**Comparing the delivered prices**\nnot a public heading\n**Checking what the timeout leaves uncertain**";
			const content = usesTool ? [{ type: "text", text: "Premature" }, { type: "toolCall", id: "c1", name: "price", arguments: {} }]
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
		({ session } = await createAgentSession({ cwd: dir, agentDir: dir, model: model as never, thinkingLevel: "off", sessionManager: manager, settingsManager, resourceLoader: loader, tools: ["price"] }));
		await session.bindExtensions({ mode: "tui", onError: e => errors.push(e), uiContext: { setWidget() {}, notify() {}, setChatProjection(factory?: Function) { projection = factory?.({ requestRender() {} }, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s }); } } as never });
		await session.prompt("Hello"); expect(summaries).toBe(0);
		await session.prompt("Which page has the cheaper delivered price?");
		expect(activeScreen).toMatch(/Which page has the cheaper delivered price\?[^\n]*\n(?:[^\S\n]*\n)+[^\n]*Using price to continue the task/);
		expect(activeScreen).not.toContain("Premature");
		expect(thinkingScreens[0]).toContain("Comparing the delivered prices…");
		expect(thinkingScreens[1]).toContain("✓ Comparing the delivered prices");
		expect(thinkingScreens[1]).toContain("Checking what the timeout leaves uncertain…");
		expect(thinkingScreens[1]).toContain("× Ran price — failed");
		expect(thinkingScreens[1]).not.toContain("not a public heading");
		expect(rows(100)).toContain("▸ Process · 3 steps, 1 failed");
		expect(rows(100)).not.toContain("✓ Comparing");
		await session.prompt("/chat activity");
		expect(rows(100)).toContain("✓ Comparing the delivered prices");
		expect(rows(100)).toContain("✓ Checking what the timeout leaves uncertain");
		await session.prompt("/chat activity");
		expect(rows(100)).not.toContain("✓ Comparing");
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
	try {
		for (const width of [24, 32, 100]) {
			const rows: string[] = projection.render(width).filter((s: string) => s.trim());
			expect(rows).toHaveLength(6);
			expect(rows.every(row => visibleWidth(row) <= width)).toBe(true);
			const screen = rows.join("\n");
			for (const text of ["Read main.ts:42", "× Edited view.ts", "Ran git diff", "Started Check 資料", "Writing 資料"]) expect(screen).toContain(text);
			expect(screen).not.toContain(opaque);
			expect(screen).not.toContain("/private");
			if (width === 100) expect(screen).toContain("view.ts · 2 edits — failed");
		}
		events.agent_settled({}, ctx);
		chat("activity", ctx);
		expect(projection.render(24).filter((s: string) => s.trim())).toHaveLength(7);
	} finally { events.session_shutdown(); }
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
