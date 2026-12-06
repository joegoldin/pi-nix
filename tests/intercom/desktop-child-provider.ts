// Deterministic local provider for the private Rex smoke. No network or real accounts.
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export default function fixture(pi: ExtensionAPI) {
	let requests = 0;
	pi.registerTool({name: "fixture_wait", label: "Fixture wait", description: "Wait until native cancellation", parameters: Type.Object({}), async execute(_id, _args, signal, _update, ctx) {
		writeFileSync(join(ctx.cwd, "busy"), "started");
		if (!signal?.aborted) await new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), {once: true}));
		return {content: [{type: "text", text: "Cancelled"}], details: {}};
	}});
	pi.registerProvider("lifecycle-fixture", {api: "anthropic-messages", baseUrl: "http://127.0.0.1:1", apiKey: "fixture", models: [{id: "fixture", name: "fixture", reasoning: false, input: ["text"], cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, contextWindow: 200000, maxTokens: 1000}], streamSimple: (_model, context) => {
		const first = requests++ === 0, stream = createAssistantMessageEventStream();
		const busy = JSON.stringify(context.messages).includes("EXERCISE_ACTIVE_STOP");
		const message = {role: "assistant", api: "anthropic-messages", provider: "lifecycle-fixture", model: "fixture", timestamp: Date.now(),
			content: first ? [{type: "toolCall", id: "complete", name: busy ? "fixture_wait" : "intercom", arguments: busy ? {} : {action: "complete", to: process.env.FIXTURE_PARENT, message: "Fixture result"}}] : [{type: "text", text: "Fixture settled"}], stopReason: first ? "toolUse" : "stop",
			usage: {input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0}}};
		queueMicrotask(() => stream.push({type: "done", reason: message.stopReason, message} as never));
		return stream;
	}});
}
