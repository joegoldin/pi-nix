// The ask before a classifier block stands: the call, the classifier's reason,
// Allow or Deny, and a countdown. Drawn as pi-custom draws its dialogs, in the
// editor's place and framed. No answer by the deadline keeps the block. Asked
// only in the interactive terminal UI.

import { beginPermissionStatus } from "./program-status.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, parseKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { callLabel } from "./call-label.ts";
import { type BlockAnswer, BlockPrompt } from "./block-prompt-state.ts";
import { Framed, type FrameTheme } from "./frame.ts";

/** Under this many seconds the countdown turns from dim to a warning. */
const URGENT_SECONDS = 10;
const TICK_MS = 250;

/** pi's theme has bold; the prompt marks its title and highlighted answer with it. */
interface BlockTheme extends FrameTheme {
	bold(text: string): string;
}

export interface BlockAsk {
	title?: string;
	/** A later retry must use a rechecked ledger scope, never a one-shot execution bypass. */
	scopeOnly?: boolean;
	toolName: string;
	input: unknown;
	reason: string;
	timeoutSeconds: number;
	/** Displayed reusable scope; absent when this call cannot safely be generalized. */
	scope?: string;
	/** Only the displayed directory grant persists, scoped to this canonical launch folder. */
	futureScope?: string;
}

type ClassifierAsk = Pick<BlockAsk, "toolName" | "input" | "reason"> & { classify: true };
type PromptAsk = BlockAsk | ClassifierAsk;

// Render untrusted control characters as text, never as terminal styling or cursor motion.
function displayText(value: string): string {
	return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export class BlockPromptView {
	private expanded = false;
	private top = 0;
	private maxTop = 0;

	constructor(
		private readonly prompt: BlockPrompt,
		private readonly ask: PromptAsk,
		private readonly theme: BlockTheme,
		private readonly height: () => number = () => 20,
	) {}

	render(width: number): string[] {
		const { theme, prompt, ask } = this;
		if (this.expanded) return this.explanation(width);
		const { title, target } = callLabel(ask.toolName, ask.input);
		const input = ask.input as { command?: unknown } | null;
		const command = typeof input?.command === "string" ? input.command : target;
		const lines = [theme.bold(`${title} · approval required`)];
		const wrap = (value: string) => wrapTextWithAnsi(displayText(value), Math.max(1, width - 2));
		const preview = (value: string, limit: number) => {
			const rows = wrap(value);
			lines.push(...rows.slice(0, limit).map(row => `  ${row}`));
			if (rows.length > limit) lines.push(theme.fg("muted", "  … e for full details"));
		};
		if (command) preview(command, 3);
		lines.push("", theme.bold("Why approval is needed"));
		preview(ask.reason, 3);
		if ("scope" in ask && ask.scope) lines.push("", theme.bold("Remembered scope"), ...wrap(ask.scope).map(row => `  ${row}`));
		lines.push("");
		prompt.choices.forEach((choice, i) => {
			const here = i === prompt.cursor;
			const label = `${"classify" in ask && choice.answer === "allow" ? "Continue to classifier" : choice.label} ${theme.fg("dim", `(${choice.key})`)}`;
			lines.push(here ? `${theme.fg("accent", "❯ ")}${theme.bold(label)}` : `  ${label}`);
			if (choice.answer === "allow-future" && "futureScope" in ask && ask.futureScope)
				lines.push(...wrapTextWithAnsi(`    ${displayText(ask.futureScope)}`, Math.max(1, width)).map(line => theme.fg("dim", line)));
		});
		lines.push("");
		if (!("classify" in ask) && !prompt.timerStopped) {
			const left = prompt.secondsLeft();
			lines.push(theme.fg(left < URGENT_SECONDS ? "warning" : "dim", `No answer in ${left}s keeps the block`));
		}
		lines.push(theme.fg("dim", "↑/↓ choose · Enter confirm · Esc deny · e details"));
		return lines;
	}

	private explanation(width: number): string[] {
		const { ask, theme } = this;
		const wrap = (text: string) => wrapTextWithAnsi(displayText(text), Math.max(1, width));
		const input = ask.input && typeof ask.input === "object" ? ask.input as Record<string, unknown> : {};
		const rows = [
			theme.bold("Why approval is needed"),
			...wrap(ask.reason),
			"",
			...(typeof input.command === "string" ? [theme.bold("Exact command (not executed)"), ...wrap(input.command), ""] : []),
			...("scope" in ask && ask.scope ? [theme.bold("Scope if remembered"), ...wrap(ask.scope), ""] : []),
			...("futureScope" in ask && ask.futureScope ? [theme.bold("Scope for future sessions"), ...wrap(ask.futureScope), ""] : []),
			theme.bold("Full tool input"),
			...wrap(JSON.stringify(ask.input ?? null, null, 2)),
		];
		const available = Math.max(1, this.height() - 6);
		this.maxTop = Math.max(0, rows.length - available);
		this.top = Math.min(this.top, this.maxTop);
		return [
			theme.bold(`Explain: ${ask.toolName}`),
			theme.fg("dim", "classify" in ask ? "Continuing requests classification; it does not allow execution" : "No command runs until you approve"),
			...rows.slice(this.top, this.top + available),
			theme.fg("dim", `↑/↓ scroll · e or Esc back · ${this.top + 1}–${Math.min(rows.length, this.top + available)}/${rows.length}`),
		];
	}

	handleInput(data: string): void {
		const { prompt } = this;
		// Focus reports and protocol responses are not a person using the prompt.
		if ((data.length > 0 && !data.startsWith("\x1b")) || parseKey(data) !== undefined || data.startsWith("\x1b[200~")) prompt.stopTimer();
		if (this.expanded) {
			if (matchesKey(data, "escape") || data === "e") this.expanded = false;
			else if (matchesKey(data, "up") || data === "k") this.top = Math.max(0, this.top - 1);
			else if (matchesKey(data, "down") || data === "j") this.top = Math.min(this.maxTop, this.top + 1);
			else if (data === "n") prompt.cancel();
			return;
		}
		if (data === "e" && !prompt.result) {
			prompt.press("e");
			this.expanded = true;
			this.top = 0;
		} else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) prompt.cancel();
		else if (matchesKey(data, "up")) prompt.move(-1);
		else if (matchesKey(data, "down")) prompt.move(1);
		else if (matchesKey(data, "enter")) prompt.confirm();
		else if (data.length === 1) prompt.press(data);
	}

	invalidate(): void {}
}

/**
 * Ask in the terminal UI, the only place it is asked (see auto/extension.ts).
 * Resolves with the answer, "timeout" when none came in time.
 */
export async function askBeforeBlock(ctx: ExtensionContext, ask: BlockAsk): Promise<BlockAnswer> {
	return showPrompt(ctx, ask);
}

export async function askToClassify(ctx: ExtensionContext, toolName: string, input: unknown, rule: string, summary: string): Promise<boolean> {
	const reason = `Rule: ${rule}\nContinue to auto-mode classification? This does not approve execution.`;
	// RPC clients support confirm, not custom terminal components.
	if (ctx.mode !== "tui" || !ctx.ui.custom) return ctx.ui.confirm("Auto mode permission ask", `Rule: ${rule}\n\nAction:\n${summary}\n\nAllow this action to continue to auto-mode classification?`, { signal: ctx.signal });
	return (await showPrompt(ctx, { classify: true, toolName, input, reason })) === "allow";
}

async function showPrompt(ctx: ExtensionContext, ask: PromptAsk): Promise<BlockAnswer> {
	if (ctx.signal?.aborted) return "deny";
	const timed = !("classify" in ask);
	// The terminal bell, as pi-custom's questions ring it: the call is waiting.
	if (process.stdout.isTTY) process.stdout.write("\x07");
	const finishStatus = beginPermissionStatus(ctx.ui);
	try {
		return await ctx.ui.custom<BlockAnswer>((tui, theme, _keybindings, done) => {
			const prompt = new BlockPrompt(timed ? ask.timeoutSeconds * 1000 : Infinity, Date.now, timed && !!ask.scope, timed && ask.scopeOnly, timed && !!ask.futureScope);
			const view = new Framed(new BlockPromptView(prompt, ask, theme as never, () => process.stdout.rows || 24), timed ? ask.title ?? "Auto mode would block this" : "Auto mode permission ask", theme as never);
			let finished = false;
			const onAbort = () => {
				prompt.cancel();
				settle();
			};
			const settle = () => {
				if (finished || !prompt.result) return;
				finished = true;
				clearInterval(timer);
				ctx.signal?.removeEventListener("abort", onAbort);
				done(prompt.result);
			};
			// Repaints the countdown, and settles when it runs out.
			const timer = timed ? setInterval(() => {
				prompt.tick();
				tui.requestRender();
				settle();
			}, TICK_MS) : undefined;
			// The turn interrupted (Esc to steer, or a plain cancel) ends the ask.
			ctx.signal?.addEventListener("abort", onAbort, { once: true });
			if (ctx.signal?.aborted) onAbort();
			return {
				render: (width: number) => view.render(width),
				invalidate: () => view.invalidate(),
				handleInput: (data: string) => {
					view.handleInput(data);
					if (prompt.timerStopped) clearInterval(timer);
					tui.requestRender();
					settle();
				},
				dispose: () => clearInterval(timer),
			};
		});
	} finally { finishStatus(); }
}
