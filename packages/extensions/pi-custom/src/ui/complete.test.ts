import { describe, expect, it } from "bun:test";
import { CombinedAutocompleteProvider, type AutocompleteProvider } from "@earendil-works/pi-tui";
import { type CompleterSources, createCompleter } from "./complete.ts";

const signal = new AbortController().signal;

function fakeCurrent(): AutocompleteProvider & { applied: number } {
	return {
		applied: 0,
		async getSuggestions(lines, line, col) {
			const before = lines[line].slice(0, col);
			const m = /@(\S*)$/.exec(before);
			return m ? { items: [{ value: "@README.md", label: "README.md" }], prefix: `@${m[1]}` } : null;
		},
		applyCompletion(lines, cursorLine, cursorCol) {
			this.applied++;
			return { lines, cursorLine, cursorCol };
		},
	};
}

const sources = (over: Partial<CompleterSources> = {}): CompleterSources => ({
	sessionsEnabled: () => true,
	files: () => undefined,
	sessions: async () => [
		{ id: "s1", path: "/s1", firstMessage: "fix the parser", modified: new Date(), messageCount: 2 },
	],
	currentSessionId: () => undefined,
	trackFile: () => {},
	...over,
});

describe("inline skill completion", () => {
	const current = new CombinedAutocompleteProvider([
		{ name: "skill:brainstorming", description: "Explore alternatives" },
		{ name: "skill:brainstorming-review", description: "Review alternatives" },
		{ name: "branch" },
	], "/tmp");
	const provider = createCompleter(sources())(current);

	it("reuses native fuzzy skill order and descriptions even on forced Tab", async () => {
		for (const query of ["/brnstr", "/skill:brain"]) {
			const native = await current.getSuggestions([query], 0, query.length, { signal });
			const lines = ["Read the notes", `and ${query} with me`];
			const col = 4 + query.length;
			const got = await provider.getSuggestions(lines, 1, col, { signal, force: true });
			expect(got?.items).toEqual(native?.items.filter(item => item.value.startsWith("skill:")));
			expect(got?.items[0].value).toBe("skill:brainstorming");
			const selected = provider.applyCompletion(lines, 1, col, got!.items[0], got!.prefix);
			expect(selected.lines).toEqual(["Read the notes", "and /skill:brainstorming with me"]);
			expect(selected.cursorCol).toBe("and /skill:brainstorming".length);
		}
	});

	it("completes a second fuzzy skill after a leading skill without replacing the first", async () => {
		for (const start of ["/skill:brainstorming ", "Use /skill:brainstorming and "]) {
			const line = `${start}/brnrv`;
			const got = await provider.getSuggestions([line], 0, line.length, { signal });
			expect(got?.prefix).toBe("/brnrv");
			const result = provider.applyCompletion([line], 0, line.length, got!.items[0], got!.prefix);
			expect(result.lines[0].trimEnd()).toBe(`${start}/skill:brainstorming-review`);
			expect(result.cursorCol).toBe(result.lines[0].length);
		}
	});

	it("keeps native slash commands at the start and excludes ordinary commands in prose", async () => {
		const native = await current.getSuggestions(["/bra"], 0, 4, { signal });
		expect(await provider.getSuggestions(["/bra"], 0, 4, { signal })).toEqual(native);
		const inline = await provider.getSuggestions(["and /bra"], 0, 8, { signal });
		expect(inline?.items.some(item => item.value === "branch")).toBe(false);
	});
});

describe("the @ completer", () => {
	it("answers @session: from the session list", async () => {
		const p = createCompleter(sources())(fakeCurrent());
		const got = await p.getSuggestions(["@session:fix"], 0, 12, { signal });
		expect(got?.prefix).toBe("@session:fix");
		expect(got?.items[0].value).toBe("@session:s1");
	});

	it("leaves legacy agent references to the existing completer", async () => {
		const current = fakeCurrent();
		const p = createCompleter(sources())(current);
		const got = await p.getSuggestions(["@agent:or"], 0, 9, { signal });
		expect(got?.items.map((i) => i.value)).toEqual(["@README.md"]);
		p.applyCompletion(["@agent:or"], 0, 9, { value: "@agent:oracle", label: "oracle" }, "@agent:or");
		expect(current.applied).toBe(1);
	});

	it("offers the keywords beside pi's own file completions", async () => {
		const p = createCompleter(sources())(fakeCurrent());
		const got = await p.getSuggestions(["@"], 0, 1, { signal });
		expect(got?.items.map((i) => i.value)).toEqual(["@session:", "@README.md"]);
	});

	it("drops a keyword whose feature is off", async () => {
		const p = createCompleter(sources({ sessionsEnabled: () => false }))(fakeCurrent());
		const got = await p.getSuggestions(["@"], 0, 1, { signal });
		expect(got?.items.map((i) => i.value)).not.toContain("@session:");
	});

	it("ranks files through FFF when it has an index", async () => {
		const p = createCompleter(sources({ files: () => [{ value: "@src/hot.ts", label: "hot.ts" }] }))(fakeCurrent());
		const got = await p.getSuggestions(["@ho"], 0, 3, { signal });
		expect(got?.items.map((i) => i.value)).toEqual(["@src/hot.ts"]);
	});

	it("leaves the cursor after the colon for a keyword, and spaces after a reference", () => {
		const p = createCompleter(sources())(fakeCurrent());
		const kw = p.applyCompletion(["see @se"], 0, 7, { value: "@session:", label: "@session:" }, "@se");
		expect(kw.lines[0]).toBe("see @session:");
		expect(kw.cursorCol).toBe(13);
		const ref = p.applyCompletion(["@session:s x"], 0, 10, { value: "@session:s1", label: "session" }, "@session:s");
		expect(ref.lines[0]).toBe("@session:s1  x");
	});

	it("hands file completions back to pi and records the choice for ranking", () => {
		const current = fakeCurrent();
		const tracked: string[] = [];
		const p = createCompleter(sources({ trackFile: (q, v) => tracked.push(`${q}->${v}`) }))(current);
		p.applyCompletion(["@ho"], 0, 3, { value: "@src/hot.ts", label: "hot.ts" }, "@ho");
		expect(current.applied).toBe(1);
		expect(tracked).toEqual(["ho->@src/hot.ts"]);
	});

	it("passes anything else through untouched", async () => {
		const p = createCompleter(sources())(fakeCurrent());
		expect(await p.getSuggestions(["/mod"], 0, 4, { signal })).toBeNull();
	});
});
