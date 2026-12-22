import { expect, test } from "bun:test";
import { activity, captions, description, sentence, shortPaths } from "./chat-activity.ts";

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
	for (const command of ["curl private", "set -eu", "export PRIVATE=1", "custom private", "cat private"]) {
		expect(activity("bash", { command }, undefined, false)).toBe("");
	}
	for (const command of ["bun run test", "set -eu; bun run test", "cd /private && bun run test"]) {
		expect(sentence(activity("bash", { command }, undefined, false), "done")).toBe("Ran the tests.");
	}
	expect(sentence("write config", "running")).toBe("Writing config…");
	expect(sentence("write config", "unfinished")).toBe("Did not finish: write config.");
});

test("structured activity is bounded public text, not raw shell input", () => {
	for (const bad of [null, {}, "Read /private/file", "Check the password", "Run a shell command", "Check `env`", "Read https://example.org", "Check a\nsecond line", "Check " + "x".repeat(77)]) expect(description(bad)).toBeUndefined();
	expect(description("Check domain records.")).toBe("check domain records");
	expect(description("+ Compare the records")).toBe("+ compare the records");
	expect(description("+")).toBe("+");
});
