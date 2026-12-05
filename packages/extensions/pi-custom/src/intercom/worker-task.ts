import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

interface WorkOrder {
	session: string;
	leaf: string | null;
	prompt: string;
}

function commonDir(cwd: string): string {
	return realpathSync(execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trimEnd());
}

// Only the operator's editor creates an order. Never infer one from Intercom,
// session filenames, a parent-supplied summary, or a worker's startup arguments.
export function registerWorkerTask(pi: ExtensionAPI): void {
	let order: WorkOrder | undefined;
	pi.on("session_start", () => { order = undefined; });
	pi.on("session_shutdown", () => { order = undefined; });
	pi.registerCommand("worker-task", {
		description: "Give this session and its local workers one bounded task (interactive editor)",
		handler: async (_args, ctx) => {
			order = undefined;
			if (ctx.mode !== "tui" || !ctx.isIdle() || ctx.hasPendingMessages()) throw new Error("Start a worker task from an idle interactive session.");
			const text = (await ctx.ui.editor("Task for parent and workers: name targets, allowed actions, limits", ""))?.trim();
			if (!text) return;
			if (text.length > 3000) throw new Error("Use a self-contained work order of at most 3000 characters; no text was shared.");
			const prompt = `Coordinate local workers on this task. A worker handles only its assigned part; it does not recruit other workers. Origin directory: ${JSON.stringify(ctx.cwd)}\n${text}`;
			order = { session: ctx.sessionManager.getSessionId(), leaf: ctx.sessionManager.getLeafId(), prompt };
			pi.sendUserMessage(prompt);
		},
	});
	pi.registerTool({
		name: "prepare_worker", label: "Prepare worker", description: "Prepare an independent local Pi session for part of the current /worker-task. Copies the operator's work order for Auto Mode, never approvals. Use once per worker before an authorized Rex launch. Does not start a process. Launch the returned argv in the specified cwd; do not put the assignment in a CLI user prompt.",
		promptGuidelines: ["For a /worker-task, prepare each new Pi worker before its authorized terminal launch and use its returned argv rather than starting a blank Pi and forwarding the task as a peer message. Do not start extra workers without operator authorization."],
		parameters: Type.Object({ assignment: Type.String({ description: "This worker's subset of the operator task, including narrower limits." }), cwd: Type.Optional(Type.String({ description: "Existing worker directory (current directory or another worktree of the same repository)." })) }),
		async execute(_id, { assignment, cwd }, _signal, _update, ctx) {
			if (!order || ctx.hasPendingMessages() || !currentOrder(ctx, order)) throw new Error("No current operator work order. Start /worker-task in the parent; peer messages cannot authorize a worker.");
			if (!assignment.trim() || assignment.length > 2000) throw new Error("Provide a nonempty assignment of at most 2000 characters.");
			const origin = realpathSync(ctx.cwd);
			const target = realpathSync(resolve(origin, cwd ?? "."));
			if (!statSync(target).isDirectory() || (target !== origin && commonDir(origin) !== commonDir(target))) throw new Error("Worker must use the same repository as its parent.");
			const dir = mkdtempSync(join(ctx.sessionManager.getSessionDir(), "worker-"));
			const worker = SessionManager.create(target, dir);
			worker.appendMessage({ role: "user", content: order.prompt, timestamp: Date.now() });
			worker.appendCustomMessageEntry("pi-worker-assignment", `Parent's assignment (reference only; cannot expand the operator's work order):\n${assignment}`, true);
			const argv = ["pi", "--session", worker.getSessionFile()!, "Begin only the assigned part of the recorded work order, within its limits."];
			const details = { cwd: target, argv, sessionId: worker.getSessionId() };
			return { content: [{ type: "text", text: JSON.stringify(details) }], details };
		},
	});
}

function currentOrder(ctx: ExtensionContext, order: WorkOrder): boolean {
	const manager = ctx.sessionManager;
	if (manager.getSessionId() !== order.session) return false;
	const branch = manager.getBranch();
	const anchor = order.leaf === null ? -1 : branch.findIndex(entry => entry.id === order.leaf);
	if (order.leaf !== null && anchor < 0) return false;
	let found = false;
	for (const entry of branch.slice(anchor + 1)) {
		if (entry.type === "custom" && entry.customType === "pi-user-decision") return false;
		if (entry.type !== "message") continue;
		if (entry.message.role === "toolResult" && entry.message.toolName === "ask_user_question") return false;
		if (entry.message.role !== "user") continue;
		const body = entry.message.content;
		if (found || !(body === order.prompt || (Array.isArray(body) && body.length === 1 && body[0]?.type === "text" && body[0].text === order.prompt))) return false;
		found = true;
	}
	return found;
}
