import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import { createAgentSession, DefaultResourceLoader, initTheme, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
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
	let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
	let projection: any;
	const rows = () => projection?.render(32).join("\n") ?? "";
	let settle: ReturnType<typeof registerChatView>;
	let liveCtx: any;
	const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, disabledBuiltinExtensions: ["mcp"], extensionFactories: [api => {
		settle = registerChatView(api, { chatView: "full" });
		registerWorkResult(api, () => false, undefined, settle);
		api.on("agent_settled", (_e, ctx) => { liveCtx = ctx; });
		api.registerTool({ name: "price", label: "Price", description: "Fixture", parameters: Type.Object({}), async execute() {
			await session!.prompt("/chat");
			activeScreen = rows();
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
			const content = usesTool ? [{ type: "text", text: "Premature" }, { type: "toolCall", id: "c1", name: "price", arguments: {} }]
				: [{ type: "text", text: synth ? concise : calls === 3 ? original : "Hello." }];
			const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content, timestamp: Date.now(), stopReason: usesTool ? "toolUse" : "stop", usage: { input: 8, output: 4, totalTokens: 12, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 } } };
			const stream = createAssistantMessageEventStream(); queueMicrotask(() => stream.push({ type: "done", reason: message.stopReason, message } as never)); return stream;
		} });
	}] });
	try {
		await loader.reload();
		({ session } = await createAgentSession({ cwd: dir, agentDir: dir, model: model as never, thinkingLevel: "off", sessionManager: manager, settingsManager, resourceLoader: loader, tools: ["price"] }));
		await session.bindExtensions({ mode: "tui", onError: e => errors.push(e), uiContext: { setWidget() {}, notify() {}, setChatProjection(factory?: Function) { projection = factory?.({ requestRender() {} }, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s }); } } as never });
		await session.prompt("Hello"); expect(summaries).toBe(0);
		await session.prompt("Which page has the cheaper delivered price?");
		expect(activeScreen).toContain("Working…"); expect(activeScreen).not.toContain("Premature");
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

test("only explicitly referenced bounded screenshots render", () => {
	const screenshot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5pEs8AAAAASUVORK5CYII=", "base64");
	const turn = { turnId: "u", question: "Compare", activity: [], artifacts: [{ label: "Delivery quote", ref: "quote" }] };
	const theme = { fallbackColor: (s: string) => s };
	expect(chatScreenshot(turn, "other", screenshot, theme)).toBeUndefined();
	expect(chatScreenshot(turn, "quote", new Uint8Array(4), theme)).toBeUndefined();
	expect(chatScreenshot(turn, "quote", screenshot, theme)?.render(30).length).toBeGreaterThan(0);
});
