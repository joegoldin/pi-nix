import { expect, test } from "bun:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { registerWorkResult } from "./work-result.ts";
import { workResultWidget } from "./work-result-ui.ts";
import type { TaskSnapshot } from "./bg-format.ts";

const task = (id: string, status: TaskSnapshot["status"] = "running"): TaskSnapshot => ({
	id, status, name: `${id} check`, command: "test", outputPath: `${id}.output`, startTime: Date.now() - 14000,
	...(status === "running" ? {} : { endTime: Date.now(), exitCode: status === "failed" ? 1 : 0 }),
});
const flush = async () => { await Promise.resolve(); };

function harness(waitMs?: number) {
	const handlers = new Map<string, Function>();
	const commands = new Map<string, Function>();
	const sent: { message: any; options: any }[] = [];
	const branch: any[] = [];
	const jumps: string[] = [];
	const notices: string[] = [];
	let widget: { render(width: number): string[]; handleMouse(event: any): unknown };
	let execute: Function;
	let editorInput: ((data: string) => { consume?: boolean } | undefined) | undefined;
	let goal = false;
	let idle = true;
	const ctx = { mode: "tui", isIdle: () => idle, hasPendingMessages: () => false,
		sessionManager: { getBranch: () => branch, getEntry: (id: string) => branch.find(entry => entry.id === id) },
		ui: {
			onEditorInput(handler: NonNullable<typeof editorInput>) {
				editorInput = handler;
				return () => { editorInput = undefined; };
			},
			setWidget(_key: string, factory?: Function) { if (factory) widget = factory({ requestRender() {} }, { fg: (_color: string, text: string) => text, bold: (text: string) => text }); },
			notify: (text: string) => notices.push(text), scrollToSessionEntry: (id: string) => { jumps.push(id); return true; },
		},
	};
	const jobs = registerWorkResult({
		on: (name: string, handler: Function) => handlers.set(name, handler),
		registerCommand: (name: string, command: any) => commands.set(name, command.handler),
		registerTool: (tool: any) => { execute = tool.execute; },
		registerMessageRenderer() {},
		sendMessage(message: any, options: any) {
			sent.push({ message, options });
			branch.push({ type: "custom_message", ...message });
		},
	} as never, () => goal, waitMs);
	const emit = (name: string, event = {}) => handlers.get(name)?.(event, ctx);
	emit("session_start");
	return {
		jobs, sent, branch, jumps, notices, ctx, emit,
		goal: () => { goal = true; },
		start(messageType: "user" | "custom" = "user", message = sent.at(-1)?.message) {
			idle = false;
			emit("before_agent_start", { messageType, message });
			emit("agent_start");
			if (messageType === "user") emit("message_start", { message: { role: "user" } });
		},
		finish(aborted = false) { idle = true; emit("agent_settled", { aborted }); },
		wait: async (jobIds: string[], progress?: string) => (await execute("call", { jobIds, progress }, undefined, undefined, ctx)).content[0].text as string,
		answer(id: string, text: string) {
			const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] };
			branch.push({ type: "message", id, message });
			emit("turn_end", { message, messageEntryId: id, outcome: "completed" });
		},
		commands,
		command: (name: string) => commands.get(name)?.("", ctx),
		key: (data: string) => editorInput?.(data),
		rows: (width = 80) => widget!.render(width),
		click: (y: number, x = 0) => widget!.handleMouse?.({ type: "click", button: "left", y, x }),
		shutdown: () => emit("session_shutdown"),
	};
}

test("a failing selected check wakes review early, a rerun stays in the same work, and the full reply is jumpable", async () => {
	const h = harness();
	try {
		h.start();
		for (const id of ["fast", "broad", "other", "watcher"]) h.jobs.started(task(id));
		await h.wait(["fast", "broad", "other"], "Running verification");
		h.finish();
		expect(h.jobs.summaryStart()).toBe(false);
		expect(h.rows().join(" ")).toMatch(/Result · Waiting for checks.*fast check.*14s.*watcher check.*Running verification/);
		expect(h.jobs.finished(task("fast", "completed"))).toBe(true);
		await flush();
		expect(h.sent).toHaveLength(0);
		expect(h.jobs.finished(task("broad", "failed"))).toBe(true);
		await flush();
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].message.content).toMatch(/Reassess.*|invalidates/);
		expect(h.sent[0].message.content).toContain("<status>failed</status>");
		expect(h.sent[0].message.content).toContain("other check (other)");
		h.start("custom");
		h.jobs.started(task("rerun"));
		await h.wait(["broad", "other", "rerun"], "Checking whether the failure was pre-existing");
		expect(h.rows().join(" ")).toMatch(/Reassessing.*rerun check.*broad check.*Failed.*what these outcomes mean.*pre-existing/);
		h.finish();
		h.jobs.finished(task("other", "completed"));
		h.jobs.finished(task("rerun", "completed"));
		await flush();
		expect(h.sent).toHaveLength(2);
		expect(h.sent[1].message.content).toContain("<task-id>rerun</task-id>");
		h.start("custom");
		const answer = "First paragraph with evidence.\n\nSecond paragraph with limitations.\n\n" + "Full details. ".repeat(80);
		h.answer("full", answer);
		h.finish();
		expect(h.jobs.summaryStart()).toBeNumber();
		expect(h.sent.at(-1)?.message.details).toEqual({ entryId: "full", kind: "final" });
		expect(h.branch.find(entry => entry.id === "full").message.content[0].text).toBe(answer);
		expect(h.rows()).toEqual([]);
		h.click(0);
		await h.command("result");
		expect(h.jumps).toEqual(["full"]);
		expect(h.jobs.finished(task("watcher", "completed"))).toBe(false);
	} finally { h.shutdown(); }
});

test("the in-progress result wraps the whole status without clipping or a scroll action", async () => {
	const h = harness();
	try {
		h.start();
		h.jobs.started(task("check"));
		const progress = "Validating the rendered frame against the baseline. ".repeat(6) + "The last line stays visible.";
		await h.wait(["check"], progress);
		for (const width of [54, 110]) {
			const rows = h.rows(width);
			expect(rows.every(row => visibleWidth(row) === width)).toBe(true);
			expect(rows.slice(2, -3).map(row => row.slice(2, -2).trim()).join(" ")).toBe(progress);
			expect(rows.at(-3)).toContain("Alt+R Show interim report");
			expect(rows.at(-2)).toContain("Checks will keep running.");
		}
	} finally { h.shutdown(); }
});

test("the Result panel keeps plain status labels and the full action at narrow widths", () => {
	const slots: string[] = [];
	const widget = workResultWidget({
		fg(slot, text) { slots.push(`${slot}:${text}`); return `\x1b[34m${text}\x1b[39m`; },
		bold: text => text,
		italic: text => text,
	}, () => ({ title: "Waiting for checks", jobs: [{ ...task("opaque-id", "failed"), name: "Local tests" }],
		progress: "Verifying", canPublish: true }));
	const rows = widget.render(24).map(stripTerminalSequences);
	expect(rows.every(row => visibleWidth(row) === 24)).toBe(true);
	const body = rows.slice(1, -1).map(row => row.slice(2, -2).trim()).join(" ");
	expect(body).toContain("Local tests · × Failed · exit 1");
	expect(body).not.toContain("opaque-id");
	expect(body).toContain("Alt+R Show interim report");
	expect(slots).toContain("text:Verifying");
	expect(slots).toContain("error:× Failed · exit 1");
});

for (const cause of ["hotkey", "deadline"] as const) {
	test(`${cause} publishes an interim report and gets one material-change review without holding the result open`, async () => {
		const h = harness(cause === "deadline" ? 5 : undefined);
		try {
			h.start();
			h.jobs.started(task("slow"));
			await h.wait(["slow"]);
			h.finish();
			if (cause === "hotkey") {
				expect(h.commands.has("show-result")).toBe(false);
				h.emit("ui_prompt_start");
				expect(h.rows().join(" ")).toContain("Waiting for you");
				expect(h.rows().join(" ")).not.toContain("Show interim report");
				expect(h.key("\x1br")).toBeUndefined();
				h.emit("ui_prompt_end");
				expect(h.rows(1).every(row => visibleWidth(row) <= 1)).toBe(true);
				expect(h.rows(24).every(row => visibleWidth(row) === 24)).toBe(true);
				const rows = h.rows();
				const action = rows.findIndex(row => row.includes("Alt+R Show interim report"));
				expect(action).toBeGreaterThan(0);
				expect(rows[0]).toStartWith("╭");
				expect(rows.at(-1)).toEndWith("╯");
				expect(h.click(action, 2)).toBeUndefined();
				expect(h.key("r")).toBeUndefined();
				expect(h.key("\x1br")).toEqual({ consume: true });
				expect(h.key("\x1br")).toBeUndefined();
			} else {
				await Bun.sleep(20);
			}
			expect(h.sent).toHaveLength(1);
			expect(h.sent[0].message.content).toContain("Publish a full interim report now");
			expect(h.sent[0].message.content).toContain("slow check (slow)");
			h.start("custom");
			expect(h.rows().join(" ")).toMatch(/Preparing interim result.*verified so far.*checks keep running/);
			expect(await h.wait(["slow"])).toContain("The wait was released");
			h.answer("interim", "The wider check is not verified yet.");
			h.finish();
			expect(h.sent.at(-1)?.message.details).toEqual({ entryId: "interim", kind: "interim" });
			expect(h.rows()).toEqual([]);
			expect(h.jobs.finished(task("slow", "failed"))).toBe(true);
			await flush();
			expect(h.sent).toHaveLength(3);
			expect(h.sent[2].message.content).toContain("Only if they materially change");
			h.start("custom");
			expect(h.rows().join(" ")).toMatch(/Reviewing the interim result.*post an update only if/);
			if (cause === "hotkey") h.answer("update", "The wider check failed; this changes the verification result.");
			h.finish();
			if (cause === "hotkey") {
				expect(h.sent.at(-1)?.message.details).toEqual({ entryId: "update", kind: "update" });
			} else {
				expect(h.sent).toHaveLength(3);
				await h.command("result");
				expect(h.jumps).toEqual(["interim"]);
			}
		} finally { h.shutdown(); }
	});
}

test("a completed job before the checkpoint is returned synchronously without another wake or a pending widget", async () => {
	const h = harness();
	try {
		h.start();
		h.jobs.started(task("early"));
		expect(h.jobs.finished(task("early", "failed"))).toBe(false);
		expect(await h.wait(["early"])).toContain("<status>failed</status>");
		h.answer("reply", "The check failed before I finished.");
		h.finish();
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].options.triggerTurn).toBe(false);
	} finally { h.shutdown(); }
});

test("new user work and branch changes cannot inherit stale jobs or navigation targets", async () => {
	const h = harness();
	try {
		h.start();
		h.answer("first", "Original result.");
		h.finish();
		h.start();
		h.jobs.started(task("old"));
		await h.wait(["old"]);
		h.finish();
		h.start();
		expect(await h.wait(["old"])).toContain("Not jobs from this request");
		expect(h.jobs.finished(task("old", "completed"))).toBe(true);
		await flush();
		h.finish(true);
		expect(h.sent).toHaveLength(1);
		h.emit("session_tree");
		await h.command("result");
		expect(h.jumps).toEqual(["first"]);
		h.branch.splice(0, 1);
		h.emit("session_tree");
		await h.command("result");
		expect(h.notices.at(-1)).toMatch(/No marked result/);
	} finally { h.shutdown(); }
});

test("delivered queued input replaces the old checkpoint and can mark its own reply in the same native run", async () => {
	const h = harness();
	try {
		h.start();
		h.jobs.started(task("first-request"));
		await h.wait(["first-request"]);
		h.emit("message_start", { message: { role: "user" } });
		expect(await h.wait(["first-request"])).toContain("Not jobs from this request");
		h.answer("new-answer", "Answer to the queued request.");
		h.finish();
		expect(h.sent.at(-1)?.message.details).toEqual({ entryId: "new-answer", kind: "final" });
		expect(h.jobs.finished(task("first-request", "failed"))).toBe(true);
		await flush();
		expect(h.sent).toHaveLength(1);
	} finally { h.shutdown(); }
});

test("queued background receipts do not replace the full Result with a clarification", async () => {
	const h = harness();
	try {
		h.start();
		h.answer("full", "Full report with the changes, verification, and limitations.");
		for (const id of ["pass", "failed"]) {
			h.emit("message_start", { message: { role: "custom", customType: "background-task-notification" } });
			h.answer(id, "Clarification about this one task.");
		}
		h.finish();
		expect(h.sent.map(({ message }) => message.details)).toEqual([{ entryId: "full", kind: "final" }]);
		await h.command("result");
		expect(h.jumps).toEqual(["full"]);
	} finally { h.shutdown(); }
});

test("a provider error closes an active checkpoint instead of leaving a stuck panel", async () => {
	const h = harness();
	try {
		h.start();
		h.jobs.started(task("pending"));
		await h.wait(["pending"]);
		h.emit("turn_end", { message: { role: "assistant", stopReason: "error", content: [] }, outcome: "error" });
		h.finish();
		expect(h.rows()).toEqual([]);
		expect(h.jobs.finished(task("pending", "completed"))).toBe(true);
		await flush();
		expect(h.sent).toEqual([]);
	} finally { h.shutdown(); }
});

test("/goal and headless runs keep their existing completion workflow", async () => {
	for (const mode of ["goal", "rpc"]) {
		const h = harness();
		try {
			if (mode === "goal") h.goal(); else h.ctx.mode = "rpc";
			h.start();
			h.jobs.started(task("outside"));
			expect(await h.wait(["outside"])).toContain("only available");
			expect(h.jobs.finished(task("outside", "completed"))).toBe(false);
			h.answer("unmarked", "Normal response.");
			h.finish();
			expect(h.sent).toEqual([]);
		} finally { h.shutdown(); }
	}
});
