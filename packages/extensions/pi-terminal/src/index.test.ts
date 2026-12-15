import { expect, test } from "bun:test";
import { screen } from "./index.ts";

test("only SGR can reach the outer terminal", () => {
	const rows = screen("\x1b[31mRED\x1b[0m\r\n\x1b]52;c;bad\x07\x1b[2J\u009b\u202ehello");
	expect(rows[0]).toBe("\x1b[31mRED\x1b[0m");
	expect(rows[1]).not.toMatch(/[\x00-\x1f\x7f-\x9f\u202e]/);
});
