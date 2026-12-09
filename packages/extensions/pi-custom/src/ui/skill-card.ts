import { basename, dirname } from "node:path";
import { keyText, parseFrontmatter, type ParsedSkillBlock } from "@earendil-works/pi-coding-agent";
import { getCapabilities, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import { CardComponent, type CardModel, type CardState, type UiTheme } from "./card.ts";
import { fileLink, toolPath } from "./file-link.ts";

export const SKILL_BANNER = Symbol.for("pi-custom.skillBanner");

export function skillReadPath(args: unknown): string | undefined {
	const value = args as { path?: unknown; file_path?: unknown } | undefined;
	const path = value?.path ?? value?.file_path;
	return typeof path === "string" && basename(path) === "SKILL.md" ? path : undefined;
}

export const skillPlain = (text: string) => stripTerminalSequences(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

export function skillDocument(text: string): { body: string; name?: string; description?: string } {
	try {
		const { frontmatter, body } = parseFrontmatter(text);
		return { body, name: typeof frontmatter?.name === "string" ? frontmatter.name : undefined,
			description: typeof frontmatter?.description === "string" ? frontmatter.description : undefined };
	} catch {
		// Sliced reads and malformed frontmatter are still useful as plain text.
		return { body: text };
	}
}

export function skillModel(input: { path: string; name?: string; description?: string; state: CardState; explicit?: boolean; cwd?: string; body?: CardModel["body"] }, theme: UiTheme): CardModel {
	const name = skillPlain(input.name?.trim() || basename(dirname(input.path))).replace(/\s+/g, " ") || "SKILL.md";
	const path = fileLink(skillPlain(input.path), input.cwd === undefined ? input.path : toolPath(input.path, input.cwd));
	const description = skillPlain(input.description ?? "").replace(/\s+/g, " ").trim();
	const via = input.explicit ? theme.fg("muted", `Loaded via /skill:${name}`) : undefined;
	return {
		title: "Skill", target: name, state: input.state,
		collapsedSummary: width => theme.fg("muted", truncateToWidth(description, Math.min(85, width), "…")),
		summary: via ?? path,
		body: width => [...(via ? [path] : []), ...(typeof input.body === "function" ? input.body(width) : input.body ?? [])],
	};
}

export type SkillBannerRenderer = (skill: ParsedSkillBlock, expanded: boolean, theme: UiTheme & { getBgAnsi(slot: "toolPendingBg"): string }, body: (width: number) => string[]) => CardComponent;

export function skillBanner(model: CardModel, expanded: boolean, theme: UiTheme & { getBgAnsi(slot: "toolPendingBg"): string }, clickOnly = false): CardComponent {
	return new CardComponent(model, { mode: "on", expanded, collapsedLines: 0, expandedLines: Infinity,
		expandHint: theme.fg("muted", clickOnly ? "(click to expand)" : `(click or ${keyText("app.tools.expand")})`),
		background: expanded && getCapabilities().trueColor ? theme.getBgAnsi("toolPendingBg") : undefined }, theme);
}
