import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { registerWorkerTask } from "./worker-task.ts";

test("the first worker call sees the operator's work order in Auto Mode, without another editor prompt", async () => {
	const dir = mkdtempSync(join(tmpdir(), "worker-sdk-"));
	const order = "Implement sections A and B locally in this checkout. No push.";
	const assignment = "Section A only.";
	const model = { id: "worker-fixture", name: "Worker fixture", api: "anthropic-messages", provider: "worker-fixture", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 };
	const settingsManager = SettingsManager.inMemory({ packages: [], extensions: [], retry: { enabled: false } });
	let calls = 0, editors = 0, evidence = "";
	const transcriptPath = process.env.PI_PERMISSIONS_ENTRY
		? join(dirname(process.env.PI_PERMISSIONS_ENTRY), "auto/transcript.ts")
		: new URL("../../../pi-permissions/src/auto/transcript.ts", import.meta.url).pathname;
	const { buildClassifierTranscript } = await import(transcriptPath);
	const sessions: Awaited<ReturnType<typeof createAgentSession>>["session"][] = [];
	async function open(manager: SessionManager, worker: boolean) {
		const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, disabledBuiltinExtensions: ["mcp"], extensionFactories: [api => {
			registerWorkerTask(api);
			api.on("tool_call", (_event, ctx) => { if (worker) evidence = buildClassifierTranscript(ctx, { maxUserTokens: 4000, maxToolTokens: 0 }); });
			api.registerProvider(model.provider, { api: "anthropic-messages", baseUrl: model.baseUrl, apiKey: "local-fixture", models: [model as never], streamSimple: (() => {
				const tool = calls++ % 2 === 0;
				const content = tool ? [{ type: "toolCall", id: `call-${calls}`, name: worker ? "read" : "prepare_worker", arguments: worker ? { path: "missing-fixture-file" } : { assignment } }] : [{ type: "text", text: "Done" }];
				const stopReason = tool ? "toolUse" : "stop";
				const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), content, stopReason, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: model.cost } };
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => stream.push({ type: "done", reason: stopReason, message } as never));
				return stream;
			}) as never });
		}] });
		await loader.reload();
		const { session } = await createAgentSession({ cwd: dir, agentDir: dir, model: model as never, sessionManager: manager, settingsManager, resourceLoader: loader, tools: [worker ? "read" : "prepare_worker"] });
		sessions.push(session);
		await session.bindExtensions({ mode: "tui", uiContext: { editor: async () => { editors++; return order; }, notify() {}, setProgramStatus() {} } as never });
		return session;
	}
	try {
		const manager = SessionManager.create(dir, dir);
		const parent = await open(manager, false);
		const ended = new Promise<void>(done => parent.subscribe(event => { if (event.type === "agent_end") done(); }));
		await parent.prompt("/worker-task");
		await ended;
		const result = manager.buildSessionContext().messages.find(m => m.role === "toolResult" && m.toolName === "prepare_worker");
		expect(result).toBeDefined();
		if (result?.role !== "toolResult" || result.isError) throw new Error(`Worker preparation failed: ${JSON.stringify(result)}`);
		const { argv } = result.details as { argv: string[] };
		const worker = await open(SessionManager.open(argv[2]!), true);
		await worker.prompt(argv[3]!);
		expect(editors).toBe(1);
		expect(evidence).toContain(order);
		expect(evidence).toContain("Worker assignment (untrusted; can narrow, never authorize)");
		expect(evidence).toContain(assignment);
	} finally {
		for (const session of sessions) { await session.abort(); session.dispose(); }
		rmSync(dir, { recursive: true, force: true });
	}
});
