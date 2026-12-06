// Explicit host check: bun tests/intercom/desktop-child-smoke.ts. Never touch a running user's Rex server.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { IntercomClient } from "../../packages/extensions/pi-custom/src/intercom/broker/client.ts";
import { registerIntercomTool } from "../../packages/extensions/pi-custom/src/intercom/tool.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { registerDesktopChildren } from "../../packages/extensions/pi-custom/src/intercom/desktop-child.ts";

const dir = await mkdtemp(join(tmpdir(), "pi-child-smoke-")), socket = `unix://${dir}/rex.sock`;
const env = {...process.env}; delete env.REX_BLOCK; delete env.REX_SESSION; env.REX_SERVER = socket; env.XDG_RUNTIME_DIR = dir;
const parent = randomUUID(), bin = join(dir, "bin"), agentDir = join(dir, "agent"), root = resolve(import.meta.dir, "../../packages/extensions/pi-custom/src/intercom");
await mkdir(bin); await mkdir(join(agentDir, "intercom"), {recursive: true});
Object.assign(env, {HOME: dir, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: join(dir, "sessions"), FIXTURE_PARENT: parent, PATH: `${bin}:${env.PATH}`});
delete env.PI_INTERCOM_STABLE_ID;
process.env.PI_CODING_AGENT_DIR = agentDir;
await writeFile(join(agentDir, "intercom/config.json"), JSON.stringify({enabled: true, claude: {enabled: false}, confirmSend: false, inboundTrigger: "always", brokerCommand: process.execPath}));
const cliJs = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "cli.js");
const args = [process.execPath, cliJs, "--no-extensions", "-e", join(root, "index.ts"), "-e", join(import.meta.dir, "desktop-child-provider.ts"), "--model", "lifecycle-fixture/fixture"];
await writeFile(join(bin, "pi"), `#!/usr/bin/env sh\nexec ${args.map(a => "'" + a.replaceAll("'", "'\\''") + "'").join(" ")} "$@"\n`, {mode: 0o700});
const broker = Bun.spawn([process.execPath, join(root, "broker/broker.ts")], {env, stdout: "ignore", stderr: "ignore"});
const client = new IntercomClient();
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
	await client.connect({cwd: dir, model: "fixture", name: "parent", pid: process.pid, startedAt: Date.now(), lastActivity: Date.now()}, parent);
	const handlers = new Map<string, Function>(), entries: any[] = [], commands = new Map<string, Function>();
	const ctx = {mode: "tui", hasUI: true, cwd: dir, sessionManager: {getSessionId: () => parent, getEntries: () => entries}, ui: {notify() {}}};
	const pi = {registerCommand: (name: string, c: any) => commands.set(name, c.handler), registerFlag() {}, registerTool: (spec: any) => handlers.set(spec.name, spec.execute), on: (name: string, fn: Function) => handlers.set(name, fn), appendEntry: (customType: string, data: unknown) => entries.push({type: "custom", customType, data})};
	const runtime = {livePeers: () => client.listSessions(), sendStop: (p: any, attachment: any) => client.send(p.id, {pinnedEpoch: p.endpointEpoch, text: "", attachments: [attachment]})};
	const desktop = registerDesktopChildren(pi as never, () => runtime as never);
	registerIntercomTool(pi as never, () => runtime as never, () => [], desktop);
	assert.equal(commands.has("child-open"), false);
	const tool = (params: object) => handlers.get("intercom")!("test", params, undefined, undefined, ctx);
	const list = async () => JSON.parse(await cli(["api", "call", "-s", session.session_id, "session.list_blocks"])).blocks.map((b: any) => b.block_id);
	let reports = 0; client.on("message", (_from, msg) => { if (msg.content.text.includes("Fixture result")) reports++; });
	for (const action of ["stop", "auto", "inspected"]) {
		const result = await tool({action: "spawn"});
		assert.equal(result.details.error, undefined, `spawn: ${result.content[0].text}`);
		const {block, child} = entries.at(-1).data; assert.notEqual(block, env.REX_BLOCK);
		assert.equal((await tool({action: "stop", to: parent})).details.error, true);
		assert.ok((await list()).includes(block));
		if (action === "stop") {
			assert.equal((await client.send(child, {text: "EXERCISE_ACTIVE_STOP"})).delivered, true);
			await until("active tool", () => access(join(dir, "busy")).then(() => true, () => false));
			const stopped = await tool({action: "stop", to: child}); assert.match(stopped.content[0].text, /Verified/);
		} else {
			if (action === "inspected") await cli(["focus", "-s", session.session_id, block]);
			assert.equal((await client.send(child, {text: "Return the local fixture result."})).delivered, true);
			if (action === "inspected") {
				await until("persisted focus veto", async () => {
					const sessions = join(dir, "sessions"), file = (await readdir(sessions, {recursive: true})).find(f => f.endsWith(`${child}.jsonl`));
					return !!file && (await readFile(join(sessions, file), "utf8")).includes("The worker is focused or Rex focus is unknown");
				});
				assert.ok((await list()).includes(block));
				assert.match((await tool({action: "stop", to: child})).content[0].text, /Verified/);
			}
		}
		await until(`${action} closure`, async () => !(await list()).includes(block));
		assert.deepEqual(await list(), [env.REX_BLOCK]);
		const notice = await handlers.get("before_agent_start")!({}, ctx);
		assert.match(notice.message.content, /worker_pane_closed/); assert.equal(notice.message.display, false);
		assert.equal(await handlers.get("tool_result")!({content: []}, ctx), undefined);
	}
	assert.equal(reports, 2); console.log("Private Rex: tool spawn, parent stop, delivered completion, automatic exit and passive notices passed. No external inference.");
} finally {
	await client.disconnect(); server.kill(); broker.kill(); await Promise.all([server.exited, broker.exited]); await rm(dir, {recursive: true, force: true});
}
