import { expect, test } from "bun:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { registerAutoTitle } from "./auto-title.ts";

function fixture(manager = SessionManager.inMemory()) {
	const handlers = new Map<string, Function>();
	const requests: { input: unknown; signal: AbortSignal; resolve: (text: string) => void }[] = [];
	const api = {
		on: (event: string, handler: Function) => handlers.set(event, handler),
		appendEntry: (type: string, data: unknown) => manager.appendCustomEntry(type, data),
		setSessionName: (name: string) => manager.appendSessionInfo(name),
	};
	const ctx = {
		mode: "tui", model: {}, sessionManager: manager,
		modelRegistry: { streamSimple: (_: unknown, input: unknown, options: { signal: AbortSignal }) => ({
			result: () => new Promise(resolve => requests.push({ input, signal: options.signal,
				resolve: text => resolve({ stopReason: "stop", content: [{ type: "text", text }] }),
			})),
		}) },
	};
	registerAutoTitle(api as never);
	return { manager, requests, ctx, event: (event: string, payload = {}) => handlers.get(event)?.(payload, ctx),
		turn(text = "Continue the project") { manager.appendMessage({ role: "user", content: text, timestamp: Date.now() }); },
		async label(text: string) { requests.at(-1)?.resolve(text); await Bun.sleep(0); },
	};
}

test("first title, stable prefix, six-turn cadence, and unchanged focus", async () => {
	const f = fixture();
	f.turn("Add conversation names\nAPI key: fixture-value\nSee https://example.test/private\n```\nprivate code\n```");
	f.event("agent_settled");
	const input = JSON.stringify(f.requests[0].input);
	expect(input).toContain("Add conversation names");
	for (const privateText of ["fixture-value", "example.test", "private code"]) expect(input).not.toContain(privateText);
	await f.label("Pi titles");
	expect(f.manager.getSessionName()).toBe("Pi titles");
	for (let i = 0; i < 5; i++) { f.turn(); f.event("agent_settled"); }
	expect(f.requests).toHaveLength(1);
	f.turn(); f.event("agent_settled");
	await f.label("Rex integration");
	expect(f.manager.getSessionName()).toBe("Pi titles · Rex integration");
	const names = () => f.manager.getEntries().filter(entry => entry.type === "session_info");
	for (let i = 0; i < 6; i++) f.turn();
	f.event("agent_settled"); await f.label("SAME");
	expect(names()).toHaveLength(2);
	f.turn(); f.event("agent_settled");
	expect(f.requests).toHaveLength(3);
});

test("manual and legacy names win even if identical to an automatic name; reset opts back in", async () => {
	const f = fixture();
	f.turn(); f.manager.appendSessionInfo("Already named"); f.event("session_start");
	expect(f.requests).toHaveLength(0);
	f.manager.appendSessionInfo(""); f.event("session_info_changed");
	await f.label("New title");
	f.manager.appendSessionInfo("New title");
	const resumed = fixture(f.manager);
	for (let i = 0; i < 6; i++) resumed.turn();
	resumed.event("session_start"); resumed.event("agent_settled");
	expect(resumed.requests).toHaveLength(0);
	resumed.manager.appendSessionInfo(""); resumed.event("session_info_changed");
	await resumed.label("Recent focus");
	expect(resumed.manager.getSessionName()).toBe("Recent focus");
});

test("stale, cancelled, invalid, and noninteractive titles are ignored", async () => {
	const f = fixture();
	f.turn(); f.event("agent_settled");
	f.manager.appendSessionInfo("Manual");
	await f.label("Too late");
	expect(f.manager.getSessionName()).toBe("Manual");
	f.manager.appendSessionInfo(""); f.event("session_info_changed");
	f.event("session_shutdown");
	expect(f.requests.at(-1)?.signal.aborted).toBe(true);
	await f.label("Cancelled");
	f.event("session_start"); await f.label("Title\x1b]2;Unsafe");
	expect(f.manager.getSessionName()).toBeUndefined();
	f.ctx.mode = "print"; f.event("agent_settled");
	expect(f.requests).toHaveLength(3);
});
