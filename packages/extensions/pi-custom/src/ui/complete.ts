// Inline skills, sessions and files, layered over pi's own completer.
//
// pi stacks completers by wrapping: each factory receives the one before it.
// This one answers what it owns and hands everything else down unchanged, so
// slash commands, paths and whatever another extension added keep working.

import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from "@earendil-works/pi-tui";
import { keywordAt, referenceAt, sessionSuggestions, type SessionSummary, type Suggestion } from "./references.ts";

export interface CompleterSources {
	sessionsEnabled(): boolean;
	/** Files ranked by FFF, or undefined when FFF is off or has no index. */
	files(query: string): Suggestion[] | undefined;
	sessions(): Promise<SessionSummary[]>;
	currentSessionId(): string | undefined;
	trackFile(query: string, value: string): void;
}

const KEYWORDS: Array<{ kind: "session"; description: string }> = [
	{ kind: "session", description: "reference an earlier session" },
];

function keywordItems(partial: string, sources: CompleterSources): AutocompleteItem[] {
	return KEYWORDS.filter(() => sources.sessionsEnabled())
		.filter((k) => `${k.kind}:`.startsWith(partial))
		.map((k) => ({ value: `@${k.kind}:`, label: `@${k.kind}:`, description: k.description }));
}

const FILE_QUERY = /(?:^|\s)@"?([^\s"]*)$/;
const SKILL_COMMAND = "skill:";

function inlineSlash(lines: string[], cursorLine: number, cursorCol: number): string | undefined {
	const before = lines[cursorLine]?.slice(0, cursorCol) ?? "";
	if (cursorLine === 0 && before.trimStart().startsWith("/") && !before.trimStart().startsWith("/skill:")) return undefined;
	const slash = /(?:^|\s)(\/(?:skill:)?[a-z\d-]*)$/i.exec(before)?.[1];
	return cursorLine === 0 && before.trimStart() === slash ? undefined : slash;
}

export function createCompleter(sources: CompleterSources) {
	return (current: AutocompleteProvider): AutocompleteProvider => ({
		triggerCharacters: [...new Set([...(current.triggerCharacters ?? []), "/"])],
		shouldTriggerFileCompletion: (lines, line, col) => !!inlineSlash(lines, line, col) ||
			(current.shouldTriggerFileCompletion?.(lines, line, col) ?? true),

		async getSuggestions(lines, cursorLine, cursorCol, options): Promise<AutocompleteSuggestions | null> {
			const slash = inlineSlash(lines, cursorLine, cursorCol);
			if (slash) {
				// Ask the existing slash provider for its ranking, descriptions and
				// registered skills, just as if this token started the prompt.
				const matches = await current.getSuggestions([slash], 0, slash.length, { ...options, force: false });
				const items = matches?.items.filter(item => item.value.startsWith(SKILL_COMMAND));
				if (items?.length) return { prefix: slash, items };
			}
			const before = (lines[cursorLine] ?? "").slice(0, cursorCol);

			const ref = referenceAt(before);
			if (ref && sources.sessionsEnabled()) {
				const items = sessionSuggestions(await sources.sessions(), ref.query, sources.currentSessionId());
				return items.length ? { items, prefix: `@session:${ref.query}` } : null;
			}

			const partial = keywordAt(before);
			const keywords = partial !== undefined ? keywordItems(partial, sources) : [];

			const fileQuery = FILE_QUERY.exec(before)?.[1];
			if (fileQuery !== undefined) {
				const files = sources.files(fileQuery);
				if (files) {
					const items = [...(fileQuery === partial ? keywords : []), ...files];
					return items.length ? { items, prefix: `@${fileQuery}` } : null;
				}
			}

			const theirs = await current.getSuggestions(lines, cursorLine, cursorCol, options);
			if (!keywords.length) return theirs;
			// Merge only when both answer the same typed prefix; otherwise one set
			// would be applied against the other's prefix.
			if (!theirs) return { items: keywords, prefix: `@${partial}` };
			return theirs.prefix === `@${partial}` ? { ...theirs, items: [...keywords, ...theirs.items] } : theirs;
		},

		applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
			if (item.value.startsWith(SKILL_COMMAND) && inlineSlash(lines, cursorLine, cursorCol) === prefix) {
				const line = lines[cursorLine] ?? "";
				const start = cursorCol - prefix.length;
				const suffix = line.slice(cursorCol).replace(/^[a-z\d-]+/i, "");
				const applied = current.applyCompletion([prefix], 0, prefix.length, item, prefix);
				const insert = /^\s/.test(suffix) ? applied.lines[0].trimEnd() : applied.lines[0];
				const next = [...lines];
				next[cursorLine] = line.slice(0, start) + insert + suffix;
				return { lines: next, cursorLine, cursorCol: start + insert.length };
			}
			if (/^@session:/.test(item.value)) {
				const line = lines[cursorLine] ?? "";
				const start = cursorCol - prefix.length;
				// A bare keyword keeps the cursor after the colon so the search can start.
				const insert = item.value.endsWith(":") ? item.value : `${item.value} `;
				const next = [...lines];
				next[cursorLine] = `${line.slice(0, start)}${insert}${line.slice(cursorCol)}`;
				return { lines: next, cursorLine, cursorCol: start + insert.length };
			}
			if (prefix.startsWith("@")) sources.trackFile(prefix.slice(1), item.value);
			return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
		},
	});
}
