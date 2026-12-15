import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession, initTheme, parseSkillBlock, SkillInvocationMessageComponent } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { foldsCall } from "./group.ts";
import { layoutCard } from "./card.ts";
import { SKILL_BANNER, skillBanner, skillModel, type SkillBannerRenderer } from "./skill-card.ts";
import { buildCard } from "./tools.ts";
import { projectBranch } from "../tools/chat-session.ts";

const path = "/tmp/skills/brainstorming/SKILL.md";
const body = "Compare options before making changes.";
const description = "Explore software ideas together, find options, and compare reasonable alternatives before implementation.";
const source = `---\nname: brainstorming\ndescription: ${description}\n---\n${body}`;
const colours = { fg: (_slot: string, text: string) => text, bold: (text: string) => text, italic: (text: string) => text };

const makeRead = () => buildCard({ toolName: "read", args: { path }, cwd: "/tmp", isPartial: false, isError: false,
	result: { content: [{ type: "text", text: source }] } }, { theme: colours, config: {} as never, highlight: text => [text], languageOf: () => undefined });

test("skill reads stand alone and show a compact description; opening shows instructions without a manual invocation label", () => {
	expect(foldsCall("read", { path })).toBe(false);
	expect(foldsCall("read", { path: "/tmp/README.md" })).toBe(true);
	const render = (width: number, expanded: boolean) => layoutCard(makeRead(), { mode: "on", expanded, collapsedLines: 3, expandedLines: 30, expandHint: "(Ctrl+O)" }, colours, width);
	const folded = render(52, false);
	expect(folded.join("\n")).toContain("Skill(brainstorming)");
	expect(folded.join("\n")).toContain("Explore software ideas");
	expect(folded.join("\n")).toContain("…");
	expect(folded.join("\n")).not.toContain(body);
	expect(folded.every(line => visibleWidth(line) <= 52)).toBe(true);
	const open = render(85, true).map(stripTerminalSequences).join("\n");
	expect(open).toContain(path);
	expect(open).toContain(body);
	expect(open).not.toContain("Loaded via");
});

test("native explicit skill messages delegate to the card and support expand/collapse", () => {
	initTheme("dark");
	const render: SkillBannerRenderer = (skill, expanded, theme, markdown) => skillBanner(skillModel({
		path: skill.location, name: skill.name, description, state: "success", explicit: true, body: markdown,
	}, theme), expanded, theme);
	const hooks = globalThis as Record<symbol, unknown>;
	hooks[SKILL_BANNER] = render;
	try {
		const card = new SkillInvocationMessageComponent({ name: "brainstorming", location: path, content: body, userMessage: undefined });
		const display = () => card.render(85).map(stripTerminalSequences).join("\n");
		expect(display()).toContain("Skill(brainstorming)");
		expect(display()).not.toContain(body);
		card.setExpanded(true);
		expect(display()).toContain("Loaded via /skill:brainstorming");
		expect(display()).toContain(body);
		card.setExpanded(false);
		expect(display()).not.toContain("Loaded via");
	} finally { delete hooks[SKILL_BANNER]; }
});

test("the native session loads an explicit inline skill without dropping the surrounding text", () => {
	const dir = mkdtempSync(join(tmpdir(), "inline-skill-"));
	try {
		const filePath = join(dir, "SKILL.md");
		writeFileSync(filePath, source);
		const session = { resourceLoader: { getSkills: () => ({ skills: ["brainstorming", "review"].map(name => ({ name, filePath, baseDir: dir, disableModelInvocation: true })) }) } };
		const expand = (AgentSession.prototype as unknown as { _expandSkillCommand(text: string): string })._expandSkillCommand.bind(session);
		const prompt = "Read the notes\nand /skill:brainstorming with me.";
		const expanded = parseSkillBlock(expand(prompt));
		expect(expanded?.userMessage).toBe("Read the notes\nand brainstorming with me.");
		expect(expanded?.content).toContain(body);
		expect(parseSkillBlock(expand("/skill:brainstorming\nwith me"))?.userMessage).toBe("with me");
		const multi = expand("/skill:brainstorming /skill:review Check /skill:review again.");
		const [turn] = projectBranch([{ type: "message", id: "multi", message: { role: "user", content: multi } }] as never, false);
		expect(turn.skills?.map(skill => skill.name)).toEqual(["brainstorming", "review"]);
		expect(turn.question).toBe("Check review again.");
		for (const unchanged of ["Say `use /skill:brainstorming`", "See /skill:brainstorming/notes", "Use /skill:missing", "Let's brainstorm."]) {
			expect(expand(unchanged)).toBe(unchanged);
		}
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Chat projects both activation paths, not an XML user bubble or a generic read log", () => {
	const result = projectBranch([
		{ type: "message", id: "user", message: { role: "user", content: `<skill name="brainstorming" location="${path}">\n${body}\n</skill>\n\nWhat could we build?` } },
		{ type: "message", id: "assistant", timestamp: "2026-01-01T00:00:00Z", message: { role: "assistant", content: [{ type: "toolCall", id: "read", name: "read", arguments: { path } }] } },
		{ type: "message", id: "result", message: { role: "toolResult", toolCallId: "read", content: [{ type: "text", text: source }], isError: false } },
	] as never, false);
	expect(result[0].question).toBe("What could we build?");
	expect(result[0].skills).toEqual([{ path, name: "brainstorming", body }]);
	expect(result[0].activity).toEqual([{
		turnId: "user", tool: "skill", label: `brainstorming — ${description}`,
		issued: Date.UTC(2026, 0, 1), queued: false, durationMs: undefined, state: "done",
	}]);
	expect(JSON.stringify(result[0].activity)).not.toContain(body);
});
