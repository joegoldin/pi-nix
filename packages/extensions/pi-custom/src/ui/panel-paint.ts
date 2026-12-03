interface PanelPaint {
	rule(text: string): string;
	body(text: string): string;
	title(text: string, live?: boolean): string;
}

interface PanelTheme {
	fg(slot: string, text: string): string;
	bold?(text: string): string;
	panelPaint?(tone: string, edge?: string): PanelPaint;
	panelFill?(tone: string, rim: boolean): string;
}

/** Older Pi packages can still load this extension; don't invent terminal colors for them. */
export function panelPaint(theme: PanelTheme, tone: string, edge = tone): PanelPaint {
	if (theme.panelPaint) return theme.panelPaint(tone, edge);
	const paper = theme.panelFill?.(tone, false), rim = theme.panelFill?.(tone, true);
	const fill = (bg: string | undefined, text: string) => bg ? bg + text.replace(/\x1b\[(?:0?|49)m/g, reset => reset + bg) + "\x1b[49m" : text;
	return {
		rule: text => fill(rim, theme.fg(edge, text)),
		body: text => fill(paper, text),
		title(text, live) {
			const tick = Math.floor(Date.now() / 80), chars = [...text];
			const center = tick % (chars.length + 6) - 3;
			const label = live ? theme.fg(tone, "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[tick % 10] + " ") + chars.map((ch, i) => theme.fg(Math.abs(i - center) < 3 ? tone : "text", ch)).join("") : theme.fg(tone, text);
			return fill(paper, theme.bold?.(label) ?? label);
		},
	};
}
