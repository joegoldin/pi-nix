// The prompt box and the working shimmer.
//
// In fullscreen mode the box is pi's own editor with rounded corners, side rules, and a ❯ in the
// left padding of the first line, coloured by the thinking level so the level
// is visible where you type. It subclasses pi's CustomEditor rather than
// wrapping it, so every app keybinding and the embedded working row keep
// working unchanged.
//
// The shimmer replaces pi's spinner while the agent runs: a spinner glyph and
// "Working…" with a brighter band sweeping across it. pi renders indicator
// frames verbatim, so each frame is pre-coloured here.

import { sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import type { UiTheme } from "./card.ts";
import { createRepeatPasteEditor, type PasteEditorBase } from "./repeat-paste.ts";
import { installPromptSelection, type SelectionRow } from "./prompt-selection.ts";
import { createDictationEditor, type DictationColour } from "./dictation.ts";

const PROMPT_ICON = "❯";
// One space either side of the icon.
const PROMPT_WIDTH = 3;

type Colour = (text: string) => string;

/** pi's CustomEditor, as a constructor; taken as a parameter so tests need no live pi. */
export type EditorBase = new (...args: any[]) => {
	render(width: number): string[];
	getPaddingX(): number;
	setPaddingX(padding: number): void;
	// Protected in pi's Editor; declared here so the subclass can override and
	// call them. Overriding as public is allowed and changes nothing for pi.
	renderTopBorder(width: number, hiddenLineCount: number): string;
	renderBottomBorder(width: number, hiddenLineCount: number): string;
	borderColor: Colour;
};

export function createPromptEditor(Base: EditorBase, promptColour: () => Colour, decorated = true, voiceColour: DictationColour = (_slot, text) => text, panel?: () => { body: Colour; outline: Colour }) {
	// SAFETY: callers supply the pinned native CustomEditor; real-editor tests cover its editing adapters.
	const PasteEditor = createRepeatPasteEditor(Base as unknown as PasteEditorBase);
	class PromptEditor extends createDictationEditor(PasteEditor as Parameters<typeof createDictationEditor>[0], voiceColour) {
		private userPadding = 0;
		private scrolled = false;
		private topBorder = "";
		private bottomBorder = "";
		private selectionRows = new Map<number, SelectionRow>();
		private selectionSource: { id: number; text: string; excludeColumns: number[] }[] = [];
		private boxed = false;

		constructor(...args: any[]) {
			const [tui, theme, keybindings, options] = args;
			super(tui, theme, keybindings, { ...(options ?? {}), embedWorkingStatus: true });
			this.userPadding = super.getPaddingX();
			this.boxed = installPromptSelection(tui, { component: this, rows: () => this.selectionRows });
			super.setPaddingX(this.boxed ? this.userPadding + this.promptWidth() : 0);
		}

		/** The icon's columns, plus one at zero padding: the side rule takes column 0. */
		private promptWidth(): number {
			return decorated ? PROMPT_WIDTH + (this.userPadding === 0 ? 1 : 0) : 0;
		}

		override getPaddingX(): number {
			return this.userPadding;
		}

		override setPaddingX(padding: number): void {
			this.userPadding = Math.max(0, padding);
			super.setPaddingX(this.boxed ? this.userPadding + this.promptWidth() : 0);
		}

		override renderTopBorder(width: number, hiddenLineCount: number): string {
			this.scrolled = hiddenLineCount > 0;
			const border = super.renderTopBorder(width, hiddenLineCount);
			this.topBorder = this.boxed ? (decorated ? this.round(border, width, "╭", "╮") : border) : border.replaceAll("─", " ");
			return this.topBorder;
		}

		override renderBottomBorder(width: number, hiddenLineCount: number): string {
			this.bottomBorder = this.boxed ? (decorated ? this.round(super.renderBottomBorder(width, hiddenLineCount), width, "╰", "╯") : super.renderBottomBorder(width, hiddenLineCount)) : "";
			return this.bottomBorder;
		}

		private round(line: string, width: number, left: string, right: string): string {
			if (width < 2 || visibleWidth(line) !== width) return line;
			return `${this.borderColor(left)}${sliceByColumn(line, 1, width - 2, true)}${this.borderColor(right)}`;
		}

		override layoutText(width: number) {
			// Capture while dictation's temporary meter cell is present, so source
			// columns match the actual native layout rather than the restored draft.
			// SAFETY: the pinned native CustomEditor inherits this visual-line map from Editor.
			const native = this as unknown as { buildVisualLineMap(width: number): { logicalLine: number; startCol: number; length: number }[] };
			this.selectionSource = native.buildVisualLineMap(width).map(chunk => ({ id: chunk.logicalLine,
				text: this.state.lines[chunk.logicalLine]!.slice(chunk.startCol, chunk.startCol + chunk.length),
				excludeColumns: this.dictationExcludedColumns(chunk.logicalLine, chunk.startCol, chunk.length) }));
			return super.layoutText(width);
		}

		private renderNative(width: number, outline?: Colour): string[] {
			if (!outline) return super.render(width);
			// Let the native editor place scroll labels and working status; color only its border glyphs.
			const original = this.borderColor;
			this.borderColor = outline;
			try { return super.render(width); } finally { this.borderColor = original; }
		}

		override render(width: number): string[] {
			this.topBorder = "";
			this.bottomBorder = "";
			const paint = this.boxed && decorated ? panel?.() : undefined;
			const lines = this.renderNative(width, paint?.outline);
			this.selectionRows.clear();
			if (!this.boxed) return lines;
			// Native fullscreen copy metadata wraps the border without changing its drawing.
			const top = this.topBorder ? lines.findIndex(line => line.includes(this.topBorder)) : -1;
			const bottom = this.bottomBorder ? lines.findLastIndex(line => line.includes(this.bottomBorder)) : -1;
			if (top < 0 || bottom <= top) return lines;

			// The icon goes in the padding of the first text row, and only when the
			// view is not scrolled: a scrolled box's first row is not the start of
			// the prompt.
			const first = top + 1;
			const pad = this.userPadding + this.promptWidth();
			if (decorated && !this.scrolled && first < bottom && lines[first]?.startsWith(" ".repeat(pad))) {
				const at = pad - PROMPT_WIDTH;
				lines[first] = `${lines[first].slice(0, at)} ${promptColour()(PROMPT_ICON)} ${lines[first].slice(pad)}`;
			}

			// Side rules on every full-width text row between the borders.
			for (let i = first; i < bottom; i++) {
				const line = lines[i];
				if (!decorated || !line) continue;
				if (visibleWidth(line) === width && line.startsWith(" ") && line.endsWith(" ")) {
					const edge = paint ? paint.outline("│") : this.borderColor("│");
					const body = line.slice(1, -1);
					lines[i] = edge + (paint?.body(body) ?? body) + edge;
				} else if (paint) lines[i] = paint.body(line);
			}
			this.selectionRows.set(top, { line: lines[top]!, start: 0, end: 0, skip: true });
			this.selectionRows.set(bottom, { line: lines[bottom]!, start: 0, end: 0, skip: true });
			const inset = Math.min(pad, Math.max(0, Math.floor((width - 1) / 2)));
			// Use the native editor's wrap map, including paste-marker segmentation
			// and scroll offset, rather than guessing line breaks from screen width.
			// SAFETY: the native render above sets Editor's scroll offset for these rows.
			const native = this as unknown as { scrollOffset: number };
			const visual = this.selectionSource.slice(native.scrollOffset);
			for (let i = first; i < bottom; i++) {
				const chunk = visual[i - first];
				this.selectionRows.set(i, { line: lines[i]!, start: inset, end: width - inset, excludeColumns: chunk?.excludeColumns.map(col => col + inset),
					...(chunk ? { source: chunk } : {}) });
			}
			return lines;
		}
	}
	return PromptEditor;
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const BAND = 3;

// Theme slots that read as distinct accents. Taking them from the theme rather
// than fixing RGB values keeps the accents in the terminal's own palette.
const ACCENTS = [
	"accent",
	"syntaxKeyword",
	"syntaxFunction",
	"syntaxString",
	"syntaxNumber",
	"syntaxType",
	"success",
	"warning",
	"mdHeading",
];

/**
 * The accent slot for a session: stable for its whole life, and usually
 * different between two sessions side by side, so a glance at the working
 * shimmer says which window is which.
 */
export function sessionAccent(sessionId: string): string {
	let h = 5381;
	for (let i = 0; i < sessionId.length; i++) h = ((h << 5) + h + sessionId.charCodeAt(i)) >>> 0;
	return ACCENTS[h % ACCENTS.length];
}

/**
 * One frame per band position, the band sweeping the label left to right and
 * running off the end before wrapping, so the sweep reads as motion rather
 * than as a stutter at the edges.
 */
export function shimmerFrames(label: string, theme: UiTheme, accent = "accent"): string[] {
	const chars = [...label];
	const frames: string[] = [];
	const positions = chars.length + BAND * 2;
	for (let p = 0; p < positions; p++) {
		const centre = p - BAND;
		const text = chars
			.map((ch, i) => {
				const d = Math.abs(i - centre);
				return d === 0 ? theme.bold(theme.fg(accent, ch)) : d < BAND ? theme.fg(accent, ch) : theme.fg("muted", ch);
			})
			.join("");
		frames.push(`${theme.fg(accent, SPINNER[p % SPINNER.length])} ${text}`);
	}
	return frames;
}
