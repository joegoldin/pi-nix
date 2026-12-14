// The Claude Code tool card: one header line naming the call, then the result
// hanging off a ⎿ elbow.
//
//   ● Read(src/index.ts)
//     ⎿  Read 120 lines (ctrl+o to expand)
//
// Every tool renderer builds a CardModel and hands it here, so the layout rules
// live in one place: how rows wrap, how the body collapses, and what compact
// mode keeps. The renderers only decide what to say.
//
// A compact collapsed card wraps one logical summary line. An expanded card
// shows details on a panel background, separate from the surrounding prose.

import { sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ToolMode } from "./config.ts";
import { mapRows, type CopyRow } from "./selection-content.ts";

type CopyCapture = { owner: object; rows: (CopyRow | undefined)[] };

/** The slice of pi's Theme the cards use, declared structurally so tests can pass a recorder. */
export interface UiTheme {
	fg(slot: string, text: string): string;
	bold(text: string): string;
	italic(text: string): string;
}

export type CardState = "pending" | "completed" | "success" | "error";

export interface CardModel {
	/** The verb, e.g. "Read" or "Bash". */
	title: string;
	/** What it acted on, shown in parentheses after the title. */
	target?: string;
	/** The target in full, line breaks and all, for an expanded card, where target is a clipped one-liner. */
	fullTarget?: string;
	/** Qualifiers after the target, dimmed: "offset 10, limit 40". */
	detail?: string;
	state: CardState;
	/** One themed line describing the result. */
	summary?: string;
	/** A two-row folded receipt. Clip both the peer heading and preview to actual terminal columns. */
	foldedPreview?: string;
	/** A dedicated preview row in place of the usual body and line count. */
	collapsedSummary?: (width: number) => string;
	/** Themed timing kept out of the compact summary. */
	timing?: string;
	/** Themed body rows, shown under the summary. A function when the rows depend on the
	 *  width left after the gutter, as a side-by-side diff does. */
	body?: string[] | ((width: number) => string[]);
	/** Rows the producer already dropped before building body, so the count stays honest. */
	omitted?: number;
	/** Keep the last rows rather than the first: command output ends with what matters. */
	tail?: boolean;
}

export interface CardLayout {
	mode: Exclude<ToolMode, "off">;
	expanded: boolean;
	collapsedLines: number;
	expandedLines: number;
	/** The hint after a collapsed card's count, already themed: "(click or ctrl+o)" from the live keybinding. */
	expandHint: string;
	/** An SGR background opener to paint every row with, edge to edge: the panel an open card sits on. */
	background?: string;
	/**
	 * The pointer is over the card: everything under the header brightens, in
	 * bold. The caller also hands in a theme whose greys are the text colour;
	 * bold is what lifts the rows whose colours are their own, such as
	 * highlighted code. The caller supplies a full-row hover background.
	 */
	hovered?: boolean;
}

const BULLET = "●";
const ELBOW = "⎿";
const HEAD_INDENT = "  ";
// The elbow row and the rows under it share a gutter, so body text lines up
// with the summary rather than with the elbow. A live run's second row hangs
// off the same elbow.
export const ELBOW_PREFIX = `${HEAD_INDENT}${ELBOW}  `;
const BODY_PREFIX = " ".repeat(visibleWidth(ELBOW_PREFIX));
/** The gutter width body rows sit behind, for renderers that size their own columns. */
export const BODY_GUTTER = visibleWidth(BODY_PREFIX);

function bulletColour(state: CardState): string {
	return state === "error" ? "error" : state === "success" ? "success" : "muted";
}

export function header(model: CardModel, theme: UiTheme): string {
	let text = `${theme.fg(bulletColour(model.state), BULLET)} ${theme.bold(model.title)}`;
	if (model.target !== undefined || model.detail !== undefined) {
		const inner = [model.target, model.detail ? theme.fg("dim", model.detail) : undefined]
			.filter((part) => part !== undefined && part !== "")
			.join(" ");
		text += `(${inner})`;
	}
	return text;
}

function fit(line: string, width: number): string {
	return visibleWidth(line) > width ? truncateToWidth(line, width, "…") : line;
}

// Resets that would end the background part way along a row: a full reset and
// the default-background code theme.bg closes with.
const BG_RESET = /\x1b\[(?:0?|49)m/g;

/** Paint a row's background across the full width, surviving the resets inside it. */
export function paint(line: string, width: number, background: string): string {
	const padded = line + " ".repeat(Math.max(0, width - visibleWidth(line)));
	return `${background}${padded.replace(BG_RESET, (reset) => reset + background)}\x1b[49m`;
}

/** Lay a card out at a given width. */
export function layoutCard(model: CardModel, layout: CardLayout, theme: UiTheme, width: number, copy?: CopyCapture): string[] {
	const w = Math.max(1, width);
	const rows = layoutRows(model, layout, theme, w, copy);
	const background = layout.background;
	return background ? rows.map((row) => paint(row, w, background)) : rows;
}

function plural(n: number): string {
	return n === 1 ? "line" : "lines";
}

/**
 * Whether opening the card shows anything it does not show folded, such as
 * hidden rows. One that would not stays folded, as a click on it
 * would change nothing but the panel behind it.
 */
export function opens(model: CardModel, layout: CardLayout, theme: UiTheme, width: number): boolean {
	const w = Math.max(1, width);
	const plain = { ...layout, hovered: false, background: undefined };
	const folded = layoutRows(model, { ...plain, expanded: false }, theme, w);
	const open = layoutRows(model, { ...plain, expanded: true }, theme, w);
	return folded.length !== open.length || folded.some((row, i) => row !== open[i]);
}

function layoutRows(model: CardModel, layout: CardLayout, theme: UiTheme, w: number, copy?: CopyCapture): string[] {
	// Wrap one logical line and map its continuation rows back to the same text.
	const place = (first: string, rest: string, line: string, skipPrefix = 0): string[] => {
		const gutter = Math.max(visibleWidth(first), visibleWidth(rest));
		const parts = wrapTextWithAnsi(line, Math.max(1, w - gutter));
		const placed = parts.map((part, i) => fit((i === 0 ? first : rest) + part, w));
		if (copy) {
			const mapped = mapRows(copy.owner, parts, stripTerminalSequences(line).split(/\r\n|\r|\n/), 0, 0);
			const base = copy.rows.length;
			placed.forEach((rendered, i) => {
				const prefix = visibleWidth(i === 0 ? first : rest);
				const start = prefix < w ? prefix : 0;
				const displayed = stripTerminalSequences(sliceByColumn(rendered, start, w - start, true));
				const source = mapped?.[i];
				const row: CopyRow = source && displayed.trimEnd() === stripTerminalSequences(parts[i]!).trimEnd()
					? { ...source, line: rendered, start, id: base + source.id }
					: { line: rendered, start, text: displayed, owner: copy.owner, id: base + i, before: "" };
				// The header bullet is ours, including when a tiny viewport wraps it.
				const before = Math.min(skipPrefix, visibleWidth(row.before));
				row.before = sliceByColumn(row.before, before, visibleWidth(row.before) - before, true);
				skipPrefix -= before;
				const removed = Math.min(skipPrefix, visibleWidth(row.text));
				row.text = sliceByColumn(row.text, removed, visibleWidth(row.text) - removed, true);
				row.start += removed; skipPrefix -= removed;
				copy.rows.push(row);
			});
		}
		return placed;
	};

	if (!layout.expanded && model.foldedPreview !== undefined) {
		const title = fit(header(model, theme), w);
		const gutter = w > BODY_GUTTER ? ELBOW_PREFIX : "";
		const preview = fit(model.foldedPreview, Math.min(88, w - visibleWidth(gutter)));
		return [...place("", "", title, 2), ...place(gutter, "", preview)];
	}

	if (!layout.expanded && model.collapsedSummary) {
		const hint = layout.expandHint;
		const preview = model.collapsedSummary(Math.max(1, w - BODY_GUTTER - visibleWidth(hint) - 1));
		return [...place("", HEAD_INDENT, header(model, theme), 2),
			...([preview, hint].some(Boolean) ? place(ELBOW_PREFIX, BODY_PREFIX, [preview, hint].filter(Boolean).join(" ")) : [])];
	}

	if (layout.mode === "compact" && !layout.expanded) {
		// Without a summary, the body's most telling line stands in: the last
		// for a tail card such as command output, the first otherwise.
		const rows = Array.isArray(model.body) ? model.body : [];
		const said = model.summary ?? (model.tail ? rows.at(-1) : rows[0]);
		const summary = said ? ` ${theme.fg("dim", "·")} ${said}` : "";
		return place("", w > HEAD_INDENT.length ? HEAD_INDENT : "", header(model, theme) + summary, 2);
	}

	// Only the expanded header shows a multi-line command in full.
	const rows: string[] = place(
		"",
		HEAD_INDENT,
		header(layout.expanded && model.fullTarget !== undefined ? { ...model, target: model.fullTarget } : model, theme),
		2,
	);
	// Under the pointer, everything below the header brightens; the header keeps its colours.
	const lit = layout.hovered ? brightened(theme) : theme;
	const body = typeof model.body === "function" ? model.body(Math.max(1, w - BODY_GUTTER)) : (model.body ?? []);
	const limit = layout.expanded ? layout.expandedLines : layout.collapsedLines;
	const shown = model.tail ? body.slice(Math.max(0, body.length - limit)) : body.slice(0, limit);
	const capped = body.length - shown.length;
	const hidden = capped + (model.omitted ?? 0);
	// Expanded, a remainder is the view's limit, not a fold: say so, so a
	// truncated card never reads as one that only needs another click.
	const more =
		hidden === 0
			? undefined
			: !layout.expanded
				? `${lit.fg("muted", `… +${hidden} ${plural(hidden)}`)} ${layout.expandHint}`
				: capped > 0
					? lit.fg("muted", `… ${hidden} more ${plural(hidden)} not shown (expanded view limit)`)
					: lit.fg("muted", `… +${hidden} ${plural(hidden)}`);

	const lines: string[] = [];
	const summary = [model.summary, model.timing].filter(Boolean).join(" · ");
	if (summary) lines.push(summary);
	if (more && model.tail) lines.push(more);
	lines.push(...shown);
	if (more && !model.tail) lines.push(more);

	lines.forEach((line, i) => {
		rows.push(...place(i === 0 ? lit.fg("muted", ELBOW_PREFIX) : BODY_PREFIX, BODY_PREFIX, layout.hovered ? embolden(line) : line));
	});
	return rows;
}

// The greys a hovered card lifts to the text colour.
const GREYS = new Set(["muted", "dim", "toolOutput"]);

/** The theme with its greys turned up, for what sits under a hovered card's header. */
export function brightened(theme: UiTheme): UiTheme {
	return Object.assign(Object.create(theme) as UiTheme, {
		fg: (slot: string, text: string) => theme.fg(GREYS.has(slot) ? "text" : slot, text),
	});
}

// Resets that would end bold part way along a line: a full reset, and the
// normal-intensity code that also closes dim text.
const BOLD_RESET = /\x1b\[(?:0?|22)m/g;

/** Bold the whole line, surviving the resets inside it. */
export function embolden(line: string): string {
	return `\x1b[1m${line.replace(BOLD_RESET, (reset) => reset + "\x1b[1m")}\x1b[22m`;
}

/** The pi Component wrapper. It re-lays out on every render because width is only known then. */
export class CardComponent {
	private selection?: { width: number; rows: (CopyRow | undefined)[] };
	getSelectionRows(width: number) { return this.selection?.width === width ? this.selection.rows : undefined; }

	constructor(
		private model: CardModel,
		private layout: CardLayout,
		private theme: UiTheme,
	) {}

	render(width: number): string[] {
		const copy: CopyCapture = { owner: this, rows: [] };
		const lines = layoutCard(this.model, this.layout, this.theme, width, copy);
		this.selection = { width, rows: copy.rows.map((row, i) => row && { ...row, line: lines[i]! }) };
		return lines;
	}

	invalidate(): void {}
}
