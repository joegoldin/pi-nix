import { expect, it } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerTrackedChildReconciliation, rexChildInventory, TrackedChildren, type ChildOwner, type Attempt } from "./tracked-child.ts";

const id = (kind: string, n: number) => `${kind}:00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
function fixture() {
	const db = new DatabaseSync(":memory:");
	const parent = "parent", parentBlock = id("block", 1), blocks = new Set([parentBlock]);
	let n = 1, available = true, safe = true, ack = true, cancelled = false, matches = true;
	const reserved = new Map<string, string>();
	const owner: ChildOwner = {
		async release(_parent, generation) { const b = reserved.get(generation); if (b) blocks.delete(b); },
		async launch(_parent, generation) { const blockId = id("block", ++n); reserved.set(generation, blockId); blocks.add(blockId); return {child: `child-${n}`, process: `process-${n}`, server: "server", sessionId: id("session", 1), windowId: id("window", 1), blockId, parentBlock}; },
		async arm(a) { return !!db.prepare("SELECT 1 FROM tracked_child WHERE generation=?").get(a.generation); },
		async inventory(a) { return available ? {server: a.server, sessionId: a.sessionId, blocks: [...blocks]} : undefined; },
		async acknowledged() { return ack; },
		async cancel() { cancelled = matches; return cancelled; },
		async close(a, intent) { return matches && (intent === "parent" ? cancelled : safe) && blocks.delete(a.blockId); },
	};
	const restart = () => new TrackedChildren(db, owner);
	return { db, restart, tracker: restart(), parent, blocks, parentBlock, owner, safe(v: boolean) {safe = v;}, ack(v: boolean) {ack = v;}, available(v: boolean) {available = v;}, matches(v: boolean) {matches = v;} };
}

it("keeps settlement, delivery and confirmed closure separate across parent restart", async () => {
	const h = fixture(), a = await h.tracker.launch(h.parent, "task", "parent");
	expect(await h.tracker.selfClose(a, "result")).toBe(false);
	expect(h.tracker.settle(a, "result", "succeeded")).toBe(true);
	h.ack(false);
	expect(await h.tracker.selfClose(a, "result")).toBe(false);
	expect(h.tracker.status(h.parent)[0].result).toBe("result");
	h.ack(true); h.safe(false);
	expect(await h.tracker.selfClose(a, "result")).toBe(false);
	h.safe(true);
	expect(await h.tracker.selfClose(a, "result")).toBe(true);
	const restarted = h.restart();
	expect((await restarted.reconcile(h.parent)).map(r => r.note)).toEqual(["child_self_closed"]);
	expect(await restarted.reconcile(h.parent)).toEqual([]);
	expect(restarted.history(h.parent)).toEqual([{generation: a.generation, result: "result", outcome: "succeeded", note: "child_self_closed"}]);
	expect(await restarted.stop(h.parent, a.generation)).toBe(false);
});

it("reattaches a fresh database connection without replaying previously armed work", async () => {
	const h = fixture(), dir = mkdtempSync(join(tmpdir(), "pi-child-")), path = join(dir, "state.sqlite");
	let db = new DatabaseSync(path), arms = 0;
	h.owner.arm = async () => { arms++; return true; };
	try {
		const tracker = new TrackedChildren(db, h.owner), a = await tracker.launch(h.parent, "task", "parent");
		tracker.settle(a, "result", "succeeded"); db.close(); db = new DatabaseSync(path);
		const resumed = new TrackedChildren(db, h.owner);
		expect(resumed.status(h.parent)[0].result).toBe("result");
		h.blocks.delete(a.blockId);
		expect((await resumed.reconcile(h.parent))[0].note).toBe("worker_pane_closed");
		expect(arms).toBe(1);
	} finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

it("stops only the owned process and pane; another child in the same tab survives", async () => {
	const h = fixture(), a = await h.tracker.launch(h.parent, "one", "local"), b = await h.tracker.launch(h.parent, "two", "local");
	expect(await h.tracker.stop("other", a.generation)).toBe(false);
	h.matches(false); expect(await h.tracker.stop(h.parent, a.generation)).toBe(false);
	h.matches(true); expect(await h.tracker.stop(h.parent, a.generation)).toBe(true);
	expect(h.blocks.has(b.blockId)).toBe(true);
	expect((await h.tracker.reconcile(h.parent))[0].note).toBe("parent_stopped_child");
	expect(h.tracker.history(h.parent)[0].outcome).toBe("cancelled");
});

it("disconnect or missing parent proves nothing; manual close with unacknowledged result is consumed once", async () => {
	const h = fixture(), a = await h.tracker.launch(h.parent, "task", "parent");
	h.tracker.settle(a, "result", "succeeded"); h.ack(false); await h.tracker.selfClose(a, "result"); h.blocks.delete(a.blockId);
	h.available(false); expect(await h.tracker.reconcile(h.parent)).toEqual([]);
	h.available(true); h.blocks.delete(h.parentBlock); expect(await h.tracker.reconcile(h.parent)).toEqual([]);
	h.blocks.add(h.parentBlock);
	const notes = (await Promise.all([h.tracker.reconcile(h.parent), h.tracker.reconcile(h.parent)])).flat();
	expect(notes.map(r => r.note)).toEqual(["worker_pane_closed"]);
	let closed = false;
	h.owner.close = async () => { closed = true; return true; };
	expect(await h.tracker.stop(h.parent, a.generation)).toBe(true);
	expect(await h.tracker.stop(h.parent, a.generation)).toBe(false);
	expect(closed).toBe(false);
	expect(h.tracker.history(h.parent)[0].outcome).toBe("succeeded");
});

it("only a complete parent-scoped inventory produces a passive hook notice", async () => {
	const h = fixture(), a = await h.tracker.launch(h.parent, "task", "parent");
	let response: unknown = {blocks: [{block_id: h.parentBlock}, {}]};
	h.owner.inventory = rexChildInventory(a.server, async session => { expect(session).toBe(a.sessionId); return response; });
	const hooks = new Map<string, Function>();
	registerTrackedChildReconciliation({on: (name: string, handler: Function) => hooks.set(name, handler)} as never, h.tracker);
	expect([...hooks.keys()]).toEqual(["before_agent_start", "tool_result"]);
	const ctx = {sessionManager: {getSessionId: () => h.parent}};
	expect(await hooks.get("before_agent_start")!({}, ctx)).toBeUndefined();
	response = {blocks: [{block_id: h.parentBlock}]};
	const existing = {type: "text", text: "original"};
	const event = await hooks.get("tool_result")!({content: [existing]}, ctx);
	expect(event.content[0]).toBe(existing); expect(event.content[1].text).toContain("worker_pane_closed");
	expect(await hooks.get("before_agent_start")!({}, ctx)).toBeUndefined();
});

it("cleans the reserved process on failed arming without replaying or losing its durable identity",  async () => {
	const h = fixture(); h.owner.arm = async () => false;
	await expect(h.tracker.launch(h.parent, "task", "parent")).rejects.toThrow("did not arm");
	const [record] = h.restart().status(h.parent);
	expect(record.outcome).toBeNull();
	expect((await h.restart().reconcile(h.parent))[0].note).toBe("worker_pane_closed");
	expect(h.blocks.size).toBe(1);
});

it("releases even a reservation whose placement or database registration failed", async () => {
	for (const failure of ["placement", "database"]) {
		const h = fixture(), launch = h.owner.launch;
		h.owner.launch = async (...args) => {
			const p = await launch(...args);
			if (failure === "database") h.db.exec("DROP TABLE tracked_child");
			else p.blockId = h.parentBlock;
			return p;
		};
		await expect(h.tracker.launch(h.parent, "task", "parent")).rejects.toThrow();
		expect([...h.blocks]).toEqual([h.parentBlock]);
	}
});

it("stale receipts and failed work cannot self-close", async () => {
	const h = fixture(), a = await h.tracker.launch(h.parent, "task", "parent");
	for (const k of ["parent", "generation", "child", "process", "server", "windowId", "blockId"]) {
		const stale = {...a, [k]: "other"} as Attempt;
		expect(h.tracker.settle(stale, "result", "succeeded")).toBe(false);
		expect(await h.tracker.selfClose(stale, "result")).toBe(false);
	}
	expect(h.tracker.settle(a, "failure", "failed")).toBe(true);
	expect(await h.tracker.selfClose(a, "failure")).toBe(false);
	expect(h.blocks.has(a.blockId)).toBe(true);
});
