import { stripTerminalSequences, truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { UiTheme } from "../ui/card.ts";
import { Framed } from "../ui/frame.ts";
import type { TaskSnapshot } from "./bg-format.ts";
import { taskLabel } from "./bg-ui.ts";
import { duration } from "./turn-text.ts";

export const SHOW_RESULT_KEY = "alt+r";

export const oneLine = (text: string) => stripTerminalSequences(text).replace(/\s+/g, " ").trim();

type Panel = {
	title: string;
	jobs: TaskSnapshot[];
	progress?: string;
	canPublish: boolean;
};

export function workResultWidget(theme: UiTheme, view: () => Panel | "jump" | undefined, jump: () => void) {
	let jumpWidth = 0;
	return {
		render(width: number) {
			jumpWidth = 0;
			const panel = view();
			if (!panel) return [];
			if (panel === "jump") {
				const link = truncateToWidth("↑ Jump to latest result · /result", width, "…");
				jumpWidth = visibleWidth(link);
				return [theme.fg("dim", link)];
			}
			const title = theme.fg("accent", `◌ ${panel.title}`);
			if (width < 6) return [truncateToWidth(title, width, "…")];
			const rows = panel.jobs.slice(0, 5).map(job =>
				`${taskLabel(job, theme)}${job.status === "running" ? theme.fg("dim", ` · ${duration(Date.now() - job.startTime)}`) : ""}`);
			if (panel.jobs.length > 5) rows.push(theme.fg("dim", `+${panel.jobs.length - 5} more · /jobs`));
			if (panel.progress) rows.push(theme.fg("dim", panel.progress));
			if (panel.canPublish) rows.push(theme.fg("accent", "Alt+R") + theme.fg("dim", " · Show result now"));
			return new Framed({ render: () => rows, invalidate() {} }, title, theme, "muted").render(width);
		},
		handleMouse(event: TuiMouseEvent) {
			if (event.type !== "click" || event.button !== "left" || event.y !== 0 || event.x >= jumpWidth) return;
			jump();
			return { handled: true, render: true };
		},
		invalidate() {},
	};
}
