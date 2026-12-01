// A stand-in model for intercom-delegation.mjs, loaded with `-e`. It makes
// no network calls and decides nothing on its own: the harness drives the
// parent with `CALL <tool> <json>` prompts, and the child reacts only to the
// delegation check its runtime put first, so what the test observes is the
// launch, delivery and tool path, not a model's judgement.
//
//   CALL <tool> <json>          → call that tool
//   a tool result               → "RESULT <tool> [ERROR] <text>"
//   a verified follow-up with "READ <path>" → read that path
//   a follow-up naming no scope → ask the launching parent which paths apply
//   anything else               → "SAW <text>", without acting
//
// "scripted/classifier" stands in for auto mode's classifier and always
// answers 0 (no policy-relevant risk), so the permission rules decide. A
// `permissions.deny` rule is resolved before the classifier is consulted.

import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Part = { type: string; text?: string };
type Msg = { role: string; content: string | Part[]; toolName?: string; isError?: boolean };

const textOf = (m: Msg): string => (typeof m.content === "string" ? m.content : m.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n"));

function step(context: { messages: Msg[] }, _options: unknown, _state: unknown, model: { id: string }) {
	if (model.id === "classifier") return fauxAssistantMessage("0");
	const messages = context.messages;
	const last = messages.at(-1)!;
	if (last.role === "toolResult") return fauxAssistantMessage(`RESULT ${last.toolName} ${last.isError ? "ERROR " : ""}${textOf(last)}`);
	const text = textOf(last);
	const call = /^CALL (\S+) ([\s\S]*)$/.exec(text.trim());
	if (call) return fauxAssistantMessage(fauxToolCall(call[1]!, JSON.parse(call[2]!)), { stopReason: "toolUse" });
	const read = /READ (\S+)/.exec(text);
	if (text.startsWith("Delegation check: verified follow-up") && read) {
		return fauxAssistantMessage(fauxToolCall("read", { path: read[1]! }), { stopReason: "toolUse" });
	}
	if (text.startsWith("Delegation check:") && text.includes("names no scope")) {
		const parent = messages.map(textOf).join("\n").match(/by parent session (\S+)\./)?.[1];
		return fauxAssistantMessage(fauxToolCall("intercom", { action: "ask", to: parent, message: "Which paths of the grant apply?" }), { stopReason: "toolUse" });
	}
	return fauxAssistantMessage(`SAW ${text}`);
}

export default function scriptedModel(pi: ExtensionAPI): void {
	const ids = ["model", "classifier"];
	const core = createFauxCore({ api: "scripted", provider: "scripted", models: ids.map((id) => ({ id, contextWindow: 200_000, maxTokens: 8_000 })) });
	core.setResponses(Array.from({ length: 1000 }, () => step as never));
	pi.registerProvider("scripted", {
		baseUrl: "http://127.0.0.1:9",
		apiKey: "scripted",
		api: "scripted",
		streamSimple: core.streamSimple,
		models: ids.map((id) => ({ id, name: id, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 8_000, reasoning: false })),
	});
}
