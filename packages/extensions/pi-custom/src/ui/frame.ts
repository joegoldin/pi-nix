// A bordered box around an overlay's content.
//
// pi composites an overlay line by line over the transcript, and a line only
// covers as many columns as it has. Content that ends early lets the
// transcript show through beside it, so every row here is padded to the full
// width and closed with a rule.

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { UiTheme } from "./card.ts";
import { panelPaint } from "./panel-paint.ts";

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
		const paint = panelPaint(this.theme, this.tone, this.border);
		const title = paint.title(text, this.live);
		if (width < 6) {
			this.selectionLayout = undefined;
			return [title, ...this.inner.render(width)].map(line => truncateToWidth(line, width, "…"));
		}
		const w = width;
		const innerW = w - 4;
		const rule = paint.rule;
		const label = truncateToWidth(` ${title} `, w - 3, "…");
		const top = `${rule("╭─")}${paint.body(label)}${rule(`${"─".repeat(Math.max(0, w - 3 - visibleWidth(label)))}╮`)}`;
		const rows = this.inner.render(innerW).map((line) => {
			const fitted = visibleWidth(line) > innerW ? truncateToWidth(line, innerW, "…") : line;
			return `${rule("│")}${paint.body(` ${fitted}${" ".repeat(Math.max(0, innerW - visibleWidth(fitted)))} `)}${rule("│")}`;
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
