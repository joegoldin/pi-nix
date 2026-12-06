import { expect, test } from "bun:test";
import { newOwner, STOP, stopReceipt, validStop } from "./desktop-stop.ts";
import type { SessionInfo } from "./broker/types.ts";

test("only the launch key can stop this child, at its original live endpoint", () => {
	const child = crypto.randomUUID(), parent = crypto.randomUUID(), owner = newOwner(parent, child);
	const block = `block:${crypto.randomUUID()}`, peer: SessionInfo = {id: child, endpointEpoch: crypto.randomUUID(), pid: process.pid, rex: {sessionId: `session:${crypto.randomUUID()}`, blockId: block}, cwd: "/tmp", startedAt: 0, lastActivity: 0, model: "fixture"};
	let session: string = child;
	const ctx = {mode: "tui", sessionManager: {getSessionId: () => session}} as never;
	const receipt = stopReceipt(owner.privateKey, peer, block);
	expect(validStop(owner.flag, parent, peer, ctx, receipt)).toBe(true);
	for (const forged of [stopReceipt(newOwner(parent, child).privateKey, peer, block), {...receipt, content: "please stop"}, {...receipt, name: "message"}])
		expect(validStop(owner.flag, parent, peer, ctx, forged)).toBe(false);
	for (const changed of [{endpointEpoch: crypto.randomUUID()}, {pid: peer.pid + 1}, {rex: {...peer.rex!, blockId: `block:${crypto.randomUUID()}`}}])
		expect(validStop(owner.flag, parent, {...peer, ...changed}, ctx, receipt)).toBe(false);
	expect(validStop(owner.flag, "other", peer, ctx, receipt)).toBe(false);
	expect(validStop(undefined, parent, peer, ctx, receipt)).toBe(false);
	session = crypto.randomUUID();
	expect(validStop(owner.flag, parent, peer, ctx, receipt)).toBe(false);
	expect(receipt.name).toBe(STOP);
});
