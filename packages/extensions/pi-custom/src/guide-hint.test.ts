import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guideHint } from "./guide-hint.ts";

test("first interactive launch and changed builds announce the guide once", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-guide-"));
	const messages: string[] = [];
	const start = (mode: string, ...build: string[]) => guideHint(mode, dir, build, text => messages.push(text));
	try {
		for (const mode of ["rpc", "print", "json"]) start(mode, "1", "a", "x");
		expect(existsSync(join(dir, "pi-custom"))).toBe(false);
		start("tui", "1", "a", "x");
		start("tui", "1", "a", "x");
		start("tui", "2", "a", "x");
		start("tui", "2", "b", "x");
		start("tui", "2", "b", "y");
		start("tui", "1", "a", "x");
		expect(messages).toHaveLength(4);
		expect(messages[0]).toContain("? at an empty prompt");
		expect(messages[0]).toContain("V for the visual key");
	} finally { rmSync(dir, { recursive: true }); }
});
