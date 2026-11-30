import { stripTerminalSequences, truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { UiTheme } from "../ui/card.ts";
import type { TaskSnapshot } from "./bg-format.ts";
import { taskLabel } from "./bg-ui.ts";
import { duration } from "./turn-text.ts";

export const oneLine = (text: string) => stripTerminalSequences(text).replace(/\s+/g, " ").trim();

type Panel = {
	title: string;
	jobs: TaskSnapshot[];
	progress?: string;
	canPublish: boolean;
};

export function workResultWidget(theme: UiTheme, view: () => Panel | "jump" | undefined, showNow: () => void, jump: () => void) {
	let action: { row: number; width: number; perform(): void } | undefined;
	return {
		render(width: number) {
			action = undefined;
			const panel = view();
			if (!panel) return [];
			if (panel === "jump") {
				const link = truncateToWidth("↑ Jump to latest result · /result", width, "…");
				action = { row: 0, width: visibleWidth(link), perform: jump };
				return [theme.fg("dim", link)];
			}
			const rows = [theme.fg("accent", `◌ ${panel.title}`), ...panel.jobs.slice(0, 5).map(job =>
				`  ${taskLabel(job, theme)}${job.status === "running" ? theme.fg("dim", ` · ${duration(Date.now() - job.startTime)}`) : ""}`)];
			if (panel.jobs.length > 5) rows.push(theme.fg("dim", `  +${panel.jobs.length - 5} more · /jobs`));
			if (panel.progress) rows.push(theme.fg("dim", `  ${panel.progress}`));
			if (panel.canPublish) {
				const link = truncateToWidth("[Show result now] · /show-result", width, "…");
				action = { row: rows.length, width: Math.min(visibleWidth(link), "[Show result now]".length), perform: showNow };
				rows.push(theme.fg("accent", link));
			}
			return rows.map(row => truncateToWidth(row, width, "…"));
		},
		handleMouse(event: TuiMouseEvent) {
			if (!action || event.type !== "click" || event.button !== "left" || event.y !== action.row || event.x >= action.width) return;
			action.perform();
			return { handled: true, render: true };
		},
		invalidate() {},
	};
}
