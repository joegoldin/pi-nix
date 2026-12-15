// Run with PI_TERMINAL_HOST pointing to a built host; the extension alone does not provide one.
import { test, expect } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerBackgroundTasks } from "../packages/extensions/pi-custom/src/tools/bg.ts";
import terminal from "../packages/extensions/pi-terminal/src/index.ts";

test.skipIf(!process.env.PI_TERMINAL_HOST)("bg_run exposes a live read-only PTY, final screen, clean log and cancellation", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-terminal-"));
	const tools = new Map(), commands = new Map(), listeners = new Map();
	let receipt = Promise.withResolvers<any>();
	const pi = {
		events: new EventEmitter(), registerTool(t: any) { tools.set(t.name, t); },
		registerCommand(n: string, c: any) { commands.set(n, c); },
		registerMessageRenderer() {}, on(n: string, f: Function) { listeners.set(n, f); },
		sendMessage(m: any) { receipt.resolve(m.details); },
	};
	const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s };
	let inspect: (panel: any) => Promise<void>;
	const ctx = { cwd, mode: "tui", hasUI: true, sessionManager: { getSessionId: () => "session" }, ui: {
		setStatus() {}, setWidget() {}, notify(message: string) { throw new Error(message); },
		async custom(factory: Function) {
			const panel = factory({ terminal: { rows: 16 }, requestRender() {} }, theme, {}, () => {});
			await inspect(panel);
		},
	} };
	const call = async (name: string, args: object) => tools.get(name).execute("call", args, undefined, undefined, ctx);
	const run = async (command: string) => (await call("bg_run", { command, name: "Terminal fixture" })).details.task.id;
	terminal(pi as never);
	registerBackgroundTasks(pi as never);
	try {
		listeners.get("session_start")({}, ctx);
		const id = await run(`sh -c 'test -t 1 && test -t 2 && ! test -t 0 || exit 2; seq 1 60; printf "old\\r\\033[32mready\\033[0m"; while [ ! -f go ]; do sleep 0.05; done; printf "\\rfinal\\n"; exit 7'`);
		inspect = async panel => {
			const render = () => panel.render(85).slice(4).join("\n");
			for (let i = 0; i < 100 && !render().includes("ready"); i++) await Bun.sleep(20);
			expect(render()).toContain("ready");
			expect(render()).not.toContain("old");
			expect(render()).toContain("\x1b[");
			panel.handleInput("\x1b[H");
			const frozen = render();
			await writeFile(join(cwd, "go"), "");
			expect((await receipt.promise).exitCode).toBe(7);
			expect(render()).toBe(frozen);
			panel.handleInput("\x1b[F");
			expect(render()).toContain("final");
		};
		await commands.get("logs").handler(id, ctx);
		const log = (await call("bg_logs", { taskId: id })).content[0].text;
		expect(log).toContain("ready\nfinal");
		expect(log).not.toContain("\x1b");
		receipt = Promise.withResolvers();
		await call("bg_kill", { taskId: await run("sleep 30") });
		expect((await receipt.promise).status).toBe("killed");
	} finally {
		await listeners.get("session_shutdown")();
		await rm(cwd, { recursive: true, force: true });
	}
});
