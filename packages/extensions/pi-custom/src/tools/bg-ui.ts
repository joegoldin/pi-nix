import { getKeybindings, matchesKey, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { layoutCard, type CardModel, type UiTheme } from "../ui/card.ts";
import { Framed } from "../ui/frame.ts";
import type { TaskSnapshot, TaskStatus } from "./bg-format.ts";

const icons: Record<TaskStatus, string> = { running: "↻", completed: "✓", failed: "×", killed: "■" };
const colours: Record<TaskStatus, string> = { running: "accent", completed: "success", failed: "error", killed: "warning" };
const clean = (text: string) => stripTerminalSequences(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");

export function taskLabel(task: TaskSnapshot, theme: UiTheme, showId = true): string {
	const outcome = task.exitCode ? ` (${task.exitCode})` : task.signal ? ` (${task.signal})` : "";
	const status = theme.fg(colours[task.status], `${icons[task.status]} ${task.status}${outcome}`);
	return `${status} ${clean(task.name).replace(/\s+/g, " ")}` + (showId ? theme.fg("muted", ` · ${task.id}`) : "");
}

export function taskRows(tasks: TaskSnapshot[], theme: UiTheme): string[] {
	return tasks.length ? tasks.flatMap(task => [
		taskLabel(task, theme),
		theme.fg("dim", `  $ ${clean(task.command)}`),
		theme.fg("dim", `  ${clean(task.outputPath)}`),
		...(task.error ? [theme.fg("error", `  ${clean(task.error)}`)] : []),
		"",
	]) : [theme.fg("muted", "No background tasks yet")];
}

export function taskNotification(task: TaskSnapshot, theme: UiTheme, expanded: boolean) {
	const model: CardModel = {
		title: "Background", target: clean(task.name).replace(/\s+/g, " "),
		state: task.status === "failed" ? "error" : task.status === "running" ? "pending" : "success",
		summary: taskLabel(task, theme),
		body: [theme.fg("dim", `Output: ${clean(task.outputPath)}`), ...(task.error ? [theme.fg("error", clean(task.error))] : [])],
	};
	return { render: (width: number) => layoutCard(model, { mode: "on", expanded, collapsedLines: 3, expandedLines: 100, expandHint: "(ctrl+o)" }, theme, width), invalidate() {} };
}

/** Show one summary, with job names and outcomes on demand. */
export function taskWidget(tasks: () => TaskSnapshot[], seen: ReadonlySet<string>, theme: UiTheme, expanded: () => boolean, repaint: () => void) {
	let open = false;
	return {
		render(width: number): string[] {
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
				for (const [index, task] of chosen.entries()) rows.push(theme.fg("dim", index === chosen.length - 1 ? "└─ " : "├─ ") + taskLabel(task, theme));
				if (chosen.length < visible.length) rows.push(theme.fg("dim", `   +${visible.length - chosen.length} more · /jobs`));
			}
			return rows.map(row => truncateToWidth(row, width, "…"));
		},
		handleMouse(event: TuiMouseEvent) {
			if (event.type !== "click" || event.button !== "left") return;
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
			return [...lines.slice(top, top + page), theme.fg("dim", `${top + 1}–${Math.min(lines.length, top + page)}/${lines.length}${closeKey ? ` · ${closeKey} close` : ""}`)];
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
	}, title, theme);
}
