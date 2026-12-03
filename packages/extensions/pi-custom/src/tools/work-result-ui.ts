import { stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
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
	note?: string;
	progress?: string;
	canPublish: boolean;
};

export function workResultWidget(theme: UiTheme, view: () => Panel | undefined) {
	return {
		render(width: number) {
			const panel = view();
			if (!panel) return [];
			const title = theme.fg("accent", `◌ ${panel.title}`);
			const progressRows = (innerWidth: number) => [panel.note, panel.progress].flatMap(text => text
				? wrapTextWithAnsi(text, innerWidth).map(line => theme.fg("dim", line))
				: []);
			if (width < 6) return [truncateToWidth(title, width, "…"), ...progressRows(Math.max(1, width))];
			const rows = panel.jobs.slice(0, 5).map(job =>
				`${taskLabel(job, theme)}${job.status === "running" ? theme.fg("dim", ` · ${duration(Date.now() - job.startTime)}`) : ""}`);
			if (panel.jobs.length > 5) rows.push(theme.fg("dim", `+${panel.jobs.length - 5} more · /jobs`));
			const action = panel.canPublish ? [theme.fg("accent", "Alt+R") + theme.fg("dim", " · Show result now")] : [];
			return new Framed({ render: innerWidth => [...rows, ...progressRows(innerWidth), ...action], invalidate() {} }, title, theme, "muted").render(width);
		},
		invalidate() {},
	};
}
