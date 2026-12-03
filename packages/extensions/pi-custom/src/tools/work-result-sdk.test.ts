import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { registerBackgroundTasks } from "./bg.ts";
import { registerRunSummary } from "./turn.ts";
import { registerWorkResult } from "./work-result.ts";

async function until(predicate: () => boolean) {
	const deadline = Date.now() + 4000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("Work-result fixture did not reach the expected state");
		await Bun.sleep(10);
	}
}

test("Pi saves a single full result after a failed shell job and corrective rerun", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-work-result-sdk-"));
	const manager = SessionManager.inMemory(directory);
	const settingsManager = SettingsManager.inMemory({ packages: [], extensions: [], retry: { enabled: false } });
	const model = {
		id: "work-result-fixture", name: "Fixture", api: "anthropic-messages", provider: "work-result-fixture",
		baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 4000,
	};
	const requests: string[] = [];
	const errors: unknown[] = [];
	const widgets = new Map<string, { render(width: number): string[] }>();
	const rows = () => widgets.get("pi-custom:work-result")?.render(100).join("\n") ?? "";
	const final = "Corrected the regression and verified the rerun.\n\n" + "Details and limitations. ".repeat(220);
	function streamSimple(_model: unknown, context: { messages: unknown[] }) {
		requests.push(JSON.stringify(context.messages));
		const request = requests.length;
		const call = (name: string, args: unknown) => ({ type: "toolCall", id: `call-${request}`, name, arguments: args });
		const launch = (gate: string, code: number, name: string) => call("bg_run", {
			name, command: `sh -c 'while [ ! -f ${gate} ]; do sleep 0.02; done; exit ${code}'`, timeoutSeconds: 10,
			// The checkpoint takes over even when bg_run's ordinary wake is enabled.
			triggerOnCompletion: request === 1,
		});
		const checkpoint = (progress: string) => {
			const tool = manager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "bg_run");
			const id = (tool as any)?.message.details.task.id;
			return call("work_result_wait", { jobIds: [id], progress });
		};
		const steps: Record<number, () => unknown[]> = {
			1: () => [launch("fail", 7, "Broad suite")],
			2: () => [checkpoint("Waiting for broad verification")],
			3: () => [],
			4: () => [launch("pass", 0, "Corrective rerun")],
			5: () => [checkpoint("Checking the correction")],
			6: () => [],
			7: () => [call("work_result_assess", { assessment: "Succeeded" })],
			8: () => [{ type: "text", text: final }],
		};
		const message = {
			role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
			content: steps[request]?.() ?? [{ type: "text", text: "Unexpected extra request" }],
			stopReason: [1, 2, 4, 5, 7].includes(request) ? "toolUse" : "stop",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		};
		const stream = createAssistantMessageEventStream();
		queueMicrotask(() => stream.push({ type: "done", reason: message.stopReason, message } as never));
		return stream;
	}
	const loader = new DefaultResourceLoader({
		cwd: directory, agentDir: directory, settingsManager,
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, disabledBuiltinExtensions: ["mcp"],
		extensionFactories: [api => {
			api.registerProvider(model.provider, { api: "anthropic-messages", baseUrl: model.baseUrl, apiKey: "local-fixture", models: [model as never], streamSimple: streamSimple as never });
			const result = registerWorkResult(api, () => false);
			const bg = registerBackgroundTasks(api, result);
			registerRunSummary(api, () => ({ turnSummary: true, turnSummaryMinSeconds: 0 }) as never, bg.running, result.summaryStart);
		}],
	});
	let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
	try {
		await loader.reload();
		expect(loader.getExtensions().errors).toEqual([]);
		({ session } = await createAgentSession({ cwd: directory, agentDir: directory, model: model as never, thinkingLevel: "off", sessionManager: manager, settingsManager, resourceLoader: loader, tools: ["bg_run", "work_result_wait", "work_result_assess"] }));
		await session.bindExtensions({
			mode: "tui",
			onError: error => errors.push(error),
			uiContext: { notify() {}, setStatus() {}, setProgramStatus() {}, setWidget(key: string, factory?: Function) {
				if (factory) widgets.set(key, factory({ requestRender() {} }, { fg: (_color: string, text: string) => text, bold: (text: string) => text }));
				else widgets.delete(key);
			} } as never,
		});
		await session.prompt("Verify the change and report back.");
		expect(requests).toHaveLength(3);
		expect(rows()).toMatch(/Result · Waiting for checks[\s\S]*Broad suite[\s\S]*Waiting for broad verification/);
		writeFileSync(join(directory, "fail"), "");
		await until(() => Boolean(session?.isIdle && rows().includes("Checking the correction")));
		expect(requests).toHaveLength(6);
		expect(requests[3]).toContain("<exit-code>7</exit-code>");
		expect(rows()).toMatch(/Corrective rerun[\s\S]*Checking the correction/);
		writeFileSync(join(directory, "pass"), "");
		await until(() => manager.getBranch().some(entry => entry.type === "custom_message" && entry.customType === "pi-custom:work-result"));
		expect(rows()).toBe("");
		expect(requests).toHaveLength(8);
		expect(requests[6]).toContain("<status>completed</status>");
		const branch = manager.getBranch();
		const custom = branch.filter(entry => entry.type === "custom_message");
		expect(custom.filter(entry => entry.customType === "background-task-notification")).toHaveLength(2);
		expect(custom.filter(entry => entry.customType === "pi-custom-run-summary")).toHaveLength(1);
		const marks = custom.filter(entry => entry.customType === "pi-custom:work-result");
		expect(marks).toHaveLength(1);
		expect(marks[0].details).toMatchObject({ assessment: "Succeeded" });
		const mark = marks[0].details as { entryId: string };
		expect((manager.getEntry(mark.entryId) as any)?.message.content[0].text).toBe(final);
		expect(errors).toEqual([]);
	} finally {
		if (session) {
			await session.abort();
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
		}
		rmSync(directory, { recursive: true, force: true });
	}
});
