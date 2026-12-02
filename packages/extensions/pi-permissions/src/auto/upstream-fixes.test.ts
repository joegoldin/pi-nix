import { expect, test } from "bun:test";
import { deterministicHardDeny } from "./hard-deny.ts";
import {
	classifyInStages,
	buildClassifierActionMessage,
} from "./classifier.ts";

test("system-wide deletion protection includes macOS user roots and find traversal options", () => {
	for (const command of [
		"rm -rf /Users",
		"rm -rf /Users/another-user",
		"find -H /etc -delete",
		"find -L /etc -delete",
		"find -H -L /etc -delete",
		"find -P /Users -delete",
	]) {
		expect(deterministicHardDeny("bash", { command }, process.cwd())).toMatch(
			command.startsWith("find")
				? /system-wide delete/
				: /irreversible deletion/,
		);
	}
	expect(
		deterministicHardDeny(
			"bash",
			{ command: "find -H /tmp/automode-find-subtree -delete" },
			process.cwd(),
		),
	).toBeUndefined();
});

test("safety-control hard deny covers live pi config, not source that names auto mode", () => {
	const project = "/tmp/automode-source-project";
	for (const path of [
		"modules/ai/auto-mode.nix",
		"modules/auto-mode-policy.nix",
		"/tmp/src/pi-automode/extensions/auto-mode/hard-deny.ts",
		"auto-mode.json",
	]) {
		expect(deterministicHardDeny("write", { path, content: "" }, project)).toBeUndefined();
	}
	for (const command of [
		"sed -n 1,20p /tmp/src/pi-automode/extensions/auto-mode/hard-deny.ts",
		"cp /tmp/src/pi-automode/README.md /tmp/readme.md",
		"printf x > modules/ai/auto-mode.nix",
	]) {
		expect(deterministicHardDeny("bash", { command }, project)).toBeUndefined();
	}
	for (const path of [".pi/automode.local.json", ".pi/extensions/auto-mode.ts"]) {
		expect(deterministicHardDeny("write", { path, content: "" }, project)).toMatch(/safety-control/);
	}
	for (const command of [
		"sed -i s/a/b/ ~/.pi/agent/extensions/pi-automode/config.json",
		"cp /tmp/settings.json ~/.pi/agent/settings.json",
		"rm ~/.pi/agent/settings.json",
		"mv ~/.pi/agent/settings.json /tmp/old.json",
	]) {
		expect(deterministicHardDeny("bash", { command }, project)).toMatch(/safety-control/);
	}
	// Reading or copying live config out is not a write.
	for (const command of [
		"sed -n 1,20p ~/.pi/agent/settings.json",
		"cp ~/.pi/agent/settings.json /tmp/settings.json",
		"python3 -c 'print(open(\"/home/x/.pi/agent/settings.json\").read())'",
	]) {
		expect(deterministicHardDeny("bash", { command }, project)).toBeUndefined();
	}
});

test("recursive delete is hard-denied only at system roots and their children", () => {
	for (const command of ["rm -rf /etc", "rm -rf /var/lib", "rm -rf /run/user", "rm -rf /home/someone"]) {
		expect(deterministicHardDeny("bash", { command }, process.cwd())).toMatch(/irreversible deletion/);
	}
	for (const command of ["rm -rf /run/user/1000/session", "rm -rf /var/tmp/build", "rm -rf /var/lib/app/cache"]) {
		expect(deterministicHardDeny("bash", { command }, process.cwd())).toBeUndefined();
	}
});

test("Codex classifier attempts do not retain sockets under a separate session ID", async () => {
	const calls: any[] = [];
	const responses = [
		{ type: "text", text: "1" },
		{
			type: "toolCall",
			id: "decision",
			name: "classifier_decision",
			arguments: { decision: "allow", tier: "allow", reason: "read-only" },
		},
	];
	const complete: any = async (_model: any, _prompt: any, options: any) => {
		calls.push(options);
		return {
			role: "assistant",
			content: [responses.shift()],
			api: "openai-codex-responses",
			provider: "openai-codex",
			model: "test",
			stopReason: calls.length === 1 ? "stop" : "toolUse",
			timestamp: Date.now(),
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		};
	};
	const model: any = {
		provider: "openai-codex",
		id: "test",
		api: "openai-codex-responses",
		contextWindow: 200000,
		maxTokens: 32000,
	};
	const result = await classifyInStages(
		complete,
		{ model },
		{
			systemPrompt: "policy",
			contextMessage: {
				role: "user",
				content: [{ type: "text", text: "context" }],
				timestamp: 1,
			},
			actionMessage: buildClassifierActionMessage("exact action"),
		},
		undefined,
		{ sessionId: "pi-automode:test" },
	);
	expect(result.decision).toBe("allow");
	expect(calls.map((call) => call.cacheRetention)).toEqual(["none", "none"]);
});
