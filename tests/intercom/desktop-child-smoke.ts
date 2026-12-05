// Explicit host check: bun tests/intercom/desktop-child-smoke.ts. Never touch a running user's Rex server.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { registerDesktopChildren } from "../../packages/extensions/pi-custom/src/intercom/desktop-child.ts";

const dir = await mkdtemp(join(tmpdir(), "pi-child-smoke-")), socket = `unix://${dir}/rex.sock`;
const env = {...process.env}; delete env.REX_BLOCK; delete env.REX_SESSION; env.REX_SERVER = socket; env.XDG_RUNTIME_DIR = dir;
await writeFile(join(dir, "init.lua"), "");
const server = Bun.spawn(["rex", "server", "run", "--listen", socket, "--state-dir", dir, "--restore=false", "--config", join(dir, "init.lua")], {env, stdout: "ignore", stderr: "ignore"});
async function cli(args: string[], pinned = true) {
	const process = Bun.spawn(["rex", "--autostart=false", ...(pinned ? ["-S", socket] : []), ...args], {env, stdout: "pipe", stderr: "ignore"});
	const text = await new Response(process.stdout).text();
	if (await process.exited !== 0) throw new Error(`Private Rex ${args[0]} failed`);
	return text;
}
async function until(stage: string, check: () => Promise<boolean>) {
	const end = performance.now() + 20_000;
	do { if (await check()) return; await delay(100); } while (performance.now() < end);
	throw new Error(`Timed out waiting for ${stage} on private Rex`);
}
try {
	await until("server", () => cli(["api", "call", "server.status"]).then(() => true, () => false));
	const session = JSON.parse(await cli(["new", "--cwd", dir, "--json", "--shell=none", "--", "sleep", "90"]));
	assert.match(session.session_id, /^session:/); assert.equal(session.initial_windows[0].block_ids.length, 1);
	env.REX_BLOCK = process.env.REX_BLOCK = session.initial_windows[0].block_ids[0];
	env.REX_SESSION = session.session_id;
	Object.assign(process.env, {REX_SESSION: session.session_id, REX_SERVER: socket, XDG_RUNTIME_DIR: dir});
	const loc = JSON.parse(await cli(["whoami", "--json"], false));
	assert.equal(loc.instance_id, JSON.parse(await cli(["api", "call", "server.status"])).instance_id);
	assert.equal(loc.block_id, env.REX_BLOCK, "private server must resolve the test parent");
	const handlers = new Map<string, Function>(), entries: any[] = [], parent = randomUUID();
	let latest = "";
	const ctx = {mode: "tui", hasUI: true, cwd: dir, sessionManager: {getSessionId: () => parent, getEntries: () => entries}, ui: {notify(text: string) { latest = text; }}};
	const attach = () => registerDesktopChildren({registerCommand: (name: string, c: any) => handlers.set(name, c.handler), on: (name: string, fn: Function) => handlers.set(name, fn), appendEntry: (customType: string, data: unknown) => entries.push({type: "custom", customType, data})} as never);
	attach();
	await handlers.get("child-open")!("", ctx);
	assert.equal(entries.length, 1, "command must record the split response");
	const {block, child} = entries[0].data;
	assert.notEqual(block, env.REX_BLOCK); assert.match(child, /^[0-9a-f-]{36}$/);
	const target = ["-s", session.session_id, "-b", block];
	attach(); // Fresh parent extension instance restores launch receipts before reconciling.
	await handlers.get("child-list")!("", ctx); assert.ok(latest.includes(child) && latest.includes(block));
	// Capture only our new pane; do not print terminal contents or send any model input.
	await until("Pi editor", async () => /(?:context|tokens|Auto Mode|Thinking|shift\+tab|\/help|gpt-6)/i.test(await cli(["capture", ...target])));
	assert.equal(await handlers.get("before_agent_start")!({}, ctx), undefined);
	await cli(["send", ...target, "/quit"]); await cli(["send-key", ...target, "Enter"]);
	let notice: any;
	await until("closure notice", async () => Boolean(notice = await handlers.get("before_agent_start")!({}, ctx)));
	assert.match(notice.message.content, /worker_pane_closed/); assert.equal(notice.message.display, false);
	assert.equal(await handlers.get("tool_result")!({content: []}, ctx), undefined);
	attach(); assert.equal(await handlers.get("before_agent_start")!({}, ctx), undefined);
	await handlers.get("child-list")!("", ctx); assert.equal(latest, "No recorded local child panes.");
	console.log("Ordinary Pi opened on private Rex, /quit closed only its block, one passive closure notice.");
} finally {
	server.kill(); await server.exited; await rm(dir, {recursive: true, force: true});
}
