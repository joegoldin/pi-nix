import { fileLink } from "../ui/file-link.ts";
import { getKeybindings, isKeyRelease, matchesKey, SelectList, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi, type TuiMouseEvent } from "@earendil-works/pi-tui";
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
export function taskWidget(tasks: () => TaskSnapshot[], seen: ReadonlySet<string>, theme: UiTheme, expanded: () => boolean, repaint: () => void, inspect?: (id: string) => void, browse?: () => void, archived: ReadonlyMap<TaskStatus, number> = new Map()) {
	let open = false;
	let moreRow = -1;
	let rowIds: string[] = [];
	return {
		render(width: number): string[] {
			rowIds = [];
			moreRow = -1;
			const full = expanded();
			const visible = tasks().filter(task => full || task.status === "running" || !seen.has(task.id));
			if (!visible.length) return [];
			let total = 0;
			const counts = (Object.keys(icons) as TaskStatus[]).map(status => {
				const count = visible.filter(task => task.status === status).length + (full ? archived.get(status) ?? 0 : 0);
				total += count;
				return count ? theme.fg(colours[status], `${count} ${status}`) : "";
			}).filter(Boolean).join(theme.fg("dim", " · "));
			const rows = [theme.bold(`${open || full ? "▾" : "▸"} Jobs`) + theme.fg("muted", " · ") + counts];
			if (open || full) {
				// Tasks arrive in launch order. Keep long-running jobs in view even after newer jobs finish.
				const newest = visible.reverse();
				const chosen = [...newest.filter(task => task.status === "running"), ...newest.filter(task => task.status !== "running")].slice(0, 5);
				const hidden = total - chosen.length;
				rowIds = chosen.map(task => task.id);
				for (const [index, task] of chosen.entries()) rows.push(theme.fg("dim", index === chosen.length - 1 ? "└─ " : "├─ ") + taskLabel(task, theme));
				if (hidden) {
					moreRow = rows.length;
					rows.push(theme.fg("accent", `   +${hidden} more · /jobs`));
				}
			}
			return rows.map(row => truncateToWidth(row, width, "…"));
		},
		handleMouse(event: TuiMouseEvent) {
			if (event.type !== "click" || event.button !== "left") return;
			const id = rowIds[event.y - 1];
			if (id && inspect) { inspect(id); return { handled: true }; }
			if (event.y === moreRow && browse) { browse(); return { handled: true }; }
			if (event.y !== 0) return;
			open = !open;
			repaint();
			return { handled: true, render: true };
		},
		invalidate() {},
	};
}

type SelectAction = "up" | "down" | "pageUp" | "pageDown" | "confirm" | "cancel";
function hint(actions: SelectAction[], label: string): string {
	const keys = actions.map(action => getKeybindings().getKeys(`tui.select.${action}`)[0]).filter(Boolean);
	return keys.length ? `${keys.join("/")} ${label}` : "";
}

function closeHint(): string {
	const key = getKeybindings().getKeys("tui.select.cancel")[0];
	return `${key && key !== "escape" ? `Esc/${key}` : "Esc"} Close`;
}

interface PanelControls {
	height(): number;
	repaint(): void;
}

export function taskPanel(title: string, output: string[], heading: string[], theme: UiTheme, controls: PanelControls, close: () => void, back?: () => void,
	terminal?: { read(width: number, height: number): string[]; status(): string; running(): boolean; error(): string | undefined }) {
	const kb = getKeybindings();
	let top = 0;
	let wrappedWidth = -1;
	let lines: string[] = [];
	let max = 0;
	let page = 1;
	let atEnd = true;
	function move(to: number) {
		top = Math.max(0, Math.min(max, to));
		atEnd = top === max;
		controls.repaint();
	}
	const frame = new Framed({
		render(width) {
			const hints = [closeHint(), back ? hint(["confirm"], "Back") : "", hint(["up", "down"], "Scroll"), hint(["pageUp", "pageDown"], "Page"), "Home First", "End Latest"].filter(Boolean).join(" · ");
			const footer = wrapTextWithAnsi(hints, Math.max(1, width)).slice(0, Math.max(1, controls.height() - heading.length - 6));
			page = Math.max(1, controls.height() - heading.length - footer.length - 5);
			if (terminal) {
				if (atEnd) {
					const screen = terminal.read(Math.max(2, width), page);
					if (screen !== output) { output = screen; wrappedWidth = -1; }
				}
				heading[0] = `${terminal.status()} · ${!atEnd ? "Paused · End to follow" : terminal.running() ? "Live" : "Finished"}`;
			}
			if (wrappedWidth !== width) {
				lines = output.flatMap(line => wrapTextWithAnsi(line, Math.max(1, width)));
				wrappedWidth = width;
			}
			if (terminal && !output.some(Boolean)) lines = [terminal.error() ?? (terminal.running() ? "(waiting for output)" : "(no output)")];
			max = Math.max(0, lines.length - page);
			top = atEnd ? max : Math.min(top, max);
			return [...heading, ...lines.slice(top, top + page), theme.fg("dim", `${top + 1}–${Math.min(lines.length, top + page)}/${lines.length}`), ...footer.map(line => theme.fg("dim", line))];
		},
		handleInput(data) {
			if (isKeyRelease(data)) return;
			if (matchesKey(data, "escape") || kb.matches(data, "tui.select.cancel")) return close();
			if (kb.matches(data, "tui.select.confirm")) return (back ?? close)();
			if (kb.matches(data, "tui.select.up")) move(top - 1);
			else if (kb.matches(data, "tui.select.down")) move(top + 1);
			else if (kb.matches(data, "tui.select.pageUp")) move(top - page);
			else if (kb.matches(data, "tui.select.pageDown")) move(top + page);
			else if (matchesKey(data, "home")) move(0);
			else if (matchesKey(data, "end")) move(max);
		},
		invalidate() {},
	}, title, theme, "borderMuted", false, "customMessageLabel");
	return Object.assign(frame, { handleMouse(event: TuiMouseEvent) {
		if (event.type !== "wheel" || !event.wheelDelta) return;
		move(top + event.wheelDelta);
		return { handled: true, render: true };
	} });
}

export function jobsPanel(jobs: TaskSnapshot[], selected: string | undefined, theme: UiTheme, controls: PanelControls, done: (id?: string) => void) {
	const items = jobs.map(task => ({ value: task.id, label: taskLabel(task, theme) }));
	let list: SelectList;
	let capacity = 0;
	const frame = new Framed({
		render(width) {
			const footer = wrapTextWithAnsi([closeHint(), hint(["confirm"], "Logs"), hint(["up", "down"], "Select")].filter(Boolean).join(" · "), Math.max(1, width));
			const room = Math.max(1, controls.height() - footer.length - 5);
			if (capacity !== room) {
				selected = list?.getSelectedItem()?.value ?? selected;
				list = new SelectList(items, room, { selectedPrefix: text => theme.bold(text), selectedText: text => theme.bold(text), description: text => text, scrollInfo: text => theme.fg("dim", text), noMatch: text => text });
				list.setSelectedIndex(items.findIndex(item => item.value === selected));
				list.onSelect = item => done(item.value);
				list.onCancel = () => done();
				capacity = room;
			}
			return [...list.render(width), ...footer.map(line => theme.fg("dim", line))];
		},
		handleInput(data) {
			if (isKeyRelease(data)) return;
			if (matchesKey(data, "escape")) return done();
			list?.handleInput(data);
			controls.repaint();
		},
		invalidate() {},
	}, "Jobs", theme, "borderMuted", false, "customMessageLabel");
	return Object.assign(frame, { handleMouse(event: TuiMouseEvent) {
		if (event.y < 1) return;
		return list?.handleMouse({ ...event, y: event.y - 1 });
	} });
}
