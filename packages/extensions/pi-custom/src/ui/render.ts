// The tool-renderer resolver: which calls get a card, and how pi's two render
// slots are turned into one.
//
// pi draws a call through renderCall and its result through renderResult, as
// two components stacked in the same row. A Claude Code card is one unit, and
// compact mode needs the header and the result on the SAME line, which two
// stacked components cannot express. So the call slot draws the whole card and
// the result slot only records what it was given. Both renderers run on every
// update before anything is painted, and the card reads that record at paint
// time, so it always sees the result of the update it is painting.
//
// The call slot is also where a row folds into its run (group.ts): the run's
// first row draws the run's line, the rest draw nothing, and pi drops a row
// that draws nothing entirely. An opened run's rows draw the thinking that led
// to each call above its card. pi hands mouse events to the call slot before
// its own click-to-expand, so the run's line takes clicks for the run and
// every row reports the pointer for the hover highlight.

import {
	Text,
	backgroundAnsi,
	type Color,
	mixColors,
	type TerminalColorMode,
	truncateToWidth,
	visibleWidth,
	stripTerminalSequences,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { brightened, CardComponent, type CardLayout, opens, paint, type UiTheme } from "./card.ts";
import type { UiConfig } from "./config.ts";
import { panelPaint } from "./panel-paint.ts";
import { mapRows, type CopyRow } from "./selection-content.ts";
import {
	formatDuration,
	type GroupState,
	planRow,
	type RowPlan,
	type RunModel,
	runSummary,
	thoughtLines,
	type ToolRun,
} from "./group.ts";
import type { HoverTracker } from "./hover.ts";
import { BUILT_IN_TOOLS, buildCard, displayPath, textOf, type CardDeps, type ToolResultLike } from "./tools.ts";

/** What renderResult leaves for the card. Lives in pi's per-row renderer state. */
interface RowRecord {
	durationMs?: number;
	result?: ToolResultLike;
	isPartial: boolean;
	isError: boolean;
	expanded: boolean;
}

/** The fields of pi's ToolRenderContext this module reads. */
export interface RenderContextLike {
	durationMs?: number;
	outputPad?: number;
	lastComponent?: unknown;
	args: unknown;
	toolCallId: string;
	state: { piUi?: RowRecord };
	cwd: string;
	expanded: boolean;
	isPartial: boolean;
	isError: boolean;
	/** Repaints this row; pi's context always has it, test contexts may not. */
	invalidate?(): void;
}

/** The run model and the state of its view, shared by every row. */
export interface RunsDeps {
	model: RunModel;
	groups: GroupState;
	/** pi's global ctrl+o state, which every run follows until clicked. */
	toolsExpanded(): boolean;
}

export interface RendererDeps {
	config(): UiConfig;
	highlight: CardDeps["highlight"];
	languageOf: CardDeps["languageOf"];
	/** The key that expands tool output, as pi shows it: "ctrl+o". */
	expandKey(): string;
	diff?: CardDeps["diff"];
	/** What a write call's target held before it ran; see index.ts. */
	priorContent?(toolCallId: string): string | null | undefined;
	runs?: RunsDeps;
	hover?: HoverTracker;
	/** Told how to make pi repaint, for changes made outside a render, such as a run closing. */
	noteRepaint?(repaint: () => void): void;
}

/** The slice of pi's Theme the backgrounds come from; test themes have none of it. */
interface ThemeColoursLike {
	getBgAnsi?(slot: "toolPendingBg"): string;
	colors?: Readonly<Record<string, Color>>;
	getColorMode?(): TerminalColorMode;
}

interface Backgrounds {
	key: string;
	panel?: string;
	hover?: string;
}

// The panel is toolPendingBg, the one background slot themes keep a neutral
// grey (dark okhsl(229 5% 24%), light okhsl(248 3% 91%)); the other slots carry
// a meaning in their tint: blue selection, green success, red error, violet
// custom messages. Hover lifts that panel toward the text colour so even
// short summaries and already-open cards have a visible full-row highlight.
//
// pi's system theme leaves every panel on the terminal's default background
// when the terminal reports no colours. The theme still has a concrete guess
// for that background, so the panel is then mixed from it the same way, by
// enough to show: mixing is perceptual, and a step of a tenth from black is
// still black to the eye.
const PANEL_MIX = 0.22;
const HOVER_MIX = 0.12;
const DEFAULT_BG = "\x1b[49m";
let backgroundCache: Backgrounds | undefined;

function backgroundsFor(theme: UiTheme): Omit<Backgrounds, "key"> {
	const t = theme as UiTheme & ThemeColoursLike;
	if (typeof t.getBgAnsi !== "function") return {};
	const slot = t.getBgAnsi("toolPendingBg");
	const mode = t.getColorMode?.();
	const base = t.colors?.toolPendingBg;
	const text = t.colors?.text;
	const key = `${slot}|${mode}|${base ? JSON.stringify(base) : ""}|${text ? JSON.stringify(text) : ""}`;
	if (backgroundCache?.key === key) return backgroundCache;
	if (!base || !text || !mode) {
		backgroundCache = { key, panel: slot === DEFAULT_BG ? undefined : slot, hover: slot === DEFAULT_BG ? undefined : slot };
		return backgroundCache;
	}
	const panel = slot !== DEFAULT_BG ? base : mixColors(base, text, PANEL_MIX);
	backgroundCache = {
		key,
		panel: slot !== DEFAULT_BG ? slot : backgroundAnsi(panel, mode),
		hover: backgroundAnsi(mixColors(panel, text, HOVER_MIX), mode),
	};
	return backgroundCache;
}

const STANDALONE: RowPlan = { card: true, inPanel: false };
const THOUGHT = "∴ ";

/** Nothing to paint; the result's content is drawn by the call slot. */
const EMPTY = { render: () => [] as string[], invalidate() {} };

class LiveCard {
	/** Rows the run's line takes at the top, which take clicks for the run rather than the card. */
	spacerGuide?: string;
	private headerRows = 0;
	private run: ToolRun | undefined;
	/** Whether the card, as last drawn, has anything more to show open. */
	private opens = true;
	private cached: { key: unknown[]; lines: string[] } | undefined;
	private selectionRows: (CopyRow | undefined)[] = [];
	private selectionWidth = 0;
	getSelectionRows(width: number) { return this.selectionWidth === width ? this.selectionRows : undefined; }

	constructor(
		private toolName: string,
		private context: RenderContextLike,
		private theme: UiTheme,
		private deps: RendererDeps,
	) {}

	private repaint = (): void => {
		this.context.invalidate?.();
	};

	update(context: RenderContextLike, theme: UiTheme): void {
		this.context = context;
		this.theme = theme;
		// Pi calls the renderer on argument/result updates, including in-place streaming mutations.
		this.invalidate();
	}

	private runs(config: UiConfig): RunsDeps | undefined {
		return config.groupRuns ? this.deps.runs : undefined;
	}

	render(width: number): string[] {
		// Self-rendered cards own their padding; Pi pads only its default shell.
		const pad = Math.min(this.context.outputPad ?? 0, Math.floor(Math.max(0, width - 1) / 2));
		const config = this.deps.config();
		const runs = this.runs(config);
		if (this.context.invalidate) this.deps.noteRepaint?.(this.repaint);
		const plan = runs
			? planRow(runs.model, this.context.toolCallId, this.toolName, (run) => runs.groups.isShown(run, runs.toolsExpanded()))
			: STANDALONE;
		const key = [
			width, pad, this.context.args, this.context.cwd, this.context.expanded, this.context.state.piUi,
			...Object.values(config), this.deps.expandKey(), this.deps.priorContent?.(this.context.toolCallId),
			plan.header, plan.header && runs?.model.revisionOf(plan.header), plan.live, plan.card, plan.inPanel, plan.thinking,
			this.deps.hover?.isHovered(`card:${this.context.toolCallId}`),
			plan.header && this.deps.hover?.isHovered(`run:${plan.header.id}`),
		];
		const cached = this.cached;
		if (cached && key.length === cached.key.length && key.every((value, i) => value === cached.key[i])) return cached.lines;
		const margin = " ".repeat(pad);
		const hover = backgroundsFor(this.theme).hover;
		const lines = this.renderRows(Math.max(1, width - pad * 2), config, plan).map((line) => {
			const padded = `${margin}${line}${margin}`;
			// The pointer target includes pi's output margins, not just our inner row.
			return hover && line.startsWith(hover) ? paint(padded, width, hover) : padded;
		});
		this.selectionWidth = width;
		this.selectionRows = this.selectionRows.map((row, i) => row && { ...row, start: row.start + pad, line: lines[i]! });
		this.cached = { key, lines };
		return lines;
	}

	private renderRows(w: number, config: UiConfig, plan: RowPlan): string[] {
		this.spacerGuide = undefined;
		const backgrounds = backgroundsFor(this.theme);
		const rows: string[] = [];
		this.run = plan.header;
		const singleton = !!plan.header && plan.inPanel && plan.header.calls.length === 1 && this.toolName === "read";
		if (plan.header && !singleton) {
			const hovered = this.deps.hover?.isHovered(`run:${plan.header.id}`) ?? false;
			const reads = !plan.live && plan.header.calls.every(call => call.toolName === "read" && !call.failed && typeof call.args.path === "string");
			const paths = reads ? plan.header.calls.map(call => displayPath(String(call.args.path), this.context.cwd)) : [];
			const title = paths.length === 1 ? `Read ${paths[0]}` : paths.length ? `Read ${paths.length} files · ${paths.join(", ")}` : undefined;
			rows.push(truncateToWidth(title ? this.theme.fg(hovered ? "text" : "dim", title) : runSummary(plan.header, this.theme, hovered, plan.live), w, "…"));

			if (hovered && backgrounds.hover) {
				for (let i = 0; i < rows.length; i++) rows[i] = paint(rows[i], w, backgrounds.hover);
			}
		}
		this.headerRows = rows.length;
		this.selectionRows = rows.map(() => undefined);
		if (plan.thinking?.length) rows.push(...this.thoughts(plan.thinking, backgrounds, w));
		if (plan.card) {
			const run = plan.inPanel ? this.runs(config)?.model.runOf(this.context.toolCallId) : undefined;
			const record = this.context.state.piUi;
			const info = record?.result?.details as { piBashBatch?: {index:number; count:number} } | undefined;
			const batch = !run && this.toolName === "bash" ? info?.piBashBatch : undefined;
			const groupedReads = !!run && run.calls.length > 1 && run.calls.every(call => call.toolName === "read");
			const guided = (groupedReads || !!batch) && w > 6;
			if (batch?.index === 0) {
				const status = record?.isPartial ? "Running" : "Ran";
				rows.push(truncateToWidth(this.theme.fg("dim", `${status} in parallel · ${batch.count} Bash calls`), w, "…"));
				this.selectionRows.push(undefined);
			}
			if (guided && (batch ? batch.index > 0 : run?.id !== this.context.toolCallId)) this.spacerGuide = this.theme.fg("dim", "  │");
			const start = rows.length;
			const card = this.card(config, plan.inPanel, backgrounds, guided ? w - 5 : w, singleton);
			const last = batch ? batch.index === batch.count - 1 : run?.calls.at(-1)?.id === this.context.toolCallId;
			const end = batch ? "  ╰─ " : "  └─ ";
			for (const [i,line] of card.entries()) {
				const prefix = guided ? (i ? (last ? "     " : "  │  ") : (last ? end : "  ├─ ")) : "";
				rows.push(prefix ? this.theme.fg("dim", prefix) + line : line);
				const mapped = this.selectionRows[start+i];
				if (mapped && prefix) this.selectionRows[start+i] = {...mapped, start:mapped.start+prefix.length,line:rows[start+i]!};
			}
			if (singleton) this.headerRows = rows.length;
		}
		return rows;
	}

	/** The thinking that led to the call, dim and italic on the panel, as pi would have drawn it above. */
	private thoughts(thinking: string[], backgrounds: Omit<Backgrounds, "key">, width: number): string[] {
		const rows: string[] = [];
		// Each title, or each paragraph of fuller thinking, is a line of its own;
		// what wraps hangs under the text, not the mark.
		for (const line of thoughtLines(thinking)) {
			if (!line) {
				rows.push("");
				this.selectionRows.push(undefined);
				continue;
			}
			const parts = wrapTextWithAnsi(line, Math.max(1, width - THOUGHT.length));
			const mapped = mapRows(this, parts, stripTerminalSequences(line).split("\n"), 0, 0);
			const base = this.selectionRows.length;
			for (const [i, part] of parts.entries()) {
				const rendered = this.theme.italic(this.theme.fg("dim", `${i === 0 ? THOUGHT : " ".repeat(THOUGHT.length)}${part}`));
				rows.push(rendered);
				const source = mapped?.[i];
				this.selectionRows.push(source && { ...source, line: rendered, start: THOUGHT.length, id: base + source.id });
			}
		}
		// A blank row keeps the thinking from reading as part of the card's header.
		rows.push("");
		this.selectionRows.push(undefined);
		const panel = backgrounds.panel;
		return panel ? rows.map((row) => paint(row, width, panel)) : rows;
	}

	private card(config: UiConfig, inPanel: boolean, backgrounds: Omit<Backgrounds, "key">, width: number, singleton: boolean): string[] {
		const record = this.context.state.piUi;
		const blocked = record?.isError && (record.result?.details as {piBlockedBeforeExecution?: boolean} | undefined)?.piBlockedBeforeExecution === true;
		const framed = blocked && width >= 12;
		const innerWidth = framed ? width - 4 : width;
		const build = (theme: UiTheme) => {
			const model = buildCard(
				{
					toolName: this.toolName,
					args: (this.context.args ?? {}) as Record<string, unknown>,
					result: record?.result,
					isPartial: record?.isPartial ?? true,
					isError: record?.isError ?? false,
					cwd: this.context.cwd,
					prior: this.deps.priorContent?.(this.context.toolCallId),
				},
				{ theme, config, highlight: this.deps.highlight, languageOf: this.deps.languageOf, diff: this.deps.diff },
			);
			if (blocked) {
				const reason = textOf(record?.result);
				delete model.foldedPreview;
				model.summary = theme.fg("error", "Tool did not run");
				model.body = reason.split("\n");
			}
			if (!record?.isPartial && record?.durationMs !== undefined) {
				const ms = record.durationMs;
				const duration = ms < 1000 ? `${Math.round(ms)}ms` : formatDuration(ms);
				model.timing = theme.fg("dim", `Took ${duration}`);
			}
			return model;
		};
		const plain = build(this.theme);
		const layout: CardLayout = {
			mode: config.toolMode === "compact" ? "compact" : "on",
			expanded: singleton || (record?.expanded ?? this.context.expanded),
			collapsedLines: config.collapsedLines,
			expandedLines: plain.foldedPreview !== undefined ? Infinity : config.expandedLines,
			// Set below: it shows only beside hidden rows, which a card with
			// nothing more to show has none of.
			expandHint: "",
		};
		// A card with nothing more to show stays folded: no panel, no lighting
		// up under the pointer, and a click on it is not passed on.
		this.opens = singleton || plain.foldedPreview !== undefined || opens(plain, layout, this.theme, innerWidth);
		layout.expanded &&= this.opens;
		layout.hovered = this.opens && (this.deps.hover?.isHovered(`${singleton ? "run" : "card"}:${this.context.toolCallId}`) ?? false);
		layout.background = layout.hovered ? backgrounds.hover : layout.expanded || inPanel ? backgrounds.panel : undefined;
		const theme = layout.hovered ? brightened(this.theme) : this.theme;
		layout.expandHint = theme.fg("muted", `(click or ${this.deps.expandKey()})`);
		// The header keeps its colours; only what is under it lights up.
		const component = new CardComponent(layout.hovered ? build(theme) : plain, layout, this.theme);
		const lines = component.render(innerWidth);
		const owner = {};
		const selection = component.getSelectionRows(innerWidth) ?? lines.map(() => undefined);
		if (!framed) {
			this.selectionRows.push(...selection.map(row => row && { ...row, owner }));
			return lines;
		}
		const frame = panelPaint(this.theme, "error");
		const reason = textOf(record?.result);
		const label = /The user explicitly declined\.|^The user (?:declined|denied) this/.test(reason) ? "Declined" : "Blocked";
		const title = ` ${label} `;
		const output = [frame.rule("╭─") + frame.title(title) + frame.rule("─".repeat(width-3-title.length) + "╮")];
		this.selectionRows.push(undefined);
		for (const [i,line] of lines.entries()) {
			const body = frame.rule("│") + frame.body(" " + line + " ".repeat(Math.max(0,innerWidth-visibleWidth(line))) + " ") + frame.rule("│");
			output.push(body);
			const row = selection[i];
			this.selectionRows.push(row && {...row, owner, line:body, start:row.start+2});
		}
		output.push(frame.rule("╰" + "─".repeat(width-2) + "╯"));
		this.selectionRows.push(undefined);
		return output;
	}

	/**
	 * The pointer over this row claims the hover; a click on the run's line
	 * opens or folds the run. A click on the card itself is left to pi, which
	 * expands that one row, unless the card has nothing more to show.
	 */
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const onHeader = event.y < this.headerRows && this.run !== undefined;
		if (event.type === "move" && this.deps.hover) {
			const key = onHeader && this.run ? `run:${this.run.id}` : `card:${this.context.toolCallId}`;
			return { handled: true, render: this.deps.hover.claim(key, this.repaint) };
		}
		const runs = this.runs(this.deps.config());
		if (event.type === "click" && event.button === "left" && onHeader && this.run && runs) {
			runs.groups.toggle(this.run, runs.toolsExpanded());
			return { handled: true };
		}
		// pi would open the card, to show what it already shows.
		if (event.type === "click" && event.button === "left" && !onHeader && !this.opens) return { handled: true };
		return undefined;
	}

	invalidate(): void {
		this.cached = undefined;
		backgroundCache = undefined;
	}
}

export interface ToolRenderersLike {
	renderShell?: "default" | "self";
	renderCall?: (args: any, theme: any, context: any) => any;
	renderResult?: (result: any, options: any, theme: any, context: any) => any;
}

export function cardRenderers(toolName: string, deps: RendererDeps): ToolRenderersLike {
	return {
		renderShell: "self",
		renderCall: (_args, theme, context: RenderContextLike) => {
			if (context.lastComponent instanceof LiveCard) {
				context.lastComponent.update(context, theme);
				return context.lastComponent;
			}
			return new LiveCard(toolName, context, theme, deps);
		},
		renderResult: (result, options: { expanded: boolean; isPartial: boolean }, _theme, context: RenderContextLike) => {
			context.state.piUi = {
				durationMs: context.durationMs,
				result,
				isPartial: options.isPartial,
				isError: context.isError,
				expanded: options.expanded,
			};
			deps.runs?.groups.setCardOpen(context.toolCallId, options.expanded);
			return EMPTY;
		},
	};
}

/**
 * The resolver pi calls for every tool name. Built-in tools always get a card,
 * whoever registered them. Other tools keep renderers of their own (an intercom
 * tool draws something a card would flatten) and only get the generic
 * card when they have none, which is every MCP tool.
 */
export function createResolver(deps: RendererDeps) {
	return (toolName: string, next: () => ToolRenderersLike | undefined): ToolRenderersLike | undefined => {
		if (deps.config().toolMode === "off") return next();
		if (BUILT_IN_TOOLS.has(toolName)) return cardRenderers(toolName, deps);
		const theirs = next();
		if (toolName === "synthetic_web_search" && theirs?.renderResult) {
			const original = theirs.renderResult;
			return {...theirs, renderResult(result, options, theme, ctx) {
				const hits = result.details?.results;
				if (!options.expanded && !options.isPartial && !ctx.isError && Array.isArray(hits) && typeof hits[0]?.title === "string") {
					const title = stripTerminalSequences(hits[0].title).replace(/\s+/g," ");
					const more = hits.length > 1 ? ` · ${hits.length-1} more` : "";
					return new Text(theme.fg("toolOutput",title) + theme.fg("dim",`${more} · search hits · ${ctx.keyHint("app.tools.expand","to expand")}`),0,0);
				}
				return original(result,options,theme,ctx);
			}};
		}
		if (theirs?.renderCall || theirs?.renderResult) return theirs;
		return cardRenderers(toolName, deps);
	};
}
