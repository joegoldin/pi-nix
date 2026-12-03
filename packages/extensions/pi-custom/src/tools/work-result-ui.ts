import { stripTerminalSequences, wrapTextWithAnsi } from "@earendil-works/pi-tui";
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
	live?: boolean;
};

export function workResultWidget(theme: UiTheme, view: () => Panel | undefined) {
	return {
		render(width: number) {
			const panel = view();
			if (!panel) return [];
			const title = `Result · ${panel.title}`;
			const rows = panel.jobs.slice(0, 5).map(job =>
				`${taskLabel(job, theme, false)}${job.status === "running" ? theme.fg("muted", ` · ${duration(Date.now() - job.startTime)}`) : ""}`);
			if (panel.jobs.length > 5) rows.push(theme.fg("muted", `+${panel.jobs.length - 5} more · /jobs`));
			const action = theme.bold(theme.fg("accent", "Alt+R")) + theme.fg("text", " Show interim report");
			return new Framed({
				render(innerWidth) {
					if (innerWidth < 4) return rows;
					const wrap = (text: string) => wrapTextWithAnsi(text, innerWidth);
					return [
						...rows.flatMap(wrap),
						...(panel.note ? wrap(panel.note).map(line => theme.fg("muted", line)) : []),
						...(panel.progress ? wrap(panel.progress).map(line => theme.fg("text", line)) : []),
						...(panel.canPublish ? [...wrap(action), ...wrap(theme.fg("muted", "Checks will keep running."))] : []),
					];
				},
				invalidate() {},
			}, title, theme, "borderMuted", panel.live, panel.title === "Waiting for you" ? "warning" : panel.live ? "syntaxVariable" : "muted").render(width);
		},
		invalidate() {},
	};
}
