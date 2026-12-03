import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
const temporaryDirectories: string[] = [];
afterEach(() =>
	temporaryDirectories
		.splice(0)
		.forEach((path) => rmSync(path, { recursive: true, force: true })),
);
import { bringBackDraft } from "./btw.ts";

it("brings an answer back as discussion, not as done work", () => {
	const draft = bringBackDraft({ question: "q", answer: "a" });
	expect(draft).toContain(
		"Treat it as discussion context, not as work already completed.",
	);
	expect(draft).toContain(
		"<btw_context>\nUser:\nq\n\nAssistant:\na\n</btw_context>",
	);
});

const { BtwView } = await import("./btw.ts");
const { stripTerminalSequences } = await import("@earendil-works/pi-tui");
const { initTheme } = await import(
	new URL(
		"./modes/interactive/theme/theme.js",
		import.meta.resolve("@earendil-works/pi-coding-agent"),
	).href
);
initTheme("dark", false);
const plainTheme = {
	fg: (_slot: string, text: string) => text,
	bold: (text: string) => text,
};
function panel() {
	const thread = {
		id: "t",
		sessionId: "s",
		context: "",
		updatedAt: 0,
		turns: [
			{
				question: "FIRST QUESTION",
				answer: Array.from({ length: 40 }, (_, i) => `Answer line ${i}`).join(
					"\n\n",
				),
			},
			{ question: "LAST QUESTION", answer: "LAST ANSWER" },
		],
	};
	const imports: string[] = [];
	let height = 10;
	const view = new BtwView(
		thread,
		plainTheme,
		async () => {},
		(all?: boolean) => imports.push(all ? "all" : "latest"),
		() => {},
		() => {},
		() => height,
	);
	return {
		view,
		thread,
		imports,
		resize: (value: number) => {
			height = value;
		},
	};
}

it("caps the BTW transcript while keeping the composer visible and scrollable", () => {
	const { view, resize } = panel();
	for (const c of "draft question") view.handleInput(c);
	let lines = view.render(80);
	expect(lines.length).toBeLessThanOrEqual(10);
	expect(lines.join("\n")).toContain("LAST ANSWER");
	expect(lines.join("\n")).toContain("draft question");
	view.handleInput("\x1b[1;5H");
	lines = view.render(80);
	expect(lines.join("\n")).toContain("FIRST QUESTION");
	expect(lines.join("\n")).not.toContain("LAST ANSWER");
	expect(lines.join("\n")).toContain("draft question");
	view.handleInput("\x1b[6~");
	expect(view.render(80).join("\n")).not.toContain("FIRST QUESTION");
	view.handleInput("\x1b[1;5F");
	expect(view.render(80).join("\n")).toContain("LAST ANSWER");
	resize(5);
	expect(view.render(35).length).toBeLessThanOrEqual(5);
	expect(view.render(35).join("\n")).toContain("draft question");
});

it("distinguishes Ctrl+Shift+R full-thread import from Ctrl+R latest exchange", () => {
	const { view, imports } = panel();
	view.handleInput("\x1b[114;6u");
	view.handleInput("\x12");
	expect(imports).toEqual(["all", "latest"]);
});

it("full-thread import retains every visible exchange, including failed or unanswered questions", async () => {
	const { bringBackThreadDraft } = await import("./btw.ts");
	const text = bringBackThreadDraft([
		{
			question: "First",
			answer: "One",
			response: { thinking: "private reasoning" },
		},
		{ question: "Second", answer: "Two" },
		{ question: "Failed", error: "Unavailable" },
		{ question: "Pending" },
	]);
	expect(text).toContain(
		"User:\nFirst\n\nAssistant:\nOne\n\nUser:\nSecond\n\nAssistant:\nTwo",
	);
	expect(text).toContain("[No answer: Unavailable]");
	expect(text).toContain(
		"User:\nPending\n\nAssistant:\n[No completed answer.]",
	);
	expect(text).not.toContain("private reasoning");
});

it("mouse scrolling preserves the draft and does not jump to the tail on new content", () => {
	const { view, thread } = panel();
	view.handleInput("x");
	const before = view.render(80);
	expect(before.join("\n")).toContain("Wheel/PgUp/PgDn");
	expect(
		view.handleMouse({ type: "wheel", wheelDelta: -100 } as never),
	).toMatchObject({ handled: true, render: true });
	expect(view.render(80).join("\n")).toContain("FIRST QUESTION");
	expect(view.render(80).slice(-4)).toEqual(before.slice(-4));
	expect(view.render(80).join("\n")).toMatch(/1–\d+\/\d+/);
	thread.turns.push({ question: "New", answer: "NEW TAIL" });
	expect(view.render(80).join("\n")).toContain("FIRST QUESTION");
	view.handleMouse({ type: "wheel", wheelDelta: 100 } as never);
	expect(view.render(80).join("\n")).toContain("NEW TAIL");
	expect(
		view.handleMouse({ type: "click", button: "left" } as never),
	).toMatchObject({ handled: true, focus: true });
});

function commandHarness() {
	let shutdown: (() => Promise<void>) | undefined;
	let start: ((event: unknown, ctx: unknown) => void) | undefined;
	const cwd = mkdtempSync(join(tmpdir(), "btw-command-"));
	temporaryDirectories.push(cwd);
	const manager = SessionManager.create(cwd, cwd);
	manager.appendMessage({
		role: "user",
		content: "BACKGROUND_CONTEXT",
		timestamp: 1,
	});
	let command: any, component: any, options: any;
	const listeners = new Set<(data: string) => unknown>();
	let focused = false;
	let dockHeight = 8;
	let draft = "Existing main draft";
	const requests: {
		resolve: (response: unknown) => void;
		signal: AbortSignal;
	}[] = [];
	const tui = { terminal: { rows: 40, columns: 120 }, requestRender() {},
		addInputListener(listener: (data: string) => unknown) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	const ctx = {
		cwd,
		mode: "tui",
		model: { reasoning: false },
		sessionManager: manager,
		ui: {
			getEditorText: () => draft,
			getInputDockHeight: () => dockHeight,
			setEditorText: (text: string) => {
				draft = text;
			},
			notify() {},
			select: async (_title: string, labels: string[]) => labels.at(-1),
			custom: (factory: Function, opts: any) =>
				new Promise<void>((resolve) => {
					options = opts;
					component = factory(tui, plainTheme, {}, () => {
						component.dispose?.();
						resolve();
					});
					options.onHandle?.({ focus() { focused = true; }, unfocus() { focused = false; }, isFocused: () => focused });
				}),
		},
	};
	const createRuntime = async (
		_pi: unknown,
		_ctx: unknown,
		child: SessionManager,
	) => {
		let controller: AbortController;
		let listener: (event: any) => void = () => {};
		return {
			subscribe: (fn: (event: any) => void) => {
				listener = fn;
				return () => {};
			},
			prompt: (question: string) => {
				child.appendMessage({
					role: "user",
					content: question,
					timestamp: Date.now(),
				});
				listener({ type: "message_end" });
				controller = new AbortController();
				return new Promise<void>((resolve) =>
					requests.push({
						signal: controller.signal,
						resolve: (response) => {
							child.appendMessage({
								role: "assistant",
								content: [],
								...(response as object),
								timestamp: Date.now(),
							} as any);
							resolve();
						},
					}),
				);
			},
			abort: async () => controller?.abort(),
			extensionRunner: { emit: async () => {} },
			dispose() {},
		};
	};
	return {
		ctx,
		tui,
		requests,
		createRuntime,
		shutdown: () => shutdown?.(),
		start: () => start?.({}, ctx),
		options: () => options,
		listeners,
		focused: () => focused,
		dockHeight: (height: number) => { dockHeight = height; },
		mainDraft: (text: string) => { draft = text; },
		component: () => component,
		draft: () => draft,
		command: () => command,
		api: {
			appendEntry: (type: string, data: unknown) =>
				manager.appendCustomEntry(type, data),
			on(name: string, callback: (event: unknown, ctx: unknown) => Promise<void>) {
				if (name === "session_start") start = callback;
				if (name === "session_shutdown") shutdown = () => callback({}, ctx);
			},
			registerCommand: (_name: string, value: unknown) => {
				command = value;
			},
			getThinkingLevel: () => "off",
			sendMessage: () => {
				throw new Error("must not submit");
			},
		},
	};
}
async function flush() {
	for (let i = 0; i < 15; i++) await Promise.resolve();
}

it("the real command imports all exchanges after closing, preserves the main draft, and stays height-bounded", async () => {
	const { registerBtw } = await import("./btw.ts");
	const h = commandHarness();
	registerBtw(h.api as never, h.createRuntime as never);
	const opened = h.command().handler("First question", h.ctx);
	await flush();
	h.requests[0].resolve({
		stopReason: "stop",
		content: [{ type: "text", text: "First answer\n\n".repeat(40) }],
	});
	await flush();
	for (const c of "Second question") h.component().handleInput(c);
	h.component().handleInput("\r");
	await flush();
	h.requests[1].resolve({
		stopReason: "stop",
		content: [{ type: "text", text: "Second answer" }],
	});
	await flush();
	expect(h.component().render(80).length).toBeLessThanOrEqual(36);
	h.tui.terminal.rows = 24;
	expect(h.component().render(80).length).toBeLessThanOrEqual(21);
	h.component().handleInput("\x1b[114;6u");
	await opened;
	expect(h.draft()).toStartWith("Existing main draft\n\n");
	for (const text of [
		"First question",
		"First answer",
		"Second question",
		"Second answer",
	])
		expect(h.draft()).toContain(text);
	expect(h.draft()).not.toContain("BACKGROUND_CONTEXT");
	expect(h.requests).toHaveLength(2);
});

it("importing during a request aborts it without dropping a newer question after resuming", async () => {
	const { registerBtw } = await import("./btw.ts");
	const h = commandHarness();
	registerBtw(h.api as never, h.createRuntime as never);
	const first = h.command().handler("Old pending question", h.ctx);
	await flush();
	h.component().handleInput("\x1b[114;6u");
	await first;
	expect(h.requests[0].signal.aborted).toBe(true);
	const resumed = h.command().handler("", h.ctx);
	await flush();
	for (const c of "New question") h.component().handleInput(c);
	h.component().handleInput("\r");
	expect(h.requests).toHaveLength(1);
	h.requests[0].resolve({ stopReason: "aborted" });
	await flush();
	// Keep the draft while the previous turn is still settling.
	h.component().handleInput("\r");
	await flush();
	h.requests[1].resolve({
		stopReason: "stop",
		content: [{ type: "text", text: "New answer" }],
	});
	await flush();
	h.component().handleInput("\x1b[114;6u");
	await resumed;
	expect(h.draft()).toContain("User:\nNew question\n\nAssistant:\nNew answer");
});

it("keeps BTW controls alongside a compact scroll-position indicator", () => {
	const { view } = panel();
	const text = view.render(100).join("\n");
	expect(text).toMatch(/\d+[–-]\d+\/\d+/);
	expect(text).toContain("Wheel/PgUp/PgDn");
	expect(text).not.toContain("wheel scroll");
	expect(text).not.toContain("Ctrl+Home/End");
	expect(text).toContain("Enter ask · Ctrl+r latest · Ctrl+Shift+r all");
	expect(text).toContain("Esc close");
});

it("Ctrl+C returns from BTW without aborting its request or allowing a second concurrent turn", async () => {
	const thread = {
		id: "t",
		sessionId: "s",
		context: "",
		updatedAt: 0,
		turns: [],
	};
	let closed = 0,
		requests = 0,
		signal!: AbortSignal,
		finish!: () => void;
	const ask = async (_question: string, requestSignal: AbortSignal) => {
		requests++;
		signal = requestSignal;
		await new Promise<void>((resolve) => {
			finish = resolve;
		});
	};
	const makeView = () =>
		new BtwView(
			thread,
			plainTheme,
			ask,
			() => {},
			() => {
				closed++;
			},
			() => {},
		);
	const first = makeView();
	first.start("Still running");
	first.handleInput("\x03");
	expect(closed).toBe(1);
	expect(signal.aborted).toBe(false);
	const reopened = makeView();
	reopened.handleInput("Next question");
	reopened.handleInput("\r");
	expect(requests).toBe(1);
	finish();
	await flush();
	reopened.handleInput("\r");
	expect(requests).toBe(2);
	finish();
	await flush();
});

it("resumes streamed work after closing and restores a private draft after registration restarts", async () => {
	const { registerBtw } = await import("./btw.ts");
	const h = commandHarness();
	const activity = registerBtw(h.api as never, h.createRuntime as never);
	const mainBefore = JSON.stringify(
		h.ctx.sessionManager.buildSessionContext().messages,
	);
	const first = h.command().handler("Private question", h.ctx);
	await flush();
	h.component().handleInput("Private unsent draft");
	h.component().handleInput("\x03");
	await first;
	expect(activity.running()).toBe(1);
	expect(h.requests[0].signal.aborted).toBe(false);
	expect(h.draft()).toBe("Existing main draft");
	h.requests[0].resolve({
		stopReason: "stop",
		content: [{ type: "text", text: "Private answer" }],
	});
	await flush();
	expect(activity.running()).toBe(0);
	registerBtw(h.api as never, h.createRuntime as never);
	const resumed = h.command().handler("list", h.ctx);
	await flush();
	const text = h
		.component()
		.render(100)
		.join("\n")
		.replace(/\x1b_pi:[^\x07]*\x07/g, "");
	expect(text).toContain("Private answer");
	expect(text).toContain("Private unsent draft");
	h.component().handleInput("\x03");
	await resumed;
	expect(
		JSON.stringify(h.ctx.sessionManager.buildSessionContext().messages),
	).toBe(mainBefore);
});

it("shutdown disposes a late-initializing child without starting its pending prompt", async () => {
	const { registerBtw } = await import("./btw.ts");
	const h = commandHarness();
	let release!: () => void,
		disposed = false;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const factory = async (...args: Parameters<typeof h.createRuntime>) => {
		await gate;
		const child = await h.createRuntime(...args);
		child.dispose = () => {
			disposed = true;
		};
		return child;
	};
	registerBtw(h.api as never, factory as never);
	const opened = h.command().handler("Pending initialization", h.ctx);
	await flush();
	h.component().handleInput("\x03");
	await opened;
	await h.shutdown();
	release();
	await flush();
	expect(h.requests).toHaveLength(0);
	expect(disposed).toBe(true);
});

it("keeps a long side-conversation title within the native overlay width", async () => {
	const { registerBtw } = await import("./btw.ts");
	const { visibleWidth } = await import("@earendil-works/pi-tui");
	const h = commandHarness();
	registerBtw(h.api as never, h.createRuntime as never);
	const opened = h.command().handler("Long question ".repeat(10), h.ctx);
	await flush();
	h.requests[0].resolve({ stopReason: "stop", content: [] });
	await flush();
	const rows = h.component().render(35);
	h.component().handleInput("\x03");
	await opened;
	expect(rows.every((row: string) => visibleWidth(row) === 35)).toBe(true);
	expect(rows[0]).toStartWith("╭");
	expect(rows[0]).toContain("read-only");
	expect(rows.at(-1)).toEndWith("╯");
	expect(rows.slice(1, -1).every((row: string) => row.startsWith("│ ") && row.endsWith(" │"))).toBe(true);
	expect(rows.some((row: string) => row.includes("────"))).toBe(true);
});

it("reports closed-panel side work and namespaces child status without leaking prompts", async () => {
	const { registerBtw } = await import("./btw.ts");
	const h = commandHarness(); const statuses: any[] = []; let childUI: any;
	(h.ctx.ui as any).setProgramStatus = (key: string, status: unknown) => statuses.push({ key, status });
	registerBtw(h.api as never, (async (...args: any[]) => { childUI = args[4]; return h.createRuntime(args[0], args[1], args[2]); }) as never);
	const opened = h.command().handler("PRIVATE_QUESTION", h.ctx);
	await flush();
	const key = statuses[0].key;
	expect(key).toMatch(/^btw\/[a-f0-9]{24}$/);
	const spinner = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;
	expect(h.component().render(72)[0]).toMatch(spinner);
	childUI.setProgramStatus?.("permission", { state: "blocked", kind: "permission" });
	expect(h.component().render(72)[0]).not.toMatch(spinner);
	h.component().handleInput("\x03"); await opened;
	expect(statuses.map(row => [row.key, row.status?.state, row.status?.aggregate])).toEqual([
		[key, "working", false],
		[`${key}/permission`, "blocked", false],
	]);
	h.start();
	expect(statuses.slice(2)).toEqual(statuses.slice(0, 2));
	childUI.setProgramStatus?.("permission", undefined);
	h.requests[0].resolve({ stopReason: "stop", content: [{ type: "text", text: "PRIVATE_ANSWER" }] }); await flush();
	expect(statuses.at(-1)).toMatchObject({ key, status: { state: "done", aggregate: false } });
	expect(JSON.stringify(statuses)).not.toContain("PRIVATE_");
	const count = statuses.length;
	h.start();
	await h.shutdown();
	childUI.setProgramStatus?.("permission", { state: "blocked", kind: "permission" });
	expect(statuses).toHaveLength(count);
});

it("docks btw across the top half above a resizing main input dock", async () => {
	const { registerBtw } = await import("./btw.ts");
	const h = commandHarness();
	registerBtw(h.api as never, h.createRuntime as never);
	const opened = h.command().handler("new", h.ctx);
	await flush();
	const options = h.options().overlayOptions;
	expect(options.width).toBe("100%");
	expect(options.anchor).toBe("top-left");
	expect(options.nonCapturing).toBe(true);
	for (const [rows, dock] of [[40, 8], [25, 12], [18, 4]]) {
		h.tui.terminal.rows = rows;
		h.dockHeight(dock);
		expect(options.margin.bottom).toBe(dock);
		expect(options.maxHeight).toBe(Math.floor((rows - dock) / 2));
		expect(h.component().render(60).length).toBeLessThanOrEqual(Math.floor((rows - dock) / 2));
	}
	h.dockHeight(17);
	expect(options.visible(120, 18)).toBe(false);
	h.component().handleInput("\x1b");
	await opened;
});

it("switches focus without closing or losing either draft and removes its listener on close", async () => {
	const { registerBtw } = await import("./btw.ts");
	const h = commandHarness();
	registerBtw(h.api as never, h.createRuntime as never);
	const opened = h.command().handler("new", h.ctx);
	await flush();
	expect(h.focused()).toBe(true);
	h.component().handleInput("side draft");
	const toggle = [...h.listeners][0];
	expect(toggle("\x1bb")).toEqual({ consume: true });
	expect(h.focused()).toBe(false);
	h.mainDraft("new main draft");
	toggle("\x1bb");
	expect(h.focused()).toBe(true);
	expect(h.component().render(60).join("\n")).toContain("side draft");
	expect(h.component().handleMouse({ type: "press", button: "left" })).toMatchObject({ focus: true });
	h.component().handleInput("\x1b");
	await opened;
	expect(h.draft()).toBe("new main draft");
	expect(h.listeners.size).toBe(0);
});

it("routes native mouse clicks and typing between the live main editor and real btw view", async () => {
	const { Container, TuiAltScreen } = await import("@earendil-works/pi-tui");
	const { InteractiveMode } = await import(new URL(
		"./modes/interactive/interactive-mode.js",
		import.meta.resolve("@earendil-works/pi-coding-agent"),
	).href);
	const h = commandHarness();
	const terminal = { columns: 120, rows: 40, start() {}, stop() {}, write() {}, hideCursor() {}, showCursor() {} };
	const tui: any = new TuiAltScreen(terminal as never);
	tui.requestRender = () => {};
	const main = { focused: false, text: "main draft", getText() { return this.text; },
		setText(text: string) { this.text = text; },
		handleInput(key: string) { this.text += key; }, render: () => ["MAIN INPUT", "", ""], invalidate() {} };
	const editorContainer = new Container();
	editorContainer.addChild(main);
	const mode = Object.assign(Object.create(InteractiveMode.prototype), {
		ui: tui, editor: main, editorContainer, extensionDialogs: [], keybindings: {},
		widgetContainerBelow: new Container(), footerContainer: new Container(),
		extensionOverlays: new Map(), nextBlockingOverlayId: 0,
	});
	Object.assign(h.ctx.ui, mode.createExtensionUIContext());
	tui.setFocus(main);
	const { registerBtw } = await import("./btw.ts");
	registerBtw(h.api as never, h.createRuntime as never);
	const opened = h.command().handler("new", h.ctx);
	await flush();
	const paint = () => tui.compositeOverlays(Array(40).fill("MAIN CONVERSATION"), 120, 40);
	let screen = paint();
	expect(screen.slice(0, 18).join("\n")).toContain("btw");
	expect(screen[0]).not.toContain("MAIN CONVERSATION");
	expect(screen.slice(18)).toEqual(Array(22).fill("MAIN CONVERSATION"));
	const click = (x: number, y: number) => {
		tui.handleTerminalInput(`\x1b[<0;${x + 1};${y + 1}M`);
		tui.handleTerminalInput(`\x1b[<0;${x + 1};${y + 1}m`);
	};
	tui.handleTerminalInput("side draft");
	paint();
	click(5, 25);
	expect(tui.getFocusedComponent()).toBe(main);
	tui.handleTerminalInput(" plus main");
	for (const y of [1, 14]) {
		click(90, y);
		expect(tui.getFocusedComponent()).not.toBe(main);
		tui.handleTerminalInput(" side");
		click(5, 38);
		expect(tui.getFocusedComponent()).toBe(main);
	}
	screen = paint();
	expect(screen.join("\n")).toContain("side draft side side");
	expect(main.text).toBe("main draft plus main");
	tui.handleTerminalInput("\x1bb");
	tui.handleTerminalInput("\x1b");
	await opened;
	expect(main.text).toBe("main draft plus main");
	expect(tui.hasOverlay()).toBe(false);
});

it("rejects /btw while a panel is open without changing it or creating another thread", async () => {
	const { registerBtw } = await import("./btw.ts");
	const h = commandHarness();
	const notifications: string[] = [];
	h.ctx.ui.notify = (message: string) => { notifications.push(message); };
	registerBtw(h.api as never, h.createRuntime as never);
	let firstClosed = false;
	const first = h.command().handler("new", h.ctx).then(() => { firstClosed = true; });
	await flush();
	const panel = h.component();
	panel.handleInput("keep side draft");
	h.mainDraft("keep main draft");
	const entries = h.ctx.sessionManager.getEntries().length;
	for (const args of ["new", "list", "", "another question"]) {
		await h.command().handler(args, h.ctx);
		expect(firstClosed).toBe(false);
		expect(h.component()).toBe(panel);
		expect(h.listeners.size).toBe(1);
		expect(h.ctx.sessionManager.getEntries().length).toBe(entries);
	}
	expect(notifications).toHaveLength(4);
	expect(notifications.every(message => message.includes("already open"))).toBe(true);
	expect(panel.render(60).join("\n")).toContain("keep side draft");
	panel.handleInput("\x1b");
	await first;
	expect(h.draft()).toBe("keep main draft");
	expect(h.listeners.size).toBe(0);
	const reopened = h.command().handler("new", h.ctx);
	await flush();
	expect(h.component()).not.toBe(panel);
	h.component().handleInput("\x1b");
	await reopened;
});

it("renders native thinking and tool cards with persistent mouse and keyboard toggles", () => {
	const thread = { id: "native", sessionId: "s", turns: [], messages: [
		{ role: "user", content: "Native question", timestamp: 1 },
		{ role: "assistant", content: [
			{ type: "thinking", thinking: "PRIVATE_DETAIL" },
			{ type: "text", text: "Native answer" },
			{ type: "toolCall", id: "call", name: "lookup", arguments: { query: "x" } },
		], stopReason: "toolUse", timestamp: 2 },
		{ role: "toolResult", toolCallId: "call", toolName: "lookup", content: [{ type: "text", text: Array.from({length: 20}, (_, i) => `output ${i}`).join("\n") }], isError: false, timestamp: 3 },
	] };
	const view = new BtwView(thread as never, plainTheme, async () => {}, () => {}, () => {}, () => {}, () => 100);
	const shown = () => view.render(100).join("\n");
	expect(shown()).toContain("Native answer");
	expect(shown()).toContain("PRIVATE_DETAIL");
	view.handleInput("\x14");
	expect(shown()).not.toContain("PRIVATE_DETAIL");
	const thinkingRow = view.render(100).findIndex(line => line.includes("Thinking"));
	expect(thinkingRow).toBeGreaterThanOrEqual(0);
	view.handleMouse({ type: "click", button: "left", x: 3, y: thinkingRow, width: 100 } as never);
	expect(shown()).toContain("PRIVATE_DETAIL");
	view.invalidate();
	expect(shown()).toContain("PRIVATE_DETAIL");
	view.handleInput("\x0f");
	expect(shown()).toContain("output 19");
	view.invalidate();
	expect(shown()).toContain("output 19");
	view.handleInput("\x0f");
	expect(shown()).not.toContain("output 19");
});

it("keeps native card clicks across streamed updates, panel reopen and resize", () => {
	const thread = { id: "click", sessionId: "s", turns: [], messages: [
		{ role: "assistant", content: [{ type: "toolCall", id: "c", name: "lookup", arguments: { query: "x" } }], stopReason: "toolUse", timestamp: 1 },
		{ role: "toolResult", toolCallId: "c", toolName: "lookup", isError: false, content: [{ type: "text", text: Array.from({ length: 25 }, (_, i) => `result ${i}`).join("\n") }], timestamp: 2 },
	] };
	const create = () => new BtwView(thread as never, plainTheme, async () => {}, () => {}, () => {}, () => {}, () => 100);
	let view = create();
	expect(view.render(100).join("\n")).not.toContain("result 24");
	const y = view.render(100).findIndex(line => line.toLowerCase().includes("lookup"));
	expect(y).toBeGreaterThanOrEqual(0);
	view.handleMouse({ type: "click", button: "left", x: 3, y, width: 100 } as never);
	expect(view.render(100).join("\n")).toContain("result 24");
	thread.messages = JSON.parse(JSON.stringify(thread.messages));
	view.invalidate();
	expect(view.render(70).join("\n")).toContain("result 24");
	view = create();
	expect(view.render(100).join("\n")).toContain("result 24");
	view.handleInput("\x0f");
	view.handleInput("\x0f");
	expect(view.render(100).join("\n")).not.toContain("result 24");
});

it("uses normal run grouping and updates native cards from pending to finished", () => {
	const thread = { id: "group", sessionId: "s", turns: [], streaming: true, partialResults: new Map([
		["read", { content: [{ type: "text", text: "STREAMING_FILE_CONTENT" }], isError: false }],
	]), messages: [
		{ role: "user", content: "Inspect this", timestamp: 1 },
		{ role: "assistant", content: [{ type: "thinking", thinking: "Inspect file first" }, { type: "toolCall", id: "read", name: "read", arguments: { path: "file.txt" } }], stopReason: "toolUse", timestamp: 2 },
	] };
	const view = new BtwView(thread as never, plainTheme, async () => {}, () => {}, () => {}, () => {}, () => 80);
	let text = view.render(100).join("\n");
	expect(text).toContain("Reading");
	expect(text).not.toContain("Tool read: returned");
	thread.streaming = false;
	view.render(100);
	view.handleInput("\x0f");
	text = view.render(100).join("\n");
	expect(text).toContain("Inspect file first");
	expect(stripTerminalSequences(text)).toContain("Read(file.txt)");
	thread.messages = [...thread.messages, { role: "toolResult", toolCallId: "read", toolName: "read", isError: false, content: [{ type: "text", text: "FINISHED_FILE_CONTENT" }], timestamp: 3 } as never];
	thread.partialResults.clear();
	expect(view.render(100).join("\n")).toContain("FINISHED_FILE_CONTENT");
});

it("honours remapped normal-chat toggles instead of hard-coding Ctrl+T", async () => {
	const { KeybindingsManager } = await import(new URL("./core/keybindings.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href);
	const thread = { id: "keys", sessionId: "s", turns: [], messages: [
		{ role: "assistant", content: [{ type: "thinking", thinking: "REMAPPED_THINKING" }], stopReason: "stop", timestamp: 1 },
	] };
	const view = new BtwView(thread as never, plainTheme, async () => {}, () => {}, () => {}, () => {}, () => 40, undefined, {
		keys: new KeybindingsManager({ "app.thinking.toggle": "ctrl+y" }),
	});
	expect(view.render(80).join("\n")).toContain("REMAPPED_THINKING");
	view.handleInput("\x14");
	expect(view.render(80).join("\n")).toContain("REMAPPED_THINKING");
	view.handleInput("\x19");
	expect(view.render(80).join("\n")).not.toContain("REMAPPED_THINKING");
});
