import { expect, test } from "bun:test";
import { activity, captions, sentence, shortPaths } from "./chat-activity.ts";

test("only matching public activity lines can describe a call", () => {
	for (const text of ["A normal paragraph", "Activity: read check the docs", "Activity: bash check one\nActivity: bash check two"]) {
		expect(captions(text, ["bash"])).toEqual([]);
	}
	for (const purpose of ["check /private/config", "read the password", "run `env`", "fetch https://example.test", "check {file} {file}", "unknown action"]) {
		const [caption] = captions(`Activity: bash ${purpose}`, ["bash"]);
		expect(activity("bash", { command: "npm ci --private" }, caption, false)).toBe("install dependencies");
	}
});

test("short paths count duplicate files once and distinguish generic entrypoints", () => {
	const paths = ["/home/me/editor/index.ts", "/home/me/tools/index.ts", "src/README.md", "src/view.ts", "src/view.ts"];
	expect([...shortPaths(paths).values()]).toEqual(["editor/index.ts", "tools/index.ts", "src/README.md", "view.ts"]);
});

test("shell fallbacks never quote arguments or imply unfinished work succeeded", () => {
	for (const [command, label] of [["curl private", "Sent a web request."], ["set -eu", "Configured shell options."], ["export PRIVATE=1", "Configured the shell environment."], ["bun run test", "Ran the tests."], ["custom private", "Ran a shell command."]]) {
		expect(sentence(activity("bash", { command }, undefined, false), "done")).toBe(label);
	}
	expect(sentence("write config", "running")).toBe("Writing config…");
	expect(sentence("write config", "unfinished")).toBe("Did not finish: write config.");
});
