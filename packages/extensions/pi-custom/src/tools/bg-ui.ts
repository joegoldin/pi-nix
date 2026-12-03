import { fileLink } from "../ui/file-link.ts";
import { getKeybindings, matchesKey, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { layoutCard, type CardModel, type UiTheme } from "../ui/card.ts";
import { Framed } from "../ui/frame.ts";
import type { TaskSnapshot, TaskStatus } from "./bg-format.ts";

const icons: Record<TaskStatus, string> = { running: "↻", completed: "•", failed: "×", killed: "■" };
const colours: Record<TaskStatus, string> = { running: "syntaxVariable", completed: "muted", failed: "error", killed: "warning" };
const clean = (text: string) => stripTerminalSequences(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");

export function taskOutcome(task: TaskSnapshot, theme: UiTheme): string {
	const outcome = task.exitCode ? ` · exit ${task.exitCode}` : task.signal ? ` (${task.signal})` : "";
	return theme.fg(colours[task.status], `${icons[task.status]} ${task.status[0].toUpperCase() + task.status.slice(1)}${outcome}`);
}

export function taskLog(task: TaskSnapshot, theme: UiTheme, full = false): string {
	return fileLink(theme.fg("accent", full ? clean(task.outputPath) : `Logs · /logs ${task.id}`), task.absoluteOutputPath);
}

export function taskLabel(task: TaskSnapshot, theme: UiTheme, showId = true): string {
	const name = fileLink(clean(task.name).replace(/\s+/g, " "), task.absoluteOutputPath);
	return `${name} · ${taskOutcome(task, theme)}` + (showId ? theme.fg("muted", ` · ${task.id}`) : "");
}

export function taskRows(tasks: TaskSnapshot[], theme: UiTheme): string[] {
	return tasks.length ? tasks.flatMap(task => [
		taskLabel(task, theme),
		theme.fg("dim", `  $ ${clean(task.command)}`),
		`  ${taskLog(task, theme, true)}`,
		...(task.error ? [theme.fg("error", `  ${clean(task.error)}`)] : []),
		"",
	]) : [theme.fg("muted", "No background tasks yet")];
}

export function taskNotification(task: TaskSnapshot, theme: UiTheme, expanded: boolean, current = true) {
	const model: CardModel = {
		title: "Background", target: clean(task.name).replace(/\s+/g, " "),
		state: task.status === "failed" ? "error" : task.status === "completed" ? "completed" : "pending",
		summary: taskOutcome(task, theme),
		body: [...(task.error && task.error !== `Exited with code ${task.exitCode}` ? [theme.fg("error", clean(task.error))] : []), taskLog(task, theme, !current), ...(expanded ? [...(current ? [taskLog(task, theme, true)] : []), theme.fg("dim", `$ ${clean(task.command)}`)] : [])],
	};
	return { render: (width: number) => layoutCard(model, { mode: "on", expanded, collapsedLines: 3, expandedLines: 100, expandHint: "(ctrl+o)" }, theme, width), invalidate() {} };
}

/** Show one summary, with job names and outcomes on demand. */
export function taskWidget(tasks: () => TaskSnapshot[], seen: ReadonlySet<string>, theme: UiTheme, expanded: () => boolean, repaint: () => void, inspect?: (id: string) => void) {
	let open = false;
	let rowIds: string[] = [];
	return {
		render(width: number): string[] {
			rowIds = [];
			const full = expanded();
			const visible = tasks().filter(task => full || task.status === "running" || !seen.has(task.id));
			if (!visible.length) return [];
			const counts = (Object.keys(icons) as TaskStatus[]).map(status => {
				const count = visible.filter(task => task.status === status).length;
				return count ? theme.fg(colours[status], `${count} ${status}`) : "";
			}).filter(Boolean).join(theme.fg("dim", " · "));
			const rows = [theme.bold(`${open || full ? "▾" : "▸"} Jobs`) + theme.fg("muted", " · ") + counts];
			if (open || full) {
				const chosen = full ? visible : visible.slice(0, 5);
				rowIds = chosen.map(task => task.id);
				for (const [index, task] of chosen.entries()) rows.push(theme.fg("dim", index === chosen.length - 1 ? "└─ " : "├─ ") + taskLabel(task, theme));
				if (chosen.length < visible.length) rows.push(theme.fg("dim", `   +${visible.length - chosen.length} more · /jobs`));
			}
			return rows.map(row => truncateToWidth(row, width, "…"));
		},
		handleMouse(event: TuiMouseEvent) {
			if (event.type !== "click" || event.button !== "left") return;
			const id = rowIds[event.y - 1];
			if (id && inspect) { inspect(id); return { handled: true }; }
			open = !open;
			repaint();
			return { handled: true, render: true };
		},
		invalidate() {},
	};
}

/** The same framed, keyboard-driven surface as /context and /ui. */
export function taskPanel(title: string, rows: () => string[], theme: UiTheme, height: () => number, repaint: () => void, close: () => void): Framed {
	const kb = getKeybindings();
	let top = 0;
	let max = 0;
	let page = 1;
	return new Framed({
		render(width) {
			const lines = rows().flatMap(line => wrapTextWithAnsi(line, Math.max(1, width)));
			page = Math.max(1, height() - 6);
			max = Math.max(0, lines.length - page);
			top = Math.min(top, max);
			const closeKey = kb.getKeys("tui.select.cancel")[0] ?? kb.getKeys("tui.select.confirm")[0];
			return [...lines.slice(top, top + page), theme.fg("dim", `${top + 1}–${Math.min(lines.length, top + page)}/${lines.length}${closeKey ? ` · ${closeKey} Close` : ""}`)];
		},
		handleInput(data) {
			if (kb.matches(data, "tui.select.cancel") || kb.matches(data, "tui.select.confirm")) return close();
			if (kb.matches(data, "tui.select.up")) top = Math.max(0, top - 1);
			else if (kb.matches(data, "tui.select.down")) top = Math.min(max, top + 1);
			else if (kb.matches(data, "tui.select.pageUp")) top = Math.max(0, top - page);
			else if (kb.matches(data, "tui.select.pageDown")) top = Math.min(max, top + page);
			else if (matchesKey(data, "home")) top = 0;
			else if (matchesKey(data, "end")) top = max;
			repaint();
		},
		invalidate() {},
	}, title, theme, "borderMuted", false, "customMessageLabel");
}
