import { expect, test } from "bun:test";
import { finalizeChat, renderChatTurn, splitChatReply, type ChatTurn } from "./chat-view.ts";

test("details keep the answer first and never split a fenced example", () => {
	const answer = "[Price](https://example.test)\n\n```md\n## What I checked\n```";
	expect(splitChatReply(`${answer}\n\n## What I checked\n\n- Read the invoice`)).toEqual({ answer, details: "- Read the invoice" });
	expect(splitChatReply(answer)).toEqual({ answer });
});

test("only settlement publishes; an unavailable delivery price stays unknown on replay", async () => {
	const turn: ChatTurn = { turnId: "u1", question: "Which has the cheaper delivered price?", activity: [] };
	turn.activity.push({ turnId: "u1", label: "Page A", state: "running" });
	turn.activity[0].state = "done";
	turn.activity.push({ turnId: "u1", label: "Page B", state: "failed" });
	expect(renderChatTurn(turn)).toContain("Thinking…");
	expect(turn.reply).toBeUndefined();
	let calls = 0;
	const result = await finalizeChat(turn, "Page A: $14 delivered. Page B timed out.", async (request) => {
		calls++;
		expect(request).not.toHaveProperty("tools");
		expect(request.findings).toContain("$14");
		return { text: "Page A is $14. I could not verify delivery for Page B.", tokens: 32 };
	});
	const replay = { ...turn, reply: result.text };
	const replies = renderChatTurn(replay).filter(line => line.includes("could not verify delivery"));
	expect(calls).toBe(1);
	expect(replies).toHaveLength(1);
});

test("no synthesis when privacy or input budget would be exceeded", async () => {
	for (const question of ["Authorization: Bearer example", "inspect https://example.invalid/log", "x".repeat(1501)]) {
		const result = await finalizeChat({ turnId: "u", question, activity: [] }, "Settled.", () => { throw new Error("unexpected"); });
		expect(result).toMatchObject({ fallback: true, tokens: 0, text: "Settled." });
	}
});

test("deadline, cancellation and provider errors keep the original", async () => {
	const turn = { turnId: "u", question: "Which?", activity: [] };
	for (const provider of [() => new Promise<never>(() => {}), async () => { throw Error(); }]) {
		expect(await finalizeChat(turn, "Not verified.", provider, undefined, 5)).toMatchObject({ fallback: true, text: "Not verified.", tokens: null });
	}
	const abort = new AbortController(); abort.abort();
	expect((await finalizeChat(turn, "Not verified.", async () => { throw Error(); }, abort.signal)).tokens).toBe(0);
});

test("unrecognized private literals never reach synthesis, and aliases round-trip locally", async () => {
	const turn = { turnId: "u", question: "Compare QuokkaCorp", activity: [] };
	const result = await finalizeChat(turn, "QuokkaCorp is cheaper.", async input => {
		expect(JSON.stringify(input)).not.toContain("QuokkaCorp");
		return { text: input.findings, tokens: 10 };
	});
	expect(result.text).toBe("QuokkaCorp is cheaper.");
});

test("controller replay renders only the supplied turn and approved references", () => {
	const turn: ChatTurn = { turnId: "a", question: "Compare", reply: "Settled", activity: [
		{ turnId: "b", label: "not this question", state: "running" }, { turnId: "a", label: "Check", state: "failed" },
	], artifacts: [{ label: "Delivery quote", ref: "quote" }] };
	expect(renderChatTurn(turn, true)).toEqual(["Compare", "▾ Activity · 1", "Check · failed", "Settled", "Delivery quote · quote"]);
});
