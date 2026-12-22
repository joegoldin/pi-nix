// Background shell tasks: bg_run, bg_status, bg_logs, bg_kill, and /jobs,
// /logs and /kill for the person at the keyboard.
//
// A task is a shell command in its own process group, its stdout and stderr
// appended to one file under .pi/tasks. When it ends, a
// <background-task-notification> message tells the model, by default starting
// a follow-up turn, so the model never has to poll. Everything is in memory
// for the life of the session; on shutdown running tasks are killed.
//
// Behaviour and wording follow pi-background-tasks run with
// PI_BG_FEATURES=process, the only part of it this setup used.

import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, createWriteStream, existsSync, mkdirSync, openSync, readSync, statSync, type WriteStream } from "node:fs";
import { join, relative, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { activityKey, reportActivity, type ActivityStatus } from "../program-status.ts";
import { jobsPanel, taskNotification, taskOutcome, taskPanel, taskLog, taskWidget } from "./bg-ui.ts";
import {
	formatLogs,
	formatNotification,
	formatSize,
	formatSnapshotList,
	formatStarted,
	nameFromCommand,
	resolveId,
	sanitizeSegment,
	type TaskSnapshot,
} from "./bg-format.ts";

const MAX_LOG_BYTES = 50 * 1024;
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
const KILL_GRACE_MS = 3000;
const STOP_WAIT_MS = 4500;
const MAX_RECENT_TASKS = 100;
const STATUS_KEY = "background-tasks";
const WIDGET_KEY = "pi-custom:background";

type KillKind = "user" | "shutdown" | "timeout" | "output_cap";

interface Terminal {
	child: ChildProcess;
	read(width: number, height: number): string[];
}

type TerminalProvider = (job: { cwd: string; shell: string; command: string; append(data: Buffer): void }) => Terminal;

interface LogJob extends TaskSnapshot {
	absOutputPath: string;
	terminal?: Terminal;
}

interface Task extends LogJob {
	notify: boolean;
	trigger: boolean;
	child?: ChildProcess;
	stream?: WriteStream;
	bytes: number;
	killKind?: KillKind;
	timer?: ReturnType<typeof setTimeout>;
	finishing?: boolean;
	done: Promise<void>;
	resolveDone: () => void;
}

function snapshot(t: LogJob): TaskSnapshot {
	const { id, name, command, description, status, pid, exitCode, signal, error, startTime, endTime, outputPath } = t;
	return { id, name, command, description, status, pid, exitCode, signal, error, startTime, endTime, outputPath, absoluteOutputPath: t.absOutputPath };
}

/** The shell bg_run runs commands with: the user's, never as a login shell. */
function userShell(): string {
	return process.env.SHELL || "/bin/sh";
}

export interface WorkResultJobs {
	started(task: TaskSnapshot): void;
	/** True when the work-result controller owns the wake-up, not the receipt. */
	finished(task: TaskSnapshot): boolean;
}

export function registerBackgroundTasks(pi: ExtensionAPI, workResult?: WorkResultJobs): { running(): number } {
	const tasks = new Map<string, Task>();
	// Keep log metadata for /jobs, not process handles or terminal buffers.
	const archived = new Map<string, LogJob>();
	const archivedCounts = new Map<TaskSnapshot["status"], number>();
	const seen = new Set<string>();
	// Pinned to the first task's cwd for the session, so output stays in one
	// place even if the working directory changes.
	let runDir: string | undefined;
	let shuttingDown = false;
	let ctxRef: ExtensionContext | undefined;
	const reported = new Set<string>();
	let repaint: (() => void) | undefined;

	const list = () => [...tasks.values()];

	function refreshStatus(): void {
		const visible = list().filter(task => task.status === "running" || !seen.has(task.id)).slice(-100);
		const keys = new Set(visible.map(task => activityKey("background", task.id)));
		for (const key of reported) if (!keys.has(key)) { reportActivity(ctxRef, key, undefined); reported.delete(key); }
		const stateFor = (task: Task): ActivityStatus["state"] => task.status === "running" ? "working" : task.status === "completed" ? "done" : task.status === "failed" ? "error" : "idle";
		for (const task of visible) {
			const key = activityKey("background", task.id);
			const queued = task.status !== "running" && task.notify && task.trigger;
			reportActivity(ctxRef, key, { state: queued ? "working" : stateFor(task), title: task.name,
				message: queued ? "Background result queued for agent" : `Background task ${task.status}${task.exitCode !== undefined ? ` (exit ${task.exitCode})` : ""}` });
			reported.add(key);
		}
		const running = list().filter(task => task.status === "running").length;
		const queued = visible.some(task => task.status !== "running" && task.notify && task.trigger);
		reportActivity(ctxRef, "background", running || queued
			? { state: "working", title: "Background tasks", message: running ? `${running} background task${running === 1 ? "" : "s"} running` : "Background results queued for agent" }
			: visible.length ? { state: "idle", title: "Background tasks", message: "Background results available" } : undefined);
		repaint?.();
	}

	function directory(ctx: ExtensionContext): string {
		if (!runDir) {
			runDir = join(ctx.cwd, ".pi", "tasks", `${sanitizeSegment(ctx.sessionManager.getSessionId())}-${process.pid}`);
			mkdirSync(runDir, { recursive: true });
		}
		return runDir;
	}

	function prune(): void {
		const finished = list().filter((t) => t.status !== "running").sort((a, b) => a.startTime - b.startTime);
		while (tasks.size > MAX_RECENT_TASKS && finished.length) {
			const t = finished.shift()!;
			archived.set(t.id, { ...snapshot(t), absOutputPath: t.absOutputPath });
			archivedCounts.set(t.status, (archivedCounts.get(t.status) ?? 0) + 1);
			tasks.delete(t.id);
			seen.delete(t.id);
		}
	}

	function signalGroup(t: Task, signal: NodeJS.Signals): void {
		if (!t.child?.pid) return;
		try {
			process.kill(-t.child.pid, signal);
		} catch {
			// Already gone, or never got its own group; try the child itself.
			try {
				t.child.kill(signal);
			} catch {}
		}
	}

	function kill(t: Task, kind: KillKind): void {
		if (t.status !== "running" || t.killKind) return;
		t.killKind = kind;
		signalGroup(t, "SIGTERM");
		setTimeout(() => {
			if (t.status === "running") signalGroup(t, "SIGKILL");
		}, KILL_GRACE_MS).unref();
	}

	function append(t: Task, chunk: Buffer | string): void {
		if (!t.stream || t.killKind === "output_cap") return;
		const data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
		const room = MAX_OUTPUT_BYTES - t.bytes;
		if (data.length > room) {
			t.stream.write(data.subarray(0, Math.max(0, room)));
			t.bytes = MAX_OUTPUT_BYTES;
			t.stream.write(`\n\n[background task error: Output exceeded cap of ${formatSize(MAX_OUTPUT_BYTES)}; terminating task]\n`);
			t.error = `Output exceeded cap of ${formatSize(MAX_OUTPUT_BYTES)}`;
			kill(t, "output_cap");
			return;
		}
		t.bytes += data.length;
		t.stream.write(data);
	}

	async function finish(t: Task, code: number | null, signal: NodeJS.Signals | null): Promise<void> {
		// A failed spawn can report both "error" and "close".
		if (t.finishing) return;
		t.finishing = true;
		if (t.timer) clearTimeout(t.timer);
		t.exitCode = code ?? undefined;
		t.signal = signal ?? undefined;
		if (t.killKind === "user" || t.killKind === "shutdown") t.status = "killed";
		else if (t.killKind === "timeout" || t.killKind === "output_cap") t.status = "failed";
		else if (code === 0 && !signal && !t.error) t.status = "completed";
		else {
			t.status = "failed";
			t.error ??= `Exited with code ${code ?? "?"}${signal ? ` (${signal})` : ""}`;
		}
		// Terminal state is only published once the output is on disk, so a
		// notification never points at a file still being written.
		await new Promise<void>((resolve) => (t.stream ? t.stream.end(resolve) : resolve()));
		t.endTime = Date.now();
		t.child = undefined;
		t.resolveDone();
		if (!shuttingDown) {
			const result = snapshot(t);
			pi.events?.emit("pi-custom:chat-job", { id: t.id, status: t.status, exitCode: t.exitCode });
			const managed = workResult?.finished(result);
			if (managed) t.trigger = false;
			if (t.notify) pi.sendMessage(
				{ customType: "background-task-notification", content: formatNotification(result), display: true, details: result },
				{ deliverAs: "followUp", triggerTurn: t.trigger },
			);
		}
		prune();
		refreshStatus();
	}

	function start(
		ctx: ExtensionContext,
		opts: { name: string; command: string; description?: string; timeoutSeconds?: number; notify: boolean; trigger: boolean },
	): Task {
		const command = opts.command.trim();
		if (!command) throw new Error("Background command is empty");
		const dir = directory(ctx);
		let id = "";
		do id = `b${randomBytes(4).toString("hex")}`;
		while (tasks.has(id) || archived.has(id));
		const absOutputPath = join(dir, `${id}.output`);
		let resolveDone = () => {};
		const t: Task = {
			id,
			name: opts.name,
			command,
			description: opts.description,
			status: "running",
			startTime: Date.now(),
			outputPath: relative(ctx.cwd, absOutputPath) || absOutputPath,
			absOutputPath,
			notify: opts.notify,
			trigger: opts.trigger,
			bytes: 0,
			done: new Promise<void>((r) => (resolveDone = r)),
			resolveDone: () => resolveDone(),
		};
		t.stream = createWriteStream(absOutputPath, { flags: "a" });
		t.stream.on("error", (err) => {
			t.error = `Output file write failed: ${err.message}`;
			kill(t, "output_cap");
		});
		// Resolve the provider before spawning: duplicate listeners must never run a job twice.
		let startTerminal: TerminalProvider | undefined;
		pi.events?.emit("pi-custom:background-terminal", {
			provide: (provider: TerminalProvider) => { startTerminal ??= provider; },
		});
		t.terminal = startTerminal?.({ cwd: ctx.cwd, shell: userShell(), command, append: data => append(t, data) });
		const child = t.terminal?.child ?? spawn(userShell(), ["-c", command], {
			cwd: ctx.cwd,
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
			env: process.env,
		});
		t.child = child;
		t.pid = child.pid;
		if (!t.terminal) child.stdout?.on("data", (c) => append(t, c));
		child.stderr?.on("data", (c) => {
			if (t.terminal) t.error ??= stripTerminalSequences(c.toString()).trim();
			append(t, c);
		});
		child.on("error", (err) => {
			append(t, `\n[background task spawn error: ${err.message}]\n`);
			t.error = err.message;
			if (!t.child?.pid) void finish(t, null, null);
		});
		child.on("close", (code, signal) => void finish(t, code, signal));
		const timeout = Math.floor(opts.timeoutSeconds ?? 0);
		if (timeout > 0) {
			t.timer = setTimeout(() => {
				append(t, `\n[background task timeout: Timed out after ${timeout}s]\n`);
				t.error = `Timed out after ${timeout}s`;
				kill(t, "timeout");
			}, timeout * 1000);
		}
		tasks.set(id, t);
		workResult?.started(snapshot(t));
		prune();
		refreshStatus();
		return t;
	}

	async function stop(t: Task, kind: KillKind): Promise<void> {
		if (t.status !== "running") throw new Error(`Task ${t.id} is ${t.status}, not running`);
		kill(t, kind);
		const timedOut = await Promise.race([t.done.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), STOP_WAIT_MS))]);
		if (timedOut) throw new Error(`Task ${t.id} did not exit within ${STOP_WAIT_MS / 1000}s after cancellation`);
	}

	function readLog(t: LogJob, maxBytes: number, tail: boolean): { text: string; total: number; read: number } {
		if (!existsSync(t.absOutputPath)) throw new Error(`Output file does not exist for ${t.id}: ${t.outputPath}`);
		const total = statSync(t.absOutputPath).size;
		const read = Math.min(total, maxBytes);
		const buffer = Buffer.alloc(read);
		const fd = openSync(t.absOutputPath, "r");
		try {
			readSync(fd, buffer, 0, read, tail ? total - read : 0);
		} finally {
			closeSync(fd);
		}
		return { text: buffer.toString("utf8"), total, read };
	}

	const clampBytes = (n: number | undefined) =>
		n === undefined || !Number.isFinite(n) ? MAX_LOG_BYTES : Math.min(MAX_LOG_BYTES, Math.max(1, Math.floor(n)));

	pi.registerTool({
		name: "bg_run",
		label: "Background Run",
		description: `Start a named long-running shell command in the background and return immediately with a task ID and output path. By default, completed, failed, or killed terminal state is delivered automatically as <background-task-notification> and starts a follow-up agent turn; do not sleep or poll merely to wait. Output is written to .pi/tasks and model-visible logs are bounded to ${formatSize(MAX_LOG_BYTES)}.`,
		promptSnippet: "Start a named long-running shell command; default terminal notification wakes a follow-up turn, so yield instead of polling",
		promptGuidelines: [
			"Use bg_run instead of bash for commands expected to run for a long time, such as test suites, dev servers, watchers, or builds.",
			"When using bg_run, always set name to a concise 2-6 word human-readable label for the footer task dock; do not use the raw command as the name unless it is already short and meaningful.",
			"bg_run returns immediately. With notifyOnCompletion:true and triggerOnCompletion:true (both defaults), completed, failed, or killed terminal state is delivered as <background-task-notification> and automatically starts a follow-up agent turn.",
			"In interactive work outside /goal, set triggerOnCompletion:false for checks you intend to hand to work_result_wait, and for jobs that don't need a follow-up. This keeps the receipt without starting a separate model turn even if the job finishes before you hand it off.",
			"Outside /goal, if a running job could change your current interactive Result, finish independent work, then hand off its ID with work_result_wait before writing a final reply, even if the job was launched with default notifications. A draft that says a required check is still running is a cue to checkpoint, not publish.",
			"For detached or unrelated jobs, leave them out of the Result checkpoint. Do not call sleep, bg_status, or bg_logs merely to wait; use the notification or the appropriate wait tool.",
			"Treat <background-task-notification> as durable terminal truth. Do not call bg_status to reconfirm it; call bg_logs only when the task output is needed.",
			"Use bg_status/bg_logs only when the user explicitly requests an update, automatic notification or wake-up was deliberately disabled, there is concrete evidence the task is hung, or a terminal notification arrived and output details are needed.",
			"Do not disable notifications unless intentionally opting out of the completion receipt.",
			`bg_run uses ${userShell()} -c. Use its syntax or explicitly invoke bash -c for Bash scripts. Keep progress visible; avoid redirecting or buffering the whole job. Stdin is closed to input; disable prompts and pagers.`,
		],
		parameters: Type.Object({
			name: Type.String({
				description: "Short human-readable task name shown in the bg footer dock. Required; use 2-6 words, not the raw command.",
			}),
			command: Type.String({ description: "Shell command to start in the background" }),
			description: Type.Optional(Type.String({ description: "Optional longer human-readable context for the task" })),
			timeoutSeconds: Type.Optional(Type.Number({ description: "Optional timeout; task is failed and killed when exceeded" })),
			notifyOnCompletion: Type.Optional(
				Type.Boolean({
					description:
						"Whether to deliver the durable terminal notification. Default: true; disable only when deliberately taking over completion monitoring.",
				}),
			),
			triggerOnCompletion: Type.Optional(
				Type.Boolean({
					description:
						"Whether that notification should automatically trigger a follow-up agent turn. Default: true for bg_run; requires notifyOnCompletion.",
				}),
			),
		}),
		prepareArguments(raw) {
			if (!raw || typeof raw !== "object") throw new Error("bg_run arguments must be an object");
			const args = raw as Record<string, unknown>;
			if (typeof args.command !== "string") throw new Error("bg_run requires command string");
			// A missing name costs the dock label, not the call.
			const name =
				(typeof args.name === "string" && args.name.trim()) ||
				(typeof args.description === "string" && args.description.trim()) ||
				nameFromCommand(args.command);
			return { ...args, name } as never;
		},
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const notify = params.notifyOnCompletion ?? true;
			const trigger = params.triggerOnCompletion ?? true;
			const t = start(ctx, {
				name: params.name,
				command: params.command,
				description: params.description,
				timeoutSeconds: params.timeoutSeconds,
				notify,
				trigger,
			});
			const canCheckpoint = ctx.mode === "tui" && workResult !== undefined;
			return { content: [{ type: "text" as const, text: formatStarted(snapshot(t), notify, trigger, canCheckpoint) }], details: { task: snapshot(t) } };
		},
	});

	pi.registerTool({
		name: "bg_status",
		label: "Background Status",
		description:
			"Inspect one background task or list all running/recent background tasks. This is a point-in-time inspection tool, not a waiting primitive.",
		promptSnippet: "Inspect point-in-time status for one or all background tasks; never poll it as a wait loop",
		promptGuidelines: [
			"Use bg_status for deliberate point-in-time inspection, not as a waiting primitive.",
			"A running result is not an instruction to poll again. Do not repeatedly call bg_status while an automatic terminal notification is pending.",
			"Use bg_status when the user explicitly requests an update, automatic completion handling was disabled, or concrete evidence suggests a task is hung; terminal notifications do not need reconfirmation.",
		],
		parameters: Type.Object({
			taskId: Type.Optional(
				Type.String({ description: "Optional task ID or unambiguous prefix. If omitted, all running/recent tasks are returned." }),
			),
		}),
		async execute(_id, params) {
			const chosen = params.taskId ? [resolveId(list(), params.taskId)] : list();
			for (const task of chosen) if (task.status !== "running") seen.add(task.id);
			refreshStatus();
			const snaps = chosen.map(snapshot);
			return { content: [{ type: "text" as const, text: formatSnapshotList(snaps) }], details: { tasks: snaps } };
		},
	});

	pi.registerTool({
		name: "bg_logs",
		label: "Background Logs",
		description: `Read bounded output from a background task for deliberate inspection; this is not a waiting primitive. Output is capped at ${formatSize(MAX_LOG_BYTES)} for model safety and points to the full output file when truncated.`,
		promptSnippet: "Read bounded task output when needed; never tail it repeatedly as a wait loop",
		promptGuidelines: [
			"Use bg_logs with a modest maxBytes value only when task output is needed, without flooding context.",
			"Do not repeatedly call bg_logs to wait for completion while an automatic terminal notification is pending.",
			"Use bg_status first only when a deliberate inspection requires the current task state; do not reconfirm a terminal notification.",
		],
		parameters: Type.Object({
			taskId: Type.String({ description: "Task ID or unambiguous prefix" }),
			maxBytes: Type.Optional(
				Type.Number({ description: `Maximum bytes to return, capped at ${formatSize(MAX_LOG_BYTES)}. Default: ${formatSize(MAX_LOG_BYTES)}.` }),
			),
			tail: Type.Optional(Type.Boolean({ description: "Read the tail of the log when true, head when false. Default: true." })),
		}),
		async execute(_id, params) {
			const t = resolveId(list(), params.taskId);
			if (t.status !== "running") { seen.add(t.id); refreshStatus(); }
			const tail = params.tail ?? true;
			const { text, total, read } = readLog(t, clampBytes(params.maxBytes), tail);
			return {
				content: [{ type: "text" as const, text: formatLogs(text, total, read, tail, t.outputPath) }],
				details: { task: snapshot(t), path: t.outputPath, bytesRead: read, truncated: read < total, tail },
			};
		},
	});

	pi.registerTool({
		name: "bg_kill",
		label: "Background Kill",
		description: "Stop a running background task by ID. Fails loudly if the task is unknown or already finished.",
		promptSnippet: "Stop a running background task by ID",
		promptGuidelines: ["Use bg_kill when the user asks to stop a background task or when a bg_run command is no longer needed."],
		parameters: Type.Object({ taskId: Type.String({ description: "Task ID or unambiguous prefix to stop" }) }),
		async execute(_id, params) {
			const t = resolveId(list(), params.taskId);
			await stop(t, "user");
			const message = `Killed background task ${t.name} (${t.id}). Output: ${t.outputPath}`;
			return { content: [{ type: "text" as const, text: message }], details: { task: snapshot(t), message } };
		},
	});

	pi.registerMessageRenderer("background-task-notification", (message, options, theme) => {
		const t = message.details as TaskSnapshot | undefined;
		const task = t && !t.absoluteOutputPath && ctxRef ? { ...t, absoluteOutputPath: resolve(ctxRef.cwd, t.outputPath) } : t;
		return task ? taskNotification(task, theme, options.expanded, tasks.has(task.id)) : { render: () => [String(message.content)], invalidate() {} };
	});

	const overlay = { overlay: true, overlayOptions: { width: "90%", anchor: "center", modalInput: true } } as const;
	async function showLog(t: LogJob, ctx: ExtensionContext, bytes?: number, back = false) {
		let timer: ReturnType<typeof setInterval> | undefined;
		try {
			const terminal = ctx.mode === "tui" && bytes === undefined ? t.terminal : undefined;
			const job = snapshot(t);
			let log: string[] = [];
			let suffix = "";
			if (!terminal) {
				const { text, total, read } = readLog(t, clampBytes(bytes), true);
				if (ctx.mode !== "tui") return ctx.ui.notify(formatLogs(text, total, read, true, t.outputPath), "info");
				log = stripTerminalSequences(text).replace(/\r\n/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").split("\n");
				if (log.at(-1) === "") log.pop();
				if (!log.length) log.push("(no output yet)");
				if (read < total) suffix = ` · Last ${formatSize(read)} of ${formatSize(total)}`;
			}
			const title = `${terminal ? "Terminal" : "Logs"} · ${stripTerminalSequences(job.name).replace(/\s+/g, " ")}`;
			return await ctx.ui.custom<"back" | "close">((tui, theme, _keys, done) => {
				if (terminal && t.status === "running") timer = setInterval(() => {
					if (t.status !== "running") clearInterval(timer);
					tui.requestRender();
				}, 100);
				return taskPanel(title, log, [
					`${taskOutcome(job, theme)} · Snapshot${suffix}`,
					theme.fg("dim", `$ ${stripTerminalSequences(job.command).replace(/[\r\n]+/g, " ↵ ").replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")}`),
					taskLog(job, theme, true),
				], theme, { height: () => tui.terminal.rows, repaint: () => tui.requestRender() }, () => done("close"), back ? () => done("back") : undefined,
				terminal && { read: terminal.read, status: () => taskOutcome(t, theme), running: () => t.status === "running", error: () => t.error });
			}, overlay);
		} catch (err) { ctx.ui.notify((err as Error).message, "error"); }
		finally { clearInterval(timer); }
	}

	async function showJobs(ctx: ExtensionContext) {
		const jobs = [...archived.values(), ...list()].reverse().sort((a, b) => b.startTime - a.startTime);
		for (const t of tasks.values()) if (t.status !== "running") seen.add(t.id);
		refreshStatus();
		if (!ctx.hasUI || !jobs.length) return ctx.ui.notify(formatSnapshotList(jobs), "info");
		if (ctx.mode !== "tui") {
			const labels = jobs.map(t => `${stripTerminalSequences(t.name).replace(/\s+/g, " ")} · ${t.status[0].toUpperCase() + t.status.slice(1)} · ${t.id}`);
			const choice = await ctx.ui.select("Jobs · Select a job to inspect its logs", labels);
			if (choice !== undefined) await showLog(jobs[labels.indexOf(choice)]!, ctx);
			return;
		}
		let selected: string | undefined;
		for (;;) {
			const id = await ctx.ui.custom<string | undefined>((tui, theme, _keys, done) => jobsPanel(jobs.map(snapshot), selected, theme,
				{ height: () => tui.terminal.rows, repaint: () => tui.requestRender() }, done), overlay);
			if (id === undefined) return;
			selected = id;
			if (await showLog(jobs.find(job => job.id === id)!, ctx, undefined, true) === "close") return;
		}
	}

	pi.registerCommand("jobs", {
		description: "Browse this session’s background jobs and open their logs",
		handler: (_args, ctx) => showJobs(ctx),
	});

	pi.registerCommand("logs", {
		description: "Show the tail of a background task's output: /logs <id> [maxBytes]",
		getArgumentCompletions: prefix => list().filter(t => t.id.startsWith(prefix) || t.name.toLowerCase().includes(prefix.toLowerCase())).map(t => ({ value: t.id, label: t.name, description: t.id })),
		handler: async (args, ctx) => {
			const [id = "", bytes] = args.trim().split(/\s+/);
			try { await showLog(resolveId(list(), id), ctx, bytes ? Number(bytes) : undefined); }
			catch (err) { ctx.ui.notify((err as Error).message, "error"); }
		},
	});

	pi.registerCommand("kill", {
		description: "Stop a running background task: /kill <id>",
		getArgumentCompletions: (prefix) =>
			list()
				.filter((t) => t.status === "running" && t.id.startsWith(prefix))
				.map((t) => ({ value: t.id, label: t.id, description: t.name })),
		handler: async (args, ctx) => {
			try {
				const t = resolveId(list(), args);
				await stop(t, "user");
				ctx.ui.notify(`Killed ${t.name} (${t.id})`, "info");
			} catch (err) {
				ctx.ui.notify((err as Error).message, "error");
			}
		},
	});

	// A new turn consumes queued completions. Keep process history and logs, but
	// retire acknowledged terminal metadata instead of replaying old failures.
	const acknowledge = () => {
		for (const task of list()) if (task.status !== "running") seen.add(task.id);
		refreshStatus();
	};
	pi.on("agent_start", acknowledge);
	pi.on("input", event => { if (event.source === "interactive") acknowledge(); });

	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		shuttingDown = false;
		ctx.ui.setStatus(STATUS_KEY, undefined);
		if (ctx.mode === "tui") ctx.ui.setWidget(WIDGET_KEY, (tui, theme) => {
			repaint = () => tui.requestRender();
			return taskWidget(() => list().map(snapshot), seen, theme as never, () => ctx.ui.getToolsExpanded(), repaint, id => { const t = tasks.get(id); if (t) void showLog(t, ctx); }, () => { void showJobs(ctx); }, archivedCounts);
		}, { placement: "belowEditor" });
		refreshStatus();
	});

	pi.on("session_shutdown", async () => {
		shuttingDown = true;
		const running = list().filter((t) => t.status === "running");
		for (const t of running) {
			t.error = "Killed during Pi session shutdown";
			kill(t, "shutdown");
		}
		await Promise.race([Promise.all(running.map((t) => t.done)), new Promise((r) => setTimeout(r, STOP_WAIT_MS))]);
		reportActivity(ctxRef, "background", undefined);
		reported.clear();
		ctxRef?.ui.setWidget(WIDGET_KEY, undefined);
		repaint = undefined;
		runDir = undefined;
		ctxRef = undefined;
	});

	return { running: () => list().filter((t) => t.status === "running").length };
}
