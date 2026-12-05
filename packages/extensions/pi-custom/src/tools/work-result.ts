import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import type { WorkResultJobs } from "./bg.ts";
import { formatNotification, type TaskSnapshot } from "./bg-format.ts";
import { oneLine, SHOW_RESULT_KEY, workResultWidget } from "./work-result-ui.ts";

const MARK = "pi-custom:work-result";
const WAKE = "pi-custom:work-result-review";
const WIDGET = "pi-custom:work-result";
const WAIT_MS = 5 * 60_000;

type Interim = "requested" | "deadline";
type ResultKind = "final" | "interim" | "update";
type Assessment = "Succeeded" | "Partial" | "Failed";
type ResultMark = { entryId: string; kind: ResultKind; assessment?: Assessment };
interface Work {
	startedAt: number;
	jobs: Map<string, TaskSnapshot>;
	selected: Set<string>;
	delivered: Set<string>;
	progress?: string;
	deadline?: ReturnType<typeof setTimeout>;
	interim?: Interim;
	interimSent?: boolean;
	lateReview?: "pending" | "running";
	candidate?: string;
	failed?: boolean;
	assessment?: Assessment;
	checkpoint: boolean;
}

const selected = (work: Work) => [...work.selected].map(id => work.jobs.get(id)!);
const pending = (jobs: TaskSnapshot[]) => jobs.filter(job => job.status === "running");
const outcomes = (jobs: TaskSnapshot[]) => jobs.filter(job => job.status !== "running");
const markLabel = (kind?: ResultKind) => kind === "update" ? "Result update" : kind === "interim" ? "Interim result" : "Result";

function reviewText(ready: TaskSnapshot[], running: TaskSnapshot[], interim?: Interim, late?: boolean): string {
	const instruction = late
		? "The checks left running after the interim report have now finished. Compare their outcomes with the published report. Only if they materially change its findings or verification, give the user a clearly labeled update. Otherwise end without a reply. Do not start or wait for more jobs in this review."
		: interim
		? `${interim === "requested" ? "The user chose Show interim report." : "The wait reached its time limit."} Publish a full interim report now based on current evidence. Name unverified checks; do not wait for, poll, or stop the remaining jobs. Do not claim success for pending verification.`
		: "Reassess the work using these outcomes before publishing. If an outcome invalidates an assumption, investigate and continue the work rather than releasing an earlier draft. A final result should be a normal, complete assistant reply, not a tool call. If you need more background checks, update work_result_wait.";
	return [instruction, ...ready.map(formatNotification), ...(running.length ? ["Still running:", ...running.map(job => `- ${oneLine(job.name)} (${job.id})`)] : [])].join("\n\n");
}

export function registerWorkResult(pi: ExtensionAPI, goalActive: () => boolean, waitMs = WAIT_MS, onResult?: (id: string, ctx: ExtensionContext) => Promise<void>): WorkResultJobs & { summaryStart(): number | false | undefined } {
	// Ownership survives a branch change or "show now" until the job exits,
	// so its receipt cannot restart a work session that was already closed.
	const owned = new Set<string>();
	let ctxRef: ExtensionContext | undefined;
	let work: Work | undefined;
	let participating = false;
	let firstUserMessage = false;
	let busy = false;
	let prompting = false;
	let repaint: (() => void) | undefined;
	let unsubscribeKey: (() => void) | undefined;
	let tick: ReturnType<typeof setInterval> | undefined;
	let summaryStart: number | false | undefined;
	let latest: ResultMark | undefined;

	function clearDeadline(current: Work) {
		clearTimeout(current.deadline);
		current.deadline = undefined;
	}

	function reset() {
		if (work) clearDeadline(work);
		work = undefined;
		participating = false;
		refresh();
	}

	function refresh() {
		if (work && !prompting && (work.checkpoint || work.lateReview === "running") && (busy || pending(selected(work)).length)) {
			tick ??= setInterval(() => repaint?.(), 80).unref();
		} else if (tick) {
			clearInterval(tick);
			tick = undefined;
		}
		repaint?.();
	}

	function dispatch(): boolean {
		const current = work;
		if (!current || busy || prompting || goalActive() || !ctxRef?.isIdle() || ctxRef.hasPendingMessages()) return false;
		const jobs = selected(current);
		const running = pending(jobs);
		const ready = outcomes(jobs).filter(job => !current.delivered.has(job.id));
		const late = current.lateReview === "pending";
		if (late) {
			if (running.length) return false;
			if (!ready.length) { reset(); return false; }
			current.lateReview = "running";
		} else {
			if (!current.checkpoint || current.interimSent) return false;
			// Batch ordinary successes; a failure can change the next useful action now.
			if (!current.interim && (!ready.length || (running.length && ready.every(job => job.status === "completed")))) return false;
			current.interimSent = Boolean(current.interim);
		}
		for (const job of ready) current.delivered.add(job.id);
		current.assessment = undefined;
		current.candidate = undefined;
		current.progress = undefined;
		if (current.interim || !running.length) clearDeadline(current);
		pi.sendMessage({ customType: WAKE, content: reviewText(ready, running, current.interim, late), display: false }, { deliverAs: "followUp", triggerTurn: true });
		refresh();
		return true;
	}

	function showNow(reason: Interim): boolean {
		if (!work?.checkpoint || work.interim || (reason === "requested" && prompting) || !pending(selected(work)).length) return false;
		work.interim = reason;
		work.candidate = undefined;
		clearDeadline(work);
		dispatch();
		refresh();
		return true;
	}

	function restoreMark(ctx: ExtensionContext) {
		const branch = ctx.sessionManager.getBranch();
		const ids = new Set(branch.filter(entry => entry.type === "message" && entry.message.role === "assistant").map(entry => entry.id));
		latest = undefined;
		for (const entry of [...branch].reverse()) {
			if (entry.type !== "custom_message" || entry.customType !== MARK) continue;
			const mark = entry.details as ResultMark | undefined;
			if (mark && ids.has(mark.entryId)) { latest = mark; break; }
		}
	}

	function jump(ctx: ExtensionContext) {
		if (!latest) ctx.ui.notify("No marked result on this branch yet.", "info");
		else if (!ctx.ui.scrollToSessionEntry?.(latest.entryId)) ctx.ui.notify("Result navigation requires the fullscreen transcript.", "info");
	}

	pi.registerCommand("result", { description: "Jump to the start of the latest work result", handler: async (_args, ctx) => jump(ctx) });

	pi.registerTool({
		name: "work_result_assess", label: "Assess result",
		description: "Record the verdict for the next interactive Result title. Does not publish an answer or complete work.",
		promptGuidelines: ["Before a final interactive work report, assess the user's request as a whole: Succeeded only with evidence, Partial for incomplete or unverified work, Failed for a failed request. Skip for ordinary conversation. Then write the full reply, leading with evidence. Never infer success from a job exit code."],
		parameters: Type.Object({ assessment: Type.Union([Type.Literal("Succeeded"), Type.Literal("Partial"), Type.Literal("Failed")]) }),
		async execute(_id, { assessment }) {
			const active = work && participating && !goalActive();
			if (active) work!.assessment = assessment;
			return { content: [{ type: "text" as const, text: active ? `Result title: ${assessment}. Write the evidence in your reply.` : "No interactive Result is active." }], details: {} };
		},
	});

	pi.registerTool({
		name: "work_result_wait",
		label: "Work result checkpoint",
		description: "Hand off to Pi while waiting for named bg_run jobs relevant to the current interactive work result. Keeps live status visible and wakes you with new evidence. No draft or summary is required.",
		promptSnippet: "Wait at a work-result checkpoint for specific background checks, without polling or releasing a premature final answer",
		promptGuidelines: [
			"Lead the final report with the specific evidence, failed step, or unresolved question. Separate verification and limits from navigation; never infer the outcome of the request from a process exit code.",
			"Before publishing an interactive Result outside /goal, check whether any bg_run jobs from this request could change what you report or mark complete. Once independent work is done, call work_result_wait with those IDs and yield without a final reply, polling or sleeping. Use the outcomes to publish one Result.",
			"Use only jobs whose outcomes could change the answer. Don't wait for detached services, watchers, unrelated work or results already accounted for. If you need the user, ask immediately instead of waiting; an empty jobIds list releases an existing checkpoint.",
			"Reevaluate on a work-result review, including failures and the possibility that more work is needed. To publish, write the normal full final answer in your own assistant reply; do not compress it for the widget or duplicate it in a tool call.",
			"If the user chooses Show interim report or the wait expires, give a full interim report from the available evidence, stating pending verification. Do not wait for or kill the remaining jobs.",
		],
		parameters: Type.Object({
			jobIds: Type.Array(Type.String(), { description: "Exact bg_run IDs for this request. Replaces the prior selection; empty releases the checkpoint." }),
			progress: Type.Optional(Type.String({ description: "A short user-facing status line, not the final answer." })),
		}),
		async execute(_id, { jobIds, progress }, _signal, _onUpdate, ctx) {
			const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
			if (!work || !participating || ctx.mode !== "tui" || goalActive()) return reply("Work-result checkpoints are only available for current interactive work outside /goal. Use the normal background notification or /goal wait workflow instead.");
			if (work.lateReview) return reply("This review is for updating the published result, not for starting a new wait.");
			if (work.interim) return reply("The wait was released. Give an interim report now; do not wait again.");
			const { jobs: jobMap } = work;
			const invalid = jobIds.filter(id => !jobMap.has(id));
			if (invalid.length) return reply(`Not jobs from this request: ${invalid.join(", ")}. Use exact bg_run IDs from this request.`);
			work.selected = new Set(jobIds);
			work.progress = progress ? oneLine(progress) : undefined;
			const jobs = selected(work);
			const running = pending(jobs);
			const ready = outcomes(jobs);
			for (const job of running) owned.add(job.id);
			for (const job of ready) work.delivered.add(job.id);
			if (running.length) {
				work.checkpoint = true;
				work.deadline ??= setTimeout(() => showNow("deadline"), waitMs).unref();
			} else {
				clearDeadline(work);
			}
			refresh();
			const status = running.length ? `Checkpoint holds the result for ${running.map(job => job.id).join(", ")}. Do independent work if useful; otherwise yield without a final answer.` : "No selected checks are still pending. Reassess any outcomes below and continue work or give your full reply.";
			return reply([status, ...ready.map(formatNotification)].join("\n\n"));
		},
	});

	function startUserWork() {
		reset();
		work = { startedAt: Date.now(), jobs: new Map(), selected: new Set(), delivered: new Set(), checkpoint: false };
		participating = true;
	}

	pi.on("before_agent_start", (event, ctx) => {
		participating = false;
		firstUserMessage = false;
		if (ctx.mode !== "tui" || goalActive()) return;
		if (event.messageType === "user") {
			startUserWork();
			firstUserMessage = true;
		} else if (event.message.customType === WAKE && (work?.checkpoint || work?.lateReview === "running")) {
			participating = true;
		}
	});
	pi.on("message_start", (event, ctx) => {
		if (ctx.mode !== "tui" || goalActive()) return;
		if (event.message.role === "custom" && event.message.customType === "background-task-notification" && work?.candidate && !work.checkpoint) {
			// Native follow-ups can run before agent_settled. Their receipt replies
			// must not replace the already completed answer to the user.
			participating = false;
			return;
		}
		if (event.message.role !== "user") return;
		// Queued user guidance takes over only when delivered, not when typed.
		if (!firstUserMessage) startUserWork();
		firstUserMessage = false;
	});
	pi.on("agent_start", () => { busy = true; summaryStart = undefined; refresh(); });
	pi.on("turn_end", event => {
		if (!work || !participating) return;
		const message = event.message;
		work.failed = event.outcome === "error";
		work.candidate = event.outcome === "completed" && message.role === "assistant" && message.stopReason === "stop"
			&& message.content.some(block => block.type === "text" && block.text.trim()) ? event.messageEntryId : undefined;
	});
	pi.on("agent_settled", (event, ctx) => {
		busy = false;
		if (!work) return;
		if (goalActive() || (event.aborted && participating)) return reset();
		if (participating && work.failed) {
			if (work.checkpoint) summaryStart = work.startedAt;
			return reset();
		}
		if (dispatch()) { summaryStart = false; return; }
		if (!participating && !work.candidate) return;
		if (work.checkpoint && !work.interimSent && (pending(selected(work)).length || work.interim)) {
			summaryStart = false;
			refresh();
			return;
		}
		const { candidate: entryId, delivered } = work;
		const kind = work.lateReview ? "update" : work.interimSent ? "interim" : "final";
		if (entryId && ctx.sessionManager.getEntry(entryId)) {
			latest = { entryId, kind, ...(kind !== "interim" && work.assessment ? { assessment: work.assessment } : {}) };
			pi.sendMessage({ customType: MARK, content: markLabel(kind), display: true, details: latest }, { triggerTurn: false });
		}
		if (work.checkpoint) summaryStart = work.startedAt;
		if (kind === "update") summaryStart = false;
		if (kind === "interim" && entryId && selected(work).some(job => !delivered.has(job.id))) {
			work.checkpoint = false;
			work.lateReview = "pending";
			participating = false;
			// The interim report and its timing line should appear before the late review.
			queueMicrotask(dispatch);
			refresh();
		} else {
			reset();
		}
		if (entryId) return onResult?.(entryId, ctx);
	});
	pi.on("ui_prompt_start", () => { prompting = true; refresh(); });
	pi.on("ui_prompt_end", () => { prompting = false; refresh(); });
	pi.on("session_tree", (_event, ctx) => { restoreMark(ctx); reset(); });
	pi.on("context_with_system", event => {
		const messages = event.messages.filter(message => message.role !== "custom" || message.customType !== MARK);
		if (messages.length !== event.messages.length) return { messages };
	});

	pi.registerMessageRenderer(MARK, (message, _options, theme) => ({
		render: width => [truncateToWidth(theme.bold(theme.fg("accent", markLabel((message.details as ResultMark | undefined)?.kind))) + theme.fg("muted", " · /result to jump to the start"), width, "…")],
		invalidate() {},
	}));
	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		unsubscribeKey?.();
		unsubscribeKey = undefined;
		if (ctx.mode !== "tui") return;
		// Don't reserve Alt+R in a dialog or when there is no wait to release.
		unsubscribeKey = ctx.ui.onEditorInput?.((data) => {
			if (!isKeyRelease(data) && !isKeyRepeat(data) && matchesKey(data, SHOW_RESULT_KEY) && showNow("requested")) return { consume: true };
		});
		restoreMark(ctx);
		ctx.ui.setWidget(WIDGET, (tui, theme) => {
			repaint = () => tui.requestRender();
			return workResultWidget(theme, () => {
				const current = work;
				if (!current || (!current.checkpoint && current.lateReview !== "running")) return undefined;
				const running = pending(selected(current));
				const reviewing = !running.length || (busy && current.delivered.size > 0);
				const [title, note] = prompting ? ["Waiting for you", "Pi needs your input before it can finish the report."]
					: current.lateReview === "running" ? ["Reviewing the interim result", "The remaining checks finished. Pi will post an update only if they change the findings or verification."]
					: current.interim ? ["Preparing interim result", "Pi will report what is verified so far and name what is still unverified. The remaining checks keep running."]
					: reviewing ? ["Reassessing the result", "Pi is checking what these outcomes mean for the report and whether more verification is needed."]
					: ["Waiting for checks", undefined];
				const allJobs = [...current.jobs.values()];
				const relevantOutcomes = outcomes(allJobs).filter(job => current.selected.has(job.id) || current.delivered.has(job.id));
				return {
					title, live: !prompting && (running.length > 0 || busy),
					jobs: [...running, ...relevantOutcomes, ...pending(allJobs).filter(job => !current.selected.has(job.id))],
					note,
					progress: current.interim ? undefined : current.progress,
					canPublish: Boolean(running.length && !current.interim && !prompting),
				};
			});
		}, { placement: "aboveEditor" });
	});
	pi.on("session_shutdown", () => {
		unsubscribeKey?.();
		unsubscribeKey = undefined;
		reset();
		owned.clear();
		latest = undefined;
		busy = false;
		prompting = false;
		summaryStart = undefined;
		if (ctxRef?.mode === "tui") ctxRef.ui.setWidget(WIDGET, undefined);
		ctxRef = undefined;
		repaint = undefined;
	});

	return {
		started(task) {
			if (participating) work?.jobs.set(task.id, task);
			refresh();
		},
		finished(task) {
			const managed = owned.delete(task.id);
			if (work?.jobs.has(task.id)) {
				work.jobs.set(task.id, task);
				if (!pending(selected(work)).length && !work.interim) clearDeadline(work);
				refresh();
				// Let bg.ts append the ordinary receipt before any review turn starts.
				if (managed) queueMicrotask(dispatch);
			}
			return managed;
		},
		summaryStart: () => summaryStart,
	};
}
