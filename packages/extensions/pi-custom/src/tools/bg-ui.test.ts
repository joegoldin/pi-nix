import { expect, test } from "bun:test";
import { getKeybindings, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { jobsPanel, taskNotification, taskPanel, taskRows, taskWidget } from "./bg-ui.ts";
import { buildCard } from "../ui/tools.ts";
import { DEFAULTS } from "../ui/config.ts";
import type { TaskSnapshot } from "./bg-format.ts";
const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s, italic: (s: string) => s };
const task: TaskSnapshot = { id: "b123", name: "Run tests", command: "bun test", status: "failed", error: "assertion failed", startTime: 0, endTime: 1000, outputPath: ".pi/tasks/test.log" };

test("notifications use bounded custom cards and preserve failure details", () => {
  const card = taskNotification(task, theme, true);
  for (const width of [12, 40, 80]) {
    const rows = card.render(width);
    expect(rows.every(row => visibleWidth(row) <= width)).toBe(true);
    expect(rows.join("\n")).toContain("Background");
  }
  expect(card.render(80).join("\n")).toContain("assertion failed");
});

test("background tools show human names and summaries rather than argument dumps", () => {
  for (const toolName of ["bg_run", "bg_status", "bg_logs", "bg_kill"]) {
    const card = buildCard({ toolName, args: {}, cwd: "/tmp", isPartial: false, isError: false, result: { details: { task }, content: [{ type: "text", text: "output" }] } }, { theme, config: DEFAULTS, highlight: s => [s], languageOf: () => undefined });
    expect(card.target).toBe("Run tests");
    expect(card.summary).toContain("Failed");
  }
});

test("job and log panels are framed, scrollable, resize-safe and dismissible", () => {
  let closed = false;
  let height = 12;
  const panel = taskPanel("Background tasks", Array.from({ length: 40 }, (_, i) => `line ${i}`), ["× Failed · exit 1 · Snapshot"], theme, { height: () => height, repaint() {} }, () => { closed = true; });
  const first = panel.render(40);
  expect(first[0]).toContain("╭");
  expect(first.at(-1)).toContain("╯");
  expect(first.every(row => visibleWidth(row) === 40)).toBe(true);
  expect(first.join("\n")).toContain("line 39");
  expect(first.join("\n")).toContain("Scroll");
  expect(panel.handleMouse({ type: "wheel", wheelDelta: -5 } as never)?.handled).toBe(true);
  expect(panel.render(40).join("\n")).not.toContain("line 39");
  expect(panel.render(40).join("\n")).toContain("× Failed · exit 1 · Snapshot");
  panel.handleInput("\x1b[F");
  expect(panel.render(40).join("\n")).toContain("line 39");
  height = 8;
  expect(panel.render(40).length).toBeLessThanOrEqual(8);
  panel.handleInput("\x1b[H");
  expect(panel.render(40).join("\n")).toContain("line 0");
  panel.handleInput("\x1b");
  expect(closed).toBe(true);
  expect(stripTerminalSequences(taskRows([task], theme).join("\n"))).toContain("assertion failed");
});


test("job panels display and honor the configured cancel key", () => {
  const kb = getKeybindings();
  const previous = kb.getUserBindings();
  try {
    kb.setUserBindings({ ...previous, "tui.select.cancel": "x" });
    let closed = false;
    const panel = taskPanel("Jobs", ["running"], [], theme, { height: () => 12, repaint() {} }, () => { closed = true; });
    expect(panel.render(40).join("\n")).toContain("x Close");
    panel.handleInput("\x1b");
    expect(closed).toBe(true);
    closed = false;
    panel.handleInput("x");
    expect(closed).toBe(true);
  } finally {
    kb.setUserBindings(previous);
  }
});

test("a completed process is not a green verified check", () => {
  const slots = new Set<string>();
  const palette = { ...theme, fg: (slot: string, value: string) => { slots.add(slot); return value; } };
  const result = taskNotification({ ...task, status: "completed", exitCode: 0, error: undefined }, palette, false).render(80).join("\n");
  expect(result).toContain("Completed");
  expect(slots.has("success")).toBe(false);
});

test("collapsed background notifications show actual exit outcomes", () => {
 const failed = taskNotification({ ...task, exitCode: 7 }, theme, false).render(100).join("\n");
 expect(failed).toContain("Failed · exit 7");
 const stopped = taskNotification({ ...task, status: "killed", error: undefined, signal: "SIGTERM" }, theme, false).render(100).join("\n");
 expect(stopped).toContain("Killed (SIGTERM)");
});


test("jobs widget is compact, click-expandable and follows Ctrl+O without reviving old failures", () => {
  let full = false;
  let redraws = 0;
  const tasks = [task, { ...task, id: "b456", name: "Build", status: "running" as const, error: undefined }];
  const seen = new Set([task.id]);
  const widget = taskWidget(() => tasks, seen, theme, () => full, () => { redraws++; });
  expect(widget.render(80)).toHaveLength(1);
  expect(widget.render(80).join("\n")).toContain("1 running");
  expect(widget.render(80).join("\n")).not.toContain("Failed");
  widget.handleMouse({ type: "click", button: "left", y: 0 } as never);
  expect(widget.render(80).join("\n")).toContain("Build");
  widget.handleMouse({ type: "click", button: "left", y: 0 } as never);
  expect(widget.render(80)).toHaveLength(1);
  full = true;
  expect(widget.render(80).join("\n")).toContain("Run tests");
  expect(widget.render(80).join("\n")).toContain("Failed");
  for (const width of [8, 24, 80]) expect(widget.render(width).every(row => visibleWidth(row) <= width)).toBe(true);
  full = false;
  expect(widget.render(80)).toHaveLength(1);
  expect(redraws).toBe(2);
});

test("a failed job receipt names the job and exit once; selecting it reads the actual output file", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { registerBackgroundTasks } = await import("./bg.ts");
  const cwd = await mkdtemp(join(tmpdir(), "pi jobs #"));
  const tools = new Map(), commands = new Map(), listeners = new Map();
  const receipt = Promise.withResolvers<TaskSnapshot>();
  const panels: string[] = [];
  let widget: ReturnType<typeof taskWidget>;
  let lists = 0;
  const ctx = { cwd, mode: "tui", hasUI: true, sessionManager: { getSessionId: () => "session" }, ui: {
    getToolsExpanded: () => true, setStatus() {},
    setWidget(_key: string, factory?: Function) { if (factory) widget = factory({ requestRender() {} }, theme); },
    custom: async (factory: Function, options: any) => {
      expect(options.overlayOptions.modalInput).toBe(true);
      let choice: string | undefined;
      const panel = factory({ terminal: { rows: 30 }, requestRender() {} }, theme, {}, (id?: string) => { choice = id; });
      const rows = stripTerminalSequences(panel.render(96).join("\n"));
      panels.push(rows);
      if (rows.startsWith("╭─ Jobs")) panel.handleInput(++lists <= 2 ? "\r" : "\x1b");
      else panel.handleInput(lists === 1 ? "\r" : "\x1b");
      return choice;
    },
    notify(message: string) { throw new Error(message); },
  } };
  registerBackgroundTasks({ registerTool(t: any) { tools.set(t.name, t); }, registerCommand(n: string, c: any) { commands.set(n, c); },
    registerMessageRenderer() {}, on(n: string, f: Function) { listeners.set(n, f); }, sendMessage(m: any) { receipt.resolve(m.details); },
  } as never);
  try {
    listeners.get("session_start")({}, ctx);
    await tools.get("bg_run").execute("call", { name: "Test browser Pi toolchain", command: "printf 'browser fixture missing\\n'; exit 1", triggerOnCompletion: false }, undefined, undefined, ctx);
    const t = await receipt.promise;
    const rendered = stripTerminalSequences(taskNotification(t, theme, false).render(80).join("\n"));
    expect(rendered.match(/Test browser Pi toolchain/g)).toHaveLength(1);
    expect(rendered.match(/exit 1/ig)).toHaveLength(1);
    expect(rendered).toContain(`/logs ${t.id}`);
    expect(rendered).not.toContain(".pi/tasks");
    await commands.get("jobs").handler("", ctx);
    expect(panels[0]).toContain(`Test browser Pi toolchain · × Failed · exit 1 · ${t.id}`);
    expect(panels[1]).toContain("Logs · Test browser Pi toolchain");
    expect(panels[1]).toContain("× Failed · exit 1 · Snapshot");
    expect(panels[1]).toContain("$ printf 'browser fixture missing\\n'; exit 1");
    expect(panels[1].match(/browser fixture missing/g)).toHaveLength(2);
    expect(panels[1]).toContain("Back");
    expect(panels[2]).toBe(panels[0]);
    await commands.get("logs").handler(t.id, ctx);
    expect(panels[4]).toContain("Esc Close");
    expect(panels[4]).toContain("$ printf 'browser fixture missing\\n'; exit 1");
    expect(widget!.render(96).join("\n")).toContain(t.id);
    widget!.handleMouse({ type: "click", button: "left", y: 1 } as never);
    expect(panels[5]).toBe(panels[4]);
    expect(widget!.render(96).join("\n")).toContain(t.id);
  } finally { await listeners.get("session_shutdown")(); await rm(cwd, { recursive: true, force: true }); }
});

test("/jobs keeps the oldest log after the live task cache fills", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { EventEmitter } = await import("node:events");
  const { registerBackgroundTasks } = await import("./bg.ts");
  const cwd = await mkdtemp(join(tmpdir(), "pi-history-"));
  const tools = new Map(), commands = new Map();
  let receipt = Promise.withResolvers<void>();
  let log = "";
  const ctx = { cwd, mode: "print", hasUI: true, sessionManager: { getSessionId: () => "history" }, ui: {
    select(_title: string, labels: string[]) {
      expect(labels).toHaveLength(101);
      expect(labels[0]).toStartWith("Job 100 · Completed");
      expect(labels.at(-1)).toStartWith("Job 0 · Completed");
      return labels.at(-1);
    },
    notify(message: string) { log = message; },
  } };
  registerBackgroundTasks({ registerTool(t: any) { tools.set(t.name, t); }, registerCommand(n: string, c: any) { commands.set(n, c); },
    registerMessageRenderer() {}, on() {}, sendMessage() { receipt.resolve(); },
    events: { emit(name: string, event: any) {
      if (name !== "pi-custom:background-terminal") return;
      event.provide(({ append, command }: any) => {
        const child = new EventEmitter();
        append(Buffer.from(command));
        queueMicrotask(() => child.emit("close", 0, null));
        return { child };
      });
    } },
  } as never);
  try {
    for (let i = 0; i <= 100; i++) {
      receipt = Promise.withResolvers<void>();
      await tools.get("bg_run").execute("call", { name: `Job ${i}`, command: `output ${i}` }, undefined, undefined, ctx);
      await receipt.promise;
    }
    await commands.get("jobs").handler("", ctx);
    expect(log).toContain("output 0");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("expanded dock rows inspect the displayed job, without changing expansion", () => {
  const inspected: string[] = [];
  const widget = taskWidget(() => [task, { ...task, id: "b456" }], new Set(), theme, () => true, () => {}, id => inspected.push(id));
  widget.render(50);
  widget.handleMouse({ type: "click", button: "left", y: 2 } as never);
  expect(inspected).toEqual([task.id]);
});


test("Ctrl+O pins running jobs and limits the dock to five newest-first rows", () => {
  const tasks = Array.from({ length: 34 }, (_, i) => ({ ...task, id: `b${i}`, name: `Job ${i}` }));
  tasks[0]!.status = "running";
  let browsed = 0;
  const widget = taskWidget(() => tasks, new Set(tasks.map(t => t.id)), theme, () => true, () => {}, undefined, () => browsed++);
  const rows = widget.render(80);
  expect(rows).toHaveLength(7);
  expect(rows[0]).toContain("1 running · 33 failed");
  expect(rows.slice(1, 6).map(row => row.split(" · ").at(-1))).toEqual(["b0", "b33", "b32", "b31", "b30"]);
  expect(rows[6]).toContain("+29 more · /jobs");
  widget.handleMouse({ type: "click", button: "left", y: 6 } as never);
  expect(browsed).toBe(1);
});

test("the overflow row opens all jobs without collapsing the dock", () => {
  let browsed = 0;
  const tasks = Array.from({length: 7}, (_, i) => ({ ...task, id: `b${i}` }));
  const widget = taskWidget(() => tasks, new Set(), theme, () => false, () => {}, undefined, () => browsed++);
  widget.render(80);
  widget.handleMouse({ type: "click", button: "left", y: 0 } as never);
  expect(widget.render(80).at(-1)).toContain("+2 more");
  widget.handleMouse({ type: "click", button: "left", y: 6 } as never);
  expect(browsed).toBe(1);
  expect(widget.render(80).at(-1)).toContain("+2 more");
});

test("the job picker restores selection by id and opens a clicked row", () => {
  const jobs = [task, { ...task, id: "b2", status: "running" as const }];
  let choice: string | undefined;
  const panel = jobsPanel(jobs, "b2", theme, { height: () => 20, repaint() {} }, id => { choice = id; });
  expect(panel.render(80).join("\n")).toContain("→ Run tests · ↻ Running · b2");
  panel.handleInput("\r");
  expect(choice).toBe("b2");
  panel.handleMouse({ type: "click", button: "left", y: 1 } as never);
  expect(choice).toBe(task.id);
});

test("fullscreen mouse wheel scrolls the log overlay and Escape restores focus", async () => {
  const { TuiAltScreen } = await import("@earendil-works/pi-tui");
  const term = { columns: 90, rows: 20, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
  const ui = new TuiAltScreen(term as never);
  ui.requestRender = () => {};
  const main = { render: () => ["draft"], invalidate() {} };
  ui.setFocus(main);
  const panel = taskPanel("Logs · Build", Array.from({length: 50}, (_, i) => `output ${i}`), ["↻ Running · Snapshot"], theme,
    { height: () => term.rows, repaint() {} }, () => handle.hide());
  const handle = ui.showOverlay(panel, { width: "90%", anchor: "center" });
  const paint = () => (ui as any).compositeOverlays(Array(term.rows).fill(""), term.columns, term.rows).join("\n");
  expect(paint()).toContain("output 49");
  (ui as any).handleTerminalInput("\x1b[<64;40;10M");
  expect(paint()).not.toContain("output 49");
  expect(paint()).toContain("↻ Running · Snapshot");
  (ui as any).handleTerminalInput("\x1b");
  expect(ui.getFocusedComponent()).toBe(main);
});

test("terminal freezes scrollback, follows again at End, and shows the final frame", () => {
  let rows = Array.from({length: 60}, (_, i) => `row ${i}`);
  let running = true;
  const panel = taskPanel("Terminal", [], [""], theme, { height: () => 15, repaint() {} }, () => {}, undefined, {
    read: () => rows, status: () => running ? "Running" : "Completed", running: () => running, error: () => undefined,
  });
  const render = () => panel.render(80).join("\n");
  expect(render()).toContain("row 59");
  panel.handleInput("\x1b[H");
  rows = [...rows.slice(10), "new output"];
  expect(render()).toContain("Paused");
  expect(render()).toContain("row 0");
  panel.handleInput("\x1b[F");
  expect(render()).toContain("new output");
  running = false;
  rows = ["done"];
  expect(render()).toContain("Completed · Finished");
  expect(render()).toContain("done");
});
