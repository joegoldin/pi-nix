import { execFile } from "node:child_process";
import { randomUUID, type KeyObject } from "node:crypto";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { newOwner, OWNER, stopReceipt } from "./desktop-stop.ts";
import type { Intercom } from "./runtime.ts";
import { rexId, type SessionInfo } from "./broker/types.ts";
import { registerTrackedChildReconciliation } from "./tracked-child.ts";
import { GRANT_FLAG } from "./delegation.ts";

const OPEN = "pi-custom:desktop-child-open", CLOSED = "pi-custom:desktop-child-closed";
const exec = promisify(execFile);
const rex = async (...args: string[]): Promise<unknown> => JSON.parse((await exec("rex", ["--autostart=false", "--timeout=3s", ...args], {timeout: 4500, maxBuffer: 1024 * 1024})).stdout);
export async function unfocusedWorker() {
	try {
		const loc = await rex("whoami", "--json") as {session_id: string; window_id: string; block_id: string};
		if (!rexId(loc.session_id, "session") || !rexId(loc.window_id, "window") || !rexId(loc.block_id, "block") || loc.block_id !== process.env.REX_BLOCK) return false;
		const view = await rex("api", "call", "-s", loc.session_id, "session.view") as {session_id: string; active_window_id: string; windows: {window_id: string; focused_block_id: string; zoomed_block_id?: string}[]};
		const w = view.windows.find(w => w.window_id === loc.window_id);
		return view.session_id === loc.session_id && rexId(view.active_window_id, "window") && !!w && rexId(w.focused_block_id, "block") &&
			(view.active_window_id !== loc.window_id || (w.focused_block_id !== loc.block_id && w.zoomed_block_id !== loc.block_id));
	} catch { return false; }
}
type Record = {parent: string; generation: string; child: string; server: string; session: string; window: string; opener: string; block: string};
function record(value: unknown): value is Record {
	if (!value || typeof value !== "object") return false;
	const r = value as Partial<Record>;
	return typeof r.parent === "string" && rexId(r.generation) && rexId(r.child) && rexId(r.server) && rexId(r.session, "session") && rexId(r.window, "window") && rexId(r.opener, "block") && rexId(r.block, "block") && r.opener !== r.block;
}

/** Restored records are observations; signing keys never enter the transcript or the child. */
export function registerDesktopChildren(pi: ExtensionAPI, runtime: () => Pick<Intercom, "livePeers" | "sendStop" | "grantUnlaunchable" | "grantChild"> | null) {
	let parent: string | undefined, active = new Map<string, Record>(), tail = Promise.resolve();
	const owned = new Map<string, {key: KeyObject; peer: SessionInfo; record: Record}>();
	pi.registerFlag(OWNER, {type: "string", description: "Disposable worker lifecycle binding (public; never permission authority)."});
	pi.on("session_shutdown", () => owned.clear());
	const restore = (ctx: ExtensionContext) => {
		const session = ctx.sessionManager.getSessionId();
		if (parent === session) return;
		active = new Map(); owned.clear(); parent = session;
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "custom") continue;
			if (entry.customType === OPEN && record(entry.data) && entry.data.parent === session) active.set(entry.data.generation, entry.data);
			if (entry.customType === CLOSED && rexId(entry.data)) active.delete(entry.data);
		}
	};
	const location = async () => {
		const raw = await rex("whoami", "--json");
		if (!raw || typeof raw !== "object") return;
		const r = raw as {instance_id?: unknown; session_id?: unknown; window_id?: unknown; block_id?: unknown};
		if (rexId(r.instance_id) && rexId(r.session_id, "session") && rexId(r.window_id, "window") && rexId(r.block_id, "block") && r.block_id === process.env.REX_BLOCK)
			return {server: r.instance_id, session: r.session_id, window: r.window_id, opener: r.block_id};
	};
	async function open(ctx: ExtensionContext, cwd?: string, model?: string, grant?: string) {
		if (ctx.mode !== "tui" || !ctx.hasUI) throw new Error("Tracked launch needs interactive Rex");
		const rt = runtime(), loc = await location();
		if (!rt || !loc) throw new Error("No live Rex parent");
		if (model && !/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,199}$/.test(model)) throw new Error("Invalid worker model");
		const unlaunchable = grant === undefined ? undefined : rt.grantUnlaunchable(grant);
		if (unlaunchable) throw new Error(unlaunchable);
		restore(ctx);
		const id = ctx.sessionManager.getSessionId(), generation = randomUUID(), child = randomUUID();
		const {flag, privateKey} = newOwner(id, child);
		const raw = await rex("split", "-s", loc.session, "-b", loc.opener, "--focus=false", "--shell=none", "--cwd", resolve(ctx.cwd, cwd ?? "."), "--json", "--", "pi", "--session-id", child, "--peer-auto-exit", `--${OWNER}`, flag, ...(grant ? [`--${GRANT_FLAG}`, grant] : []), ...(model ? ["--model", model] : []));
		if (!raw || typeof raw !== "object" || !("anchor_id" in raw) || raw.anchor_id !== loc.opener || !("block_ids" in raw) || !Array.isArray(raw.block_ids) || raw.block_ids.length !== 1) throw new Error("Unknown placement; inspect Rex before retrying");
		const r = {...loc, parent: id, generation, child, block: raw.block_ids[0]};
		if (!record(r) || id !== ctx.sessionManager.getSessionId() || id !== parent) throw new Error("Parent changed; inspect Rex before retrying");
		pi.appendEntry(OPEN, r); active.set(generation, r);
		// A matching advertised block alone does not identify a process. Match Rex's direct
		// command PID before pinning the broker's lifetime; never adopt an endpoint on resume.
		const end = Date.now() + 15_000;
		do {
			const peer = (await rt.livePeers()).find(p => p.id === child && p.endpointEpoch && p.rex?.blockId === r.block);
			if (peer) {
				const info = await rex("api", "call", "-s", loc.session, "com.superlogical.terminal.process", JSON.stringify({block_id: r.block}));
				if (info && typeof info === "object" && "child" in info && info.child && typeof info.child === "object" && "pid" in info.child && info.child.pid === peer.pid && parent === id && ctx.sessionManager.getSessionId() === id) {
					owned.set(child, {key: privateKey, peer, record: r});
					if (!grant) return `Started ${child} in ${r.block}. Send the assignment to pi:${child} using Intercom. Completion to ${id} defaults to graceful exit.`;
					// The claim proof follows registration; wait briefly so the brief can be signed.
					const claimBy = Date.now() + 5000;
					while (rt.grantChild(grant) !== child && Date.now() < claimBy && !ctx.signal?.aborted) await delay(100);
					return rt.grantChild(grant) === child
						? `Started ${child} in ${r.block} under launch grant ${grant}, which it claimed. Send the assignment to pi:${child} with grant "${grant}" and the paths it covers. Completion to ${id} defaults to graceful exit.`
						: `Started ${child} in ${r.block}, but it has not claimed launch grant ${grant} yet. Wait for the claim notice before sending under the grant; without it, messages are ordinary peer input.`;
				}
			}
			await delay(150);
		} while (Date.now() < end && !ctx.signal?.aborted);
		throw new Error(`Started block ${r.block}, but could not bind worker ${child}. Inspect it; do not launch a duplicate.`);
	}
	async function stop(ctx: ExtensionContext, child: string) {
		restore(ctx);
		const launch = owned.get(child), rt = runtime(), loc = await location();
		if (!rt || !launch || !loc || launch.record.parent !== ctx.sessionManager.getSessionId() || launch.record.server !== loc.server || launch.record.opener !== loc.opener || launch.record.session !== loc.session) throw new Error("Not a live child of this parent launch");
		const result = await rt.sendStop(launch.peer, stopReceipt(launch.key, launch.peer, launch.record.block));
		if (!result.delivered || result.delivery !== "socket_delivered") throw new Error("Stop not delivered to the original worker");
		// Delivery alone is not exit. Wait only for this command; there is no background watcher.
		const end = Date.now() + 5000;
		do {
			const inventory = await rex("api", "call", "-s", loc.session, "session.list_blocks") as {blocks: {block_id: string}[]};
			const live = Array.isArray(inventory.blocks) && inventory.blocks.every(b => b && rexId(b.block_id, "block")) ? inventory.blocks.map(b => b.block_id) : [];
			if (live.includes(loc.opener) && !live.includes(launch.record.block) && !(await rt.livePeers()).some(p => p.id === child && p.endpointEpoch === launch.peer.endpointEpoch) && (await location())?.server === loc.server) return `Verified ${child}'s launch endpoint exited and its disposable Rex block is gone.`;
			await delay(120);
		} while (Date.now() < end && !ctx.signal?.aborted);
		throw new Error("Stop delivered, but original endpoint exit and block closure are not yet confirmed. Inspect Rex; no pane was killed.");
	}
	pi.registerCommand("child-list", {
		description: "Show the recorded Pi IDs and Rex blocks for this parent's local launches.",
		async handler(_args, ctx) {
			if (ctx.mode !== "tui" || !ctx.hasUI) return;
			restore(ctx);
			ctx.ui.notify([...active.values()].map(r => `${r.child}: ${r.window} / ${r.block}`).join("\n") || "No recorded local child panes.", "info");
		},
	});
	registerTrackedChildReconciliation(pi, { reconcile(id, ctx) {
		const reconcile = async () => {
			restore(ctx);
			if (!active.size || id !== parent) return [];
			const batch = [...active.values()], loc = await location().catch(() => undefined);
			if (!loc) return [];
			const raw = await rex("api", "call", "-s", loc.session, "session.list_blocks").catch(() => undefined);
			if (!raw || typeof raw !== "object" || !("blocks" in raw) || !Array.isArray(raw.blocks) || !raw.blocks.every(b => b && rexId(b.block_id, "block"))) return [];
			const live = new Set(raw.blocks.map(b => b.block_id));
			const after = await location().catch(() => undefined);
			if (!after || after.server !== loc.server || after.opener !== loc.opener || after.session !== loc.session || !live.has(loc.opener) || ctx.sessionManager.getSessionId() !== id || parent !== id) return [];
			const notes = [];
			for (const r of batch) {
				if (r.opener !== loc.opener || r.server !== loc.server || r.session !== loc.session || live.has(r.block)) continue;
				pi.appendEntry(CLOSED, r.generation); active.delete(r.generation); owned.delete(r.child);
				notes.push({generation: r.generation, child: r.child, note: "worker_pane_closed" as const});
			}
			return notes;
		};
		const next = tail.then(reconcile); tail = next.then(() => {}, () => {}); return next;
	} });
	return {open, stop};
}
