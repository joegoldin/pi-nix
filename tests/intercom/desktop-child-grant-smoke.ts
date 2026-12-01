// Explicit host check: bun tests/intercom/desktop-child-grant-smoke.ts. The
// launch-grant half of desktop-child-smoke.ts, on the same private Rex server
// and fixture provider: a parent with a real intercom runtime records a grant,
// spawns its worker through `rex split` under it, and signs the brief. Never
// touches a running user's Rex server.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { parseConfig } from "../../packages/extensions/pi-custom/src/intercom/config.ts";
import { registerDesktopChildren } from "../../packages/extensions/pi-custom/src/intercom/desktop-child.ts";
import { Intercom } from "../../packages/extensions/pi-custom/src/intercom/runtime.ts";
import { registerIntercomTool } from "../../packages/extensions/pi-custom/src/intercom/tool.ts";

const dir = await mkdtemp(join(tmpdir(), "pi-grant-smoke-")), socket = `unix://${dir}/rex.sock`;
const env = {...process.env}; delete env.REX_BLOCK; delete env.REX_SESSION; env.REX_SERVER = socket; env.XDG_RUNTIME_DIR = dir;
const parent = randomUUID(), bin = join(dir, "bin"), agentDir = join(dir, "agent"), sessions = join(dir, "sessions"), work = join(dir, "a");
const root = resolve(import.meta.dir, "../../packages/extensions/pi-custom/src/intercom");
await mkdir(bin); await mkdir(work); await mkdir(join(agentDir, "intercom"), {recursive: true});
Object.assign(env, {HOME: dir, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: sessions, FIXTURE_PARENT: parent, PATH: `${bin}:${env.PATH}`});
delete env.PI_INTERCOM_STABLE_ID;
process.env.PI_CODING_AGENT_DIR = agentDir;
const config = {enabled: true, claude: {enabled: false}, confirmSend: false, inboundTrigger: "always", brokerCommand: process.execPath};
await writeFile(join(agentDir, "intercom/config.json"), JSON.stringify(config));
const cliJs = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "cli.js");
const args = [process.execPath, cliJs, "--no-extensions", "-e", join(root, "index.ts"), "-e", join(import.meta.dir, "desktop-child-provider.ts"), "--model", "lifecycle-fixture/fixture"];
await writeFile(join(bin, "pi"), `#!/usr/bin/env sh\nexec ${args.map(a => "'" + a.replaceAll("'", "'\\''") + "'").join(" ")} "$@"\n`, {mode: 0o700});
const broker = Bun.spawn([process.execPath, join(root, "broker/broker.ts")], {env, stdout: "ignore", stderr: "ignore"});
await writeFile(join(dir, "init.lua"), "");
const server = Bun.spawn(["rex", "server", "run", "--listen", socket, "--state-dir", dir, "--restore=false", "--config", join(dir, "init.lua")], {env, stdout: "ignore", stderr: "ignore"});
async function cli(args: string[], pinned = true) {
	const child = Bun.spawn(["rex", "--autostart=false", ...(pinned ? ["-S", socket] : []), ...args], {env, stdout: "pipe", stderr: "ignore"});
	const text = await new Response(child.stdout).text();
	if (await child.exited !== 0) throw new Error(`Private Rex ${args[0]} failed`);
	return text;
}
async function until(stage: string, check: () => Promise<boolean>) {
	const end = performance.now() + 20_000;
	do { if (await check()) return; await delay(100); } while (performance.now() < end);
	throw new Error(`Timed out waiting for ${stage} on private Rex`);
}
async function transcript(child: string) {
	const file = (await readdir(sessions, {recursive: true}).catch(() => [] as string[])).find(f => f.endsWith(`${child}.jsonl`));
	return file ? readFile(join(sessions, file), "utf8") : "";
}
let runtime: Intercom | undefined;
try {
	await until("server", () => cli(["api", "call", "server.status"]).then(() => true, () => false));
	const session = JSON.parse(await cli(["new", "--cwd", dir, "--json", "--shell=none", "--", "sleep", "90"]));
	env.REX_BLOCK = process.env.REX_BLOCK = session.initial_windows[0].block_ids[0];
	Object.assign(process.env, {REX_SESSION: session.session_id, REX_SERVER: socket, XDG_RUNTIME_DIR: dir});

	const handlers = new Map<string, Function>(), entries: any[] = [], notices: string[] = [];
	const pi = {
		registerCommand() {}, registerFlag() {}, getFlag: () => undefined, getSessionName: () => "parent",
		registerTool: (spec: any) => handlers.set(spec.name, spec.execute), on: (name: string, fn: Function) => handlers.set(name, fn),
		appendEntry: (customType: string, data: unknown) => entries.push({type: "custom", customType, data}),
		sendMessage: (message: {content: string}) => notices.push(message.content), sendUserMessage() {},
		events: {on: () => () => {}, emit() {}},
	};
	const ctx = {
		mode: "tui", hasUI: true, cwd: dir, model: {id: "fixture"}, signal: undefined,
		sessionManager: {getSessionId: () => parent, getEntries: () => entries, getBranch: () => [], getSessionFile: () => undefined},
		isIdle: () => true, hasPendingMessages: () => false, getContextUsage: () => undefined,
		ui: {notify() {}, confirm: async () => false},
	};
	runtime = new Intercom(pi as never, parseConfig(config));
	runtime.start(ctx as never);
	await runtime.connect();
	const desktop = registerDesktopChildren(pi as never, () => runtime!);
	registerIntercomTool(pi as never, () => runtime!, () => [], desktop);
	const tool = (params: object) => handlers.get("intercom")!("test", params, undefined, undefined, ctx);

	const unknown = await tool({action: "spawn", grant: randomUUID()});
	assert.match(unknown.content[0].text, /holds no launch grant/);
	const granted = await tool({action: "grant", message: "Read-only review of a", paths: [work], access: "read-only"});
	const grant = granted.details.grant.id;
	const spawned = await tool({action: "spawn", grant});
	assert.equal(spawned.details.error, undefined, `spawn: ${spawned.content[0].text}`);
	assert.match(spawned.content[0].text, new RegExp(`under launch grant ${grant}, which it claimed`));
	const {child, block} = entries.at(-1).data;
	assert.ok(notices.some(n => n.includes(`was claimed by session ${child}`)), "the parent learns the spawned child's id from its claim");
	assert.match((await tool({action: "spawn", grant})).content[0].text, /already claimed/);

	const sent = await tool({action: "send", to: child, grant, paths: [work], message: "Return the local fixture result."});
	assert.equal(sent.details.delivered, true, sent.content[0].text);
	// Pi writes the session file once a turn runs, so the binding notice is checked here too.
	await until("verified brief in the worker's transcript", async () => (await transcript(child)).includes("Delegation check: verified follow-up from your launching parent"));
	assert.match(await transcript(child), new RegExp(`launched under grant ${grant} by parent session ${parent}`));
	await until("worker completion", async () => notices.some(n => n.includes("Fixture result")));
	await until("worker exit and block closure", async () => !JSON.parse(await cli(["api", "call", "-s", session.session_id, "session.list_blocks"])).blocks.some((b: any) => b.block_id === block));
	console.log("Private Rex: spawn under a launch grant, claim, signed brief verified in the worker, completion and exit passed. No external inference.");
} finally {
	await runtime?.shutdown(); server.kill(); broker.kill(); await Promise.all([server.exited, broker.exited]); await rm(dir, {recursive: true, force: true});
}
