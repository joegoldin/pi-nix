import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { rexId } from "./broker/types.ts";

type Destination = "local" | "parent";
type Intent = "self" | "parent";
type Note = "child_self_closed" | "parent_stopped_child" | "worker_pane_closed";
interface Placement {
	child: string;
	/** Owner-issued identity of this process lifetime, not a reusable PID. */
	process: string;
	server: string;
	sessionId: string;
	windowId: string;
	blockId: string;
	parentBlock: string;
}
export interface Attempt extends Placement { generation: string; parent: string; destination: Destination }

/** Private capability of the isolated launcher. Never implement these from peer messages or inherited Rex IDs. */
export interface ChildOwner {
	/** Reserve a gated normal worker and disposable block; no task or management commands yet. */
	launch(parent: string, generation: string, task: string, destination: Destination): Promise<Placement>;
	/** Roll back this launch by its owner-side process reservation, never by placement from a failed registration.
	 * Idempotent even if launch failed before creation. Throws if cleanup cannot be confirmed. */
	release(parent: string, generation: string): Promise<void>;
	/** Release the task only after durable registration. Never replay on restart. */
	arm(a: Readonly<Attempt>): Promise<boolean>;
	/** Complete session.list_blocks of the live parent on the recorded server, or undefined if unknown. */
	inventory(a: Readonly<Attempt>): Promise<{server: string; sessionId: string; blocks: readonly string[]} | undefined>;
	acknowledged(a: Readonly<Attempt>, result: string): Promise<boolean>;
	/** Cancel through the worker owner. True only after this attempt's process tree is gone. */
	cancel(a: Readonly<Attempt>): Promise<boolean>;
	/** Compare-and-close this block (never its window). Atomically verify ownership; for self-close also
	 * require acknowledged input revision, no pending work, unfocused and no inspection. Unknown = false.
	 * True only for a matching close receipt, never merely because the block is already absent. */
	close(a: Readonly<Attempt>, intent: Intent): Promise<boolean>;
}
/** Adapt an already authenticated, server-pinned Rex RPC connection. Never select a server from child input. */
export function rexChildInventory(server: string, listBlocks: (sessionId: string) => Promise<unknown>): ChildOwner["inventory"] {
	return async a => {
		if (a.server !== server) return;
		const result = await listBlocks(a.sessionId);
		if (!result || typeof result !== "object" || !("blocks" in result) || !Array.isArray(result.blocks)) return;
		const blocks: string[] = [];
		for (const entry of result.blocks) {
			if (!entry || !rexId(entry.block_id, "block")) return;
			blocks.push(entry.block_id);
		}
		// Pin the session even if the parent moves. Reconciliation also requires the parent block in this inventory.
		return {server, sessionId: a.sessionId, blocks};
	};
}
interface Row { registration: string; result: string | null; outcome: "succeeded" | "failed" | "cancelled" | null; cleaned: number; intent: Intent | null; receipt: Intent | null; note: Note | null }
const identity = ["generation", "parent", "destination", "child", "process", "server", "sessionId", "windowId", "blockId", "parentBlock"] as const;

/** Construct only in the single writer with a private durable database. There is intentionally no default owner. */
export class TrackedChildren {
	private tail = Promise.resolve();
	constructor(private db: DatabaseSync, private owner: ChildOwner) {
		db.exec(`CREATE TABLE IF NOT EXISTS tracked_child (
			generation TEXT PRIMARY KEY, parent TEXT NOT NULL, registration TEXT NOT NULL,
			result TEXT, outcome TEXT, intent TEXT, receipt TEXT, note TEXT, cleaned INTEGER NOT NULL DEFAULT 0);
			CREATE UNIQUE INDEX IF NOT EXISTS tracked_live_block ON tracked_child
			(json_extract(registration,'$.server'), json_extract(registration,'$.blockId')) WHERE note IS NULL`);
	}
	// Inventory must not overtake an in-flight close before its receipt is recorded.
	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.tail.then(fn);
		this.tail = next.then(() => {}, () => {});
		return next;
	}
	async launch(parent: string, task: string, destination: Destination): Promise<Readonly<Attempt>> {
		if (!parent || !task.trim() || !["local", "parent"].includes(destination)) throw new Error("Invalid tracked launch");
		const generation = randomUUID();
		try {
			return await this.reserve(parent, generation, task, destination);
		} catch (error) {
			try { await this.owner.release(parent, generation); }
			catch (cleanup) { throw new AggregateError([error, cleanup], `Unconfirmed reservation cleanup: ${generation}`); }
			throw error;
		}
	}
	private async reserve(parent: string, generation: string, task: string, destination: Destination) {
		const p = await this.owner.launch(parent, generation, task, destination);
		if (!p.child || p.child === parent || !p.process || !p.server || !rexId(p.sessionId, "session") || !rexId(p.windowId, "window") ||
			!rexId(p.blockId, "block") || !rexId(p.parentBlock, "block") || p.blockId === p.parentBlock) throw new Error("Unverified child placement");
		const a = Object.freeze({child: p.child, process: p.process, server: p.server, sessionId: p.sessionId,
			windowId: p.windowId, blockId: p.blockId, parentBlock: p.parentBlock, generation, parent, destination});
		this.db.prepare("INSERT INTO tracked_child(generation,parent,registration) VALUES (?,?,?)").run(generation, parent, JSON.stringify(a));
		if (await this.owner.arm(a) !== true) throw new Error(`Tracked child did not arm: ${generation}`);
		return a;
	}
	status(parent: string) {
		// SAFETY: this private table is created above and written only by this class.
		const rows = this.db.prepare("SELECT * FROM tracked_child WHERE parent=? AND note IS NULL").all(parent) as unknown as Row[];
		return rows.map(({registration, result, outcome, intent}) => ({attempt: JSON.parse(registration) as Attempt, result, outcome, intent}));
	}
	/** Durable notes keyed by generation; reading history never consumes active work. */
	history(parent: string) {
		return this.db.prepare("SELECT generation, result, outcome, note FROM tracked_child WHERE parent=? AND note IS NOT NULL ORDER BY rowid").all(parent);
	}
	private match(a: Readonly<Attempt>) {
		// SAFETY: selecting the full row from the same single-writer schema as status().
		const row = this.db.prepare("SELECT * FROM tracked_child WHERE generation=? AND note IS NULL").get(a.generation) as unknown as Row | undefined;
		if (!row) return;
		const stored: Attempt = JSON.parse(row.registration);
		return identity.every(k => stored[k] === a[k]) ? row : undefined;
	}
	/** Accept only on the process/attempt-bound owner channel. result identifies the committed delivery. */
	settle(a: Readonly<Attempt>, result: string, outcome: "succeeded" | "failed"): boolean {
		const row = this.match(a);
		if (!row || !result || row.intent === "parent") return false;
		if (row.outcome) return row.result === result && row.outcome === outcome;
		this.db.prepare("UPDATE tracked_child SET result=?, outcome=? WHERE generation=?").run(result, outcome, a.generation);
		return true;
	}
	selfClose(receipt: Readonly<Attempt>, result: string) {
		const a = Object.freeze({...receipt});
		return this.enqueue(async () => {
			const row = this.match(a);
			if (!row || row.outcome !== "succeeded" || row.result !== result || row.intent === "parent" || row.receipt) return false;
			if (await this.owner.acknowledged(a, result) !== true) return false;
			return this.close(a, "self");
		});
	}
	stop(parent: string, generation: string) {
		return this.enqueue(async () => {
			// A manually closed pane can still have a live process or open review.
			// SAFETY: same private row schema as status(); both parent and launch must match.
			const row = this.db.prepare("SELECT * FROM tracked_child WHERE parent=? AND generation=?").get(parent, generation) as unknown as Row | undefined;
			if (!row || row.receipt || (row.note && (row.note !== "worker_pane_closed" || row.cleaned))) return false;
			const a: Attempt = Object.freeze(JSON.parse(row.registration));
			this.db.prepare("UPDATE tracked_child SET intent='parent' WHERE generation=?").run(generation);
			if (!row.cleaned) {
				if (await this.owner.cancel(a) !== true) return false;
				this.db.prepare("UPDATE tracked_child SET cleaned=1, outcome=COALESCE(outcome,'cancelled') WHERE generation=?").run(generation);
			}
			return row.note ? true : this.close(a, "parent");
		});
	}
	private async close(a: Readonly<Attempt>, intent: Intent) {
		this.db.prepare("UPDATE tracked_child SET intent=? WHERE generation=?").run(intent, a.generation);
		if (await this.owner.close(a, intent) !== true) return false;
		this.db.prepare("UPDATE tracked_child SET receipt=? WHERE generation=?").run(intent, a.generation);
		return true;
	}
	reconcile(parent: string) {
		return this.enqueue(async () => {
			const notes: {generation: string; child: string; note: Note}[] = [];
			for (const {attempt: a} of this.status(parent)) {
				const live = await this.owner.inventory(Object.freeze(a)).catch(() => undefined);
				if (!live || live.server !== a.server || live.sessionId !== a.sessionId || !Array.isArray(live.blocks) ||
					!live.blocks.every(b => rexId(b, "block")) || !live.blocks.includes(a.parentBlock) || live.blocks.includes(a.blockId)) continue;
				const row = this.match(a);
				if (!row) continue;
				const note: Note = row.receipt === "parent" ? "parent_stopped_child" : row.receipt === "self" ? "child_self_closed" : "worker_pane_closed";
				this.db.prepare("UPDATE tracked_child SET note=? WHERE generation=?").run(note, a.generation);
				notes.push({generation: a.generation, child: a.child, note});
			}
			return notes;
		});
	}
}

/** Install only in the trusted parent. Ordinary peers never consult Rex for child management. */
export function registerTrackedChildReconciliation(pi: ExtensionAPI, children: {
	reconcile(parent: string, ctx: ExtensionContext): ReturnType<TrackedChildren["reconcile"]>;
}) {
	const notice = async (ctx: ExtensionContext) => (await children.reconcile(ctx.sessionManager.getSessionId(), ctx)).map(n => `Tracked child ${JSON.stringify(n.child)} (${n.generation}): ${n.note}`).join("\n");
	pi.on("before_agent_start", async (_event, ctx) => {
		const content = await notice(ctx);
		if (content) return {message: {customType: "tracked-child-closure", content, display: false}};
	});
	pi.on("tool_result", async (event, ctx) => {
		const text = await notice(ctx);
		if (text) return {content: [...event.content, {type: "text", text}]};
	});
}
