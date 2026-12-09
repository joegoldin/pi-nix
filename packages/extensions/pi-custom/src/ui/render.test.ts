import { describe, expect, it } from "bun:test";
import { rgbColor, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { UiTheme } from "./card.ts";
import { DEFAULTS, type UiConfig } from "./config.ts";
import { GroupState, type MessageLike, RunModel } from "./group.ts";
import { HoverTracker } from "./hover.ts";
import { cardRenderers, type RendererDeps, type RenderContextLike } from "./render.ts";

const PANEL = "\x1b[48;5;236m";
// Enough of pi's Theme for the backgrounds: a panel slot and the colours the
// fallback panel is mixed from. The text colour is marked so hover can be seen.
const TEXT = "\x1b[97m";
const theme = {
	fg: (s: string, t: string) => (s === "text" ? `${TEXT}${t}\x1b[39m` : t),
	bold: (t: string) => t,
	italic: (t: string) => t,
	getBgAnsi: () => PANEL,
	colors: { toolPendingBg: rgbColor(60, 60, 60), text: rgbColor(220, 220, 220) },
	getColorMode: () => "truecolor" as const,
} satisfies UiTheme;

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
/** Output long enough to fold behind a card's `… +N lines`. */
const LONG = Array.from({ length: 20 }, (_, i) => String(i + 1)).join("\n");

function setup(config: Partial<UiConfig> = {}) {
	const model = new RunModel();
	const groups = new GroupState();
	const hover = new HoverTracker();
	let repaints = 0;
	const deps: RendererDeps = {
		config: () => ({ ...DEFAULTS, ...config }),
		highlight: (code) => code.split("\n"),
		languageOf: () => undefined,
		expandKey: () => "ctrl+o",
		runs: { model, groups, toolsExpanded: () => false },
		hover,
	};
	const contexts = new Map<string, RenderContextLike>();
	/** A tool row as pi drives it: renderResult records, renderCall draws. */
	function row(id: string, command: string, output: string, opts: { isError?: boolean; expanded?: boolean; isPartial?: boolean; details?: unknown } = {}) {
		const r = cardRenderers("bash", deps);
		const context: RenderContextLike = {
			args: { command },
			toolCallId: id,
			state: {},
			cwd: "/repo",
			expanded: opts.expanded ?? false,
			isPartial: opts.isPartial ?? false,
			isError: opts.isError ?? false,
			invalidate: () => repaints++,
		};
		contexts.set(id, context);
		r.renderResult?.({ content: [{ type: "text", text: output }], details: opts.details }, { expanded: context.expanded, isPartial: context.isPartial }, theme, context);
		return r.renderCall?.(context.args, theme, context) as {
			render(width: number): string[];
			handleMouse(event: TuiMouseEvent): { handled?: boolean; render?: boolean } | undefined;
		};
	}
	return { model, groups, hover, row, contexts, repaints: () => repaints };
}

const assistant = (...ids: string[]): MessageLike => ({
	role: "assistant",
	content: ids.map((id) => ({ type: "toolCall", id, name: "bash", arguments: { command: `ls ${id}` } })),
	stopReason: "toolUse",
});

const mouse = (type: TuiMouseEvent["type"], y: number): TuiMouseEvent => ({
	type,
	button: type === "move" ? "none" : "left",
	x: 2,
	y,
	screenX: 2,
	screenY: y,
	width: 60,
	height: 5,
	shift: false,
	alt: false,
	ctrl: false,
});

describe("a minimized run", () => {
	it("is one line on its first row and nothing on the others", () => {
		const { model, row } = setup();
		model.load([{ type: "message", message: assistant("a", "b") }]);
		expect(row("a", "ls", "x").render(60).map(strip)).toEqual(["Ran 2 shell commands"]);
		expect(row("b", "pwd", "y").render(60)).toEqual([]);
	});

	it("still shows a failed call on its own", () => {
		const { model, row } = setup();
		model.load([
			{ type: "message", message: assistant("a", "b") },
			{ type: "message", message: { role: "toolResult", toolCallId: "b", isError: true } },
		]);
		expect(row("a", "ls", "x").render(60).map(strip)).toEqual(["Ran 2 shell commands (1 failed)"]);
		expect(strip(row("b", "false", "boom", { isError: true }).render(60)[0])).toBe("● Bash(false)");
	});

	it("opens on a click on its line, cards on the panel under it, and folds on the next", () => {
		const { model, row } = setup();
		model.load([{ type: "message", message: assistant("a", "b") }]);
		const head = row("a", "ls", "x");
		head.render(60);
		expect(head.handleMouse(mouse("click", 0))).toEqual({ handled: true });

		const open = head.render(60);
		expect(strip(open[0])).toBe("Ran 2 shell commands");
		expect(open[0].startsWith(PANEL)).toBe(false);
		expect(strip(open[1]).trim()).toBe("● Bash(ls)");
		expect(open.slice(1).every((line) => line.startsWith(PANEL) && Bun.stringWidth(line) === 60)).toBe(true);
		expect(row("b", "pwd", "y").render(60)[0].startsWith(PANEL)).toBe(true);

		head.handleMouse(mouse("click", 0));
		expect(head.render(60).map(strip)).toEqual(["Ran 2 shell commands"]);
	});

	it("leaves a click on a card to pi, which expands that row", () => {
		const { model, groups, row } = setup();
		model.load([{ type: "message", message: assistant("a") }]);
		groups.toggle(model.runOf("a")!, false);
		const head = row("a", "ls", LONG);
		head.render(60);
		expect(head.handleMouse(mouse("click", 1))).toBeUndefined();
	});
});

describe("an open run", () => {
	it("keeps a live run to one summary line without repeating the latest command", () => {
		const { model, row } = setup();
		model.agentStart();
		model.addMessage(assistant("a", "b"));
		expect(row("a", "ls a", "x").render(60).map(strip)).toEqual(["Running 2 shell commands…"]);
		expect(row("b", "ls b", "y").render(60)).toEqual([]);
	});

	it("drops the activity row once opened, its cards saying it", () => {
		const { model, groups, row } = setup();
		model.agentStart();
		model.addMessage(assistant("a"));
		groups.toggle(model.runOf("a")!, false);
		const lines = row("a", "ls a", "x").render(60).map(strip);
		expect(lines[0]).toBe("Running 1 shell command…");
		expect(lines[1].trim()).toBe("● Bash(ls a)");
	});

	it("opens from the remaining live summary line", () => {
		const { model, groups, row } = setup();
		model.agentStart();
		model.addMessage(assistant("a"));
		const head = row("a", "ls a", "x");
		head.render(60);
		expect(head.handleMouse(mouse("click", 0))).toEqual({ handled: true });
		expect(groups.isShown(model.runOf("a")!, false)).toBe(true);
	});

	it("draws nothing for a call whose command is still streaming in", () => {
		const { model, row } = setup();
		model.agentStart();
		expect(row("p", "rm", "").render(60)).toEqual([]);
	});
});

describe("an opened run's thinking", () => {
	it("sits on the panel above the call it led to, titles without their bold", () => {
		const { model, groups, row } = setup();
		model.load([
			{
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "thinking", thinking: "**Checking close cleanup**\n\n**Listing**" }, { type: "toolCall", id: "a", name: "bash", arguments: { command: "ls" } }],
					stopReason: "toolUse",
				},
			},
		]);
		groups.toggle(model.runOf("a")!, false);
		const lines = row("a", "ls", "x").render(60);
		expect(lines.map(strip).map((l) => l.trimEnd()).slice(0, 5)).toEqual(["Ran 1 shell command", "∴ Checking close cleanup", "∴ Listing", "", "● Bash(ls)"]);
		expect(lines[1].startsWith(PANEL)).toBe(true);
		expect(lines[3].startsWith(PANEL)).toBe(true);
	});

	it("stays off the screen while the run is folded", () => {
		const { model, row } = setup();
		model.load([
			{
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "thinking", thinking: "**Looking**" }, { type: "toolCall", id: "a", name: "bash", arguments: { command: "ls" } }],
					stopReason: "toolUse",
				},
			},
		]);
		expect(row("a", "ls", "x").render(60).map(strip)).toEqual(["Ran 1 shell command"]);
	});
});

describe("standalone cards", () => {
	it("draw for a shell command that does something, and break the run", () => {
		const { model, row } = setup();
		model.load([
			{
				type: "message",
				message: {
					role: "assistant",
					content: [
						{ type: "toolCall", id: "a", name: "bash", arguments: { command: "ls" } },
						{ type: "toolCall", id: "m", name: "bash", arguments: { command: "mkdir -p x && echo hi > x/f" } },
					],
					stopReason: "toolUse",
				},
			},
		]);
		expect(model.runOf("m")).toBeUndefined();
		expect(strip(row("m", "mkdir -p x && echo hi > x/f", "").render(60)[0])).toBe("● Bash(mkdir -p x && echo hi > x/f)");
	});

	it("draw normally with grouping off", () => {
		const { model, row } = setup({ groupRuns: false });
		model.load([{ type: "message", message: assistant("a", "b") }]);
		expect(strip(row("b", "pwd", "y").render(60)[0])).toBe("● Bash(pwd)");
	});

	it("say a click works too when folded", () => {
		const { row } = setup({ groupRuns: false, collapsedLines: 1 });
		const lines = row("a", "seq 3", "1\n2\n3").render(60).map(strip);
		expect(lines.some((l) => l.includes("… +2 lines (click or ctrl+o)"))).toBe(true);
	});

	it("sit on the panel when expanded, and on nothing when collapsed", () => {
		const { row } = setup({ groupRuns: false });
		expect(row("a", "ls", LONG, { expanded: true }).render(60).every((l) => l.startsWith(PANEL))).toBe(true);
		expect(row("b", "ls", LONG).render(60).some((l) => l.startsWith("\x1b[48"))).toBe(false);
	});

	it("stay folded when open would show nothing more, and keep the click from pi", () => {
		const { row } = setup({ groupRuns: false });
		const card = row("a", "ls", "x", { expanded: true });
		expect(card.render(60).some((l) => l.startsWith("\x1b[48"))).toBe(false);
		expect(card.handleMouse(mouse("click", 1))).toEqual({ handled: true });
	});

	it("open when only the header would say more", () => {
		const { row } = setup({ groupRuns: false });
		const card = row("a", "echo a\necho b", "a\nb");
		card.render(60);
		expect(card.handleMouse(mouse("click", 1))).toBeUndefined();
	});

	it("keep compact mode to one line", () => {
		const { row } = setup({ groupRuns: false, toolMode: "compact" });
		expect(row("a", "ls", "x").render(60).map(strip)).toEqual(["● Bash(ls) · x"]);
	});
});

describe("backgrounds", () => {
	it("derive a panel from the theme's colours when its panel slot is the terminal default", () => {
		const { row } = setup({ groupRuns: false });
		const systemTheme = { ...theme, getBgAnsi: () => "\x1b[49m" };
		const r = cardRenderers("bash", {
			config: () => ({ ...DEFAULTS, groupRuns: false }),
			highlight: (code) => code.split("\n"),
			languageOf: () => undefined,
			expandKey: () => "ctrl+o",
		});
		const context: RenderContextLike = { args: { command: "ls" }, toolCallId: "z", state: {}, cwd: "/", expanded: true, isPartial: false, isError: false };
		r.renderResult?.({ content: [{ type: "text", text: LONG }] }, { expanded: true, isPartial: false }, systemTheme, context);
		const lines = (r.renderCall?.(context.args, systemTheme, context) as { render(w: number): string[] }).render(40);
		expect(lines.every((l) => l.startsWith("\x1b[48;2;"))).toBe(true);
		expect(row("a", "ls", LONG, { expanded: true }).render(40)[0].startsWith(PANEL)).toBe(true);
	});
});

describe("hover", () => {
	it("fills a compact hovered row including the output margins, then restores it on leave", () => {
		const { hover, row, contexts } = setup({ groupRuns: false, toolMode: "compact" });
		const card = row("compact", "seq", LONG);
		contexts.get("compact")!.outputPad = 2;
		const idle = card.render(60);
		expect(idle).toHaveLength(1);
		card.handleMouse(mouse("move", 0));
		const lit = card.render(60);
		expect(lit).toHaveLength(1);
		expect(lit[0].startsWith("\x1b[48")).toBe(true);
		expect(Bun.stringWidth(lit[0])).toBe(60);
		expect(strip(lit[0]).trim()).toBe(strip(idle[0]).trim());
		hover.settle();
		hover.settle();
		expect(card.render(60)).toEqual(idle);
	});

	it("distinguishes hovered expanded cards from their resting panel", () => {
		const { row } = setup({ groupRuns: false });
		const card = row("expanded", "seq", LONG, { expanded: true });
		const idle = card.render(60);
		expect(idle[0].startsWith(PANEL)).toBe(true);
		card.handleMouse(mouse("move", 1));
		const lit = card.render(60);
		expect(lit.every((l) => l.startsWith("\x1b[48") && Bun.stringWidth(l) === 60)).toBe(true);
		expect(lit[0].startsWith(PANEL)).toBe(false);
	});

	it("brightens the card's fold line under the pointer, until the pointer leaves", () => {
		const { hover, row, repaints } = setup({ groupRuns: false });
		const card = row("a", "seq", LONG);
		const fold = (lines: string[]) => lines.find((l) => strip(l).includes("… +")) ?? "";
		expect(fold(card.render(60))).not.toContain(TEXT);
		expect(card.handleMouse(mouse("move", 0))).toEqual({ handled: true, render: true });
		expect(card.handleMouse(mouse("move", 1))).toEqual({ handled: true, render: false });
		const lit = card.render(60);
		expect(fold(lit)).toContain(TEXT);
		// The hover covers the full card, including empty cells after the text.
		expect(lit.every((l) => l.startsWith("\x1b[48") && Bun.stringWidth(l) === 60)).toBe(true);

		hover.settle();
		hover.settle();
		expect(repaints()).toBe(1);
		expect(fold(card.render(60))).not.toContain(TEXT);
	});

	it("brightens a run's line apart from its cards", () => {
		const { model, groups, hover, row } = setup();
		model.load([{ type: "message", message: assistant("a") }]);
		groups.toggle(model.runOf("a")!, false);
		const head = row("a", "ls", LONG);
		head.render(60);
		head.handleMouse(mouse("move", 0));
		expect(hover.isHovered("run:a")).toBe(true);
		const lines = head.render(60);
		expect(lines[0]).toContain(TEXT);
		expect(lines[0].startsWith("\x1b[48")).toBe(true);
		expect(Bun.stringWidth(lines[0])).toBe(60);
		expect(lines[1].startsWith(PANEL)).toBe(true);
		head.handleMouse(mouse("move", 1));
		expect(hover.isHovered("card:a")).toBe(true);
	});
});


describe("Pi render context metadata", () => {
	it("uses outputPad without changing the card content or overflowing", () => {
		const s = setup({ groupRuns: false });
		const card = s.row("pad", "echo hi", "hi");
		const original = card.render(36).map(strip);
		s.contexts.get("pad")!.outputPad = 2;
		const padded = card.render(40).map(strip);
		expect(padded).toEqual(original.map((line) => `  ${line}  `));
		expect(padded.every((line) => line.length <= 40)).toBe(true);
		s.contexts.get("pad")!.outputPad = 0;
		expect(card.render(36).map(strip)).toEqual(original);
	});

	it("shows recorded final duration, including zero, but not a partial duration", () => {
		const s = setup({ groupRuns: false });
		const card = s.row("duration", "echo hi", "hi");
		const context = s.contexts.get("duration")!;
		const r = cardRenderers("bash", {
			config: () => ({ ...DEFAULTS, groupRuns: false }),
			highlight: (code) => code.split("\n"), languageOf: () => undefined, expandKey: () => "ctrl+o",
		});
		context.durationMs = 1250;
		r.renderResult!({ content: [{ type: "text", text: "hi" }] }, { expanded: false, isPartial: false }, theme, context);
		expect(card.render(80).map(strip).join("\n")).toContain("Took 1s");
		context.durationMs = 0;
		r.renderResult!({ content: [{ type: "text", text: "hi" }] }, { expanded: false, isPartial: false }, theme, context);
		expect(card.render(80).map(strip).join("\n")).toContain("Took 0ms");
		r.renderResult!({ content: [{ type: "text", text: "hi" }] }, { expanded: false, isPartial: true }, theme, context);
		expect(card.render(80).map(strip).join("\n")).not.toContain("Took");
	});

	it("keeps timing and output in expanded compact cards only", () => {
		const s = setup({ groupRuns: false, toolMode: "compact" });
		const card = s.row("duration", "echo hi", "hi");
		const context = s.contexts.get("duration")!;
		const r = cardRenderers("bash", {
			config: () => ({ ...DEFAULTS, groupRuns: false, toolMode: "compact" }),
			highlight: (code) => code.split("\n"), languageOf: () => undefined, expandKey: () => "ctrl+o",
		});
		context.durationMs = 7;
		const result = { content: [{ type: "text" as const, text: "hi" }] };
		r.renderResult!(result, { expanded: false, isPartial: false }, theme, context);
		expect(card.render(80).map(strip).join("\n")).not.toContain("Took");
		r.renderResult!(result, { expanded: true, isPartial: false }, theme, context);
		const expanded = card.render(80).map(strip).join("\n");
		expect(expanded).toContain("Took 7ms");
		expect(expanded).toMatch(/\n +hi/);
	});
});


describe("recorded provenance", () => {
	it("frames a pre-execution denial but not the same text written to stderr", () => {
		const { row } = setup();
		const reason = "The user declined this action. Nothing ran.";
		const declined = row("blocked", "publish", reason, {isError:true, details:{piBlockedBeforeExecution:true}});
		expect(declined.render(72).map(strip).join("\n")).toContain("╭─ Declined ");
		expect(row("executed", "publish", reason, {isError:true}).render(72).map(strip).join("\n")).not.toContain("╭─ Declined");
		expect(row("policy", "publish", "Policy blocked this call", {isError:true, details:{piBlockedBeforeExecution:true}}).render(72).map(strip).join("\n")).toContain("╭─ Blocked ");
	});

	it("connects the two members of a recorded parallel Bash batch", () => {
		const { row } = setup();
		const first = row("build", "make", "Built", {details:{piBashBatch:{index:0,count:2}}});
		const last = row("test", "make test", "2 passed", {details:{piBashBatch:{index:1,count:2}}});
		expect(first.render(70).map(strip).join("\n")).toMatch(/Ran in parallel · 2 Bash calls[\s\S]*├─/);
		expect(last.render(70).map(strip).join("\n")).toContain("╰─");
		expect(row("solo", "make", "Built").render(70).map(strip).join("\n")).not.toContain("parallel");
	});

	it("closes the batch guide on the running last command before it has output", () => {
		const { row } = setup();
		const first = row("build", "make", "", { isPartial: true, details: { piBashBatch: { index: 0, count: 2 } } });
		const last = row("test", "make test", "", { isPartial: true, details: { piBashBatch: { index: 1, count: 2 } } });
		expect(first.render(70).map(strip)).toEqual(["Running in parallel · 2 Bash calls", "  ├─ ● Bash(make)"]);
		expect(last.render(70).map(strip)).toEqual(["  ╰─ ● Bash(make test)"]);
		expect(row("solo", "pwd", "", { isPartial: true }).render(70).map(strip)).toEqual(["● Bash(pwd)"]);
	});
});
