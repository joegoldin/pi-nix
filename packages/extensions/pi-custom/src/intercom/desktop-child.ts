import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { rexId } from "./broker/types.ts";
import { registerTrackedChildReconciliation } from "./tracked-child.ts";

const OPEN = "pi-custom:desktop-child-open", CLOSED = "pi-custom:desktop-child-closed";
const exec = promisify(execFile);
const rex = async (...args: string[]): Promise<unknown> => JSON.parse((await exec("rex", ["--autostart=false", "--timeout=3s", ...args], {timeout: 4500, maxBuffer: 1024 * 1024})).stdout);
type Record = {parent: string; generation: string; child: string; server: string; session: string; window: string; opener: string; block: string};
function record(value: unknown): value is Record {
	if (!value || typeof value !== "object") return false;
	const r = value as Partial<Record>;
	return typeof r.parent === "string" && rexId(r.generation) && rexId(r.child) && rexId(r.server) && rexId(r.session, "session") && rexId(r.window, "window") && rexId(r.opener, "block") && rexId(r.block, "block") && r.opener !== r.block;
}

/** Ordinary desktop records are observation only. They never feed the managed owner or a permission provider. */
export function registerDesktopChildren(pi: ExtensionAPI) {
	let parent: string | undefined, active = new Map<string, Record>(), tail = Promise.resolve();
	const restore = (ctx: ExtensionContext) => {
		const session = ctx.sessionManager.getSessionId();
		if (parent === session) return;
		active = new Map(); parent = session;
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
	pi.registerCommand("child-open", {
		description: "Open an ordinary local Pi beside this pane and report when its block disappears. No automatic stop or forwarded permissions.",
		async handler(args, ctx) {
			if (ctx.mode !== "tui" || !ctx.hasUI) return;
			if (args.trim()) { ctx.ui.notify("/child-open takes no arguments. Assign work in the new Pi or via Intercom.", "warning"); return; }
			restore(ctx);
			const id = ctx.sessionManager.getSessionId(), generation = randomUUID(), child = randomUUID();
			try {
				const loc = await location();
				if (!loc) throw new Error("No live Rex parent");
				const raw = await rex("split", "-s", loc.session, "-b", loc.opener, "--focus=false", "--shell=none", "--cwd", ctx.cwd, "--json", "--", "pi", "--session-id", child);
				if (!raw || typeof raw !== "object" || !("anchor_id" in raw) || raw.anchor_id !== loc.opener || !("block_ids" in raw) || !Array.isArray(raw.block_ids) || raw.block_ids.length !== 1) throw new Error("Unknown placement");
				const r = {...loc, parent: id, generation, child, block: raw.block_ids[0]};
				if (!record(r) || id !== ctx.sessionManager.getSessionId() || id !== parent) throw new Error("Parent changed");
				pi.appendEntry(OPEN, r); active.set(generation, r);
				ctx.ui.notify(`Opened Pi ${child} in ${r.block}. Its permissions are local; use /quit there to finish.`, "info");
			} catch { ctx.ui.notify("Could not confirm a recorded child launch. Inspect Rex before retrying; no pane was closed.", "warning"); }
		},
	});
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
				pi.appendEntry(CLOSED, r.generation); active.delete(r.generation);
				notes.push({generation: r.generation, child: r.child, note: "worker_pane_closed" as const});
			}
			return notes;
		};
		const next = tail.then(reconcile); tail = next.then(() => {}, () => {}); return next;
	} });
}
