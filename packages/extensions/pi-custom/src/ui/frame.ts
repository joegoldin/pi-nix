// A bordered box around an overlay's content.
//
// pi composites an overlay line by line over the transcript, and a line only
// covers as many columns as it has. Content that ends early lets the
// transcript show through beside it, so every row here is padded to the full
// width and closed with a rule.

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { UiTheme } from "./card.ts";

interface Inner {
	render(width: number): readonly string[];
	handleInput?(data: string): void;
	invalidate(): void;
}

export interface FrameSelectionLayout {
	component: object;
	width: number;
	outerWidth: number;
	lines: string[];
	left: number;
	top: number;
	bottom: number;
}

export class Framed {
	private selectionLayout?: FrameSelectionLayout;

	getSelectionLayout() { return this.selectionLayout; }

	constructor(
		private inner: Inner,
		private title: string | (() => string),
		private theme: UiTheme,
		private border: "borderMuted" | "warning" = "borderMuted",
		private live = false,
		private tone = border === "warning" ? "warning" : "accent",
	) {}

	render(width: number): string[] {
		const text = typeof this.title === "function" ? this.title() : this.title;
		const tick = Math.floor(Date.now() / 80);
		const chars = [...text];
		const center = tick % (chars.length + 6) - 3;
		const title = this.live ? this.theme.bold(this.theme.fg(this.tone, "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[tick % 10] + " ") + chars.map((ch, i) => this.theme.fg(Math.abs(i - center) < 3 ? this.tone : "text", ch)).join("")) : this.theme.bold(this.theme.fg(this.tone, text));
		const theme = this.theme as UiTheme & { panelFill?(tone: string, rim: boolean): string };
		const paper = theme.panelFill?.(this.tone, false) ?? "", rim = theme.panelFill?.(this.tone, true) ?? "";
		const fill = (bg: string, s: string) => bg ? bg + s.replace(/\x1b\[(?:0?|49)m/g, reset => reset + bg) + "\x1b[49m" : s;
		if (width < 6) {
			this.selectionLayout = undefined;
			return [title, ...this.inner.render(width)].map(line => truncateToWidth(line, width, "…"));
		}
		const w = width;
		const innerW = w - 4;
		const rule = (s: string) => fill(rim, this.theme.fg(this.border, s));
		const label = truncateToWidth(` ${title} `, w - 3, "…");
		const top = `${rule("╭─")}${fill(paper, label)}${rule(`${"─".repeat(Math.max(0, w - 3 - visibleWidth(label)))}╮`)}`;
		const rows = this.inner.render(innerW).map((line) => {
			const fitted = visibleWidth(line) > innerW ? truncateToWidth(line, innerW, "…") : line;
			return `${rule("│")}${fill(paper, ` ${fitted}${" ".repeat(Math.max(0, innerW - visibleWidth(fitted)))} `)}${rule("│")}`;
		});
		const lines = [top, ...rows, rule(`╰${"─".repeat(w - 2)}╯`)];
		this.selectionLayout = { component: this.inner, width: innerW, outerWidth: width, lines, left: 2, top: 1, bottom: 1 };
		return lines;
	}

	handleInput(data: string): void {
		this.inner.handleInput?.(data);
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}
