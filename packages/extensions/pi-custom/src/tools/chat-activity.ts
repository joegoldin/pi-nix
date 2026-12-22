import { plain, shareable } from "./chat-view.ts";

// Only accept an explicit public caption, never prose, reasoning or a tool result.
const verbs = {
	add: "added", build: "built", change: "changed", check: "checked", compare: "compared", configure: "configured",
	create: "created", download: "downloaded", edit: "edited", fetch: "fetched", find: "looked for", fix: "fixed",
	inspect: "inspected", install: "installed", list: "listed", load: "loaded", look: "looked", open: "opened",
	prepare: "prepared", publish: "published", read: "read", remove: "removed", review: "reviewed", run: "ran",
	search: "searched", start: "started", stop: "stopped", test: "tested", trace: "traced", update: "updated",
	verify: "verified", write: "wrote", ask: "asked", request: "requested", save: "saved", send: "sent",
};
export const activityPrompt = `For Chat, before tool calls include one public text line per call in order (including parallel calls): Activity: TOOL VERB short purpose. Use the exact tool name and a base verb (${Object.keys(verbs).join(", ")}). Describe the action, not a predicted result. Use {file} for the tool's path. No private reasoning, commands, arguments, URLs, secrets or output. Keep each purpose under 70 characters. Examples:
Activity: read inspect how {file} renders completed steps
Activity: bash check the repository for uncommitted changes
Activity: edit update the Pi version in {file}
Never include activity lines in a final answer.`;

export function captions(text: string, tools: string[]): string[] {
	const lines = text.split("\n").filter(line => line.startsWith("Activity: "));
	if (lines.length !== tools.length) return [];
	const result: string[] = [];
	for (const [i, line] of lines.entries()) {
		const match = /^Activity: (\S+) ([a-z]+) (.{1,70})$/.exec(line);
		if (!match || match[1] !== tools[i]) return [];
		const purpose = match[3].replace(/\.$/, "").trim();
		const words = purpose.replace("{file}", "file");
		result.push(Object.hasOwn(verbs, match[2]) && shareable(words) && /^[\p{L}\p{M}\p{N} ,’'()-]+$/u.test(words)
			? `${match[2]} ${purpose}` : "");
	}
	return result;
}

export function shortPaths(paths: string[]) {
	// Count suffixes once per distinct path, not once per read of the same file.
	const suffixes = new Map<string, string[]>();
	const counts = new Map<string, number>();
	for (const path of new Set(paths)) {
		const parts = path.split("/").filter(part => part && part !== "." && part !== "..");
		const choices: string[] = [];
		let name = "";
		for (const part of parts.reverse()) {
			name = name ? `${part}/${name}` : part;
			choices.push(name);
			counts.set(name, (counts.get(name) ?? 0) + 1);
		}
		suffixes.set(path, choices);
	}
	const names = new Map<string, string>();
	for (const [path, choices] of suffixes) {
		const leaf = choices[0] ?? "the project";
		if (/^pi-clipboard-.*\.png$/i.test(leaf)) { names.set(path, "clipboard image"); continue; }
		const generic = /^(index|default|mod|README|SKILL)\./i.test(leaf);
		const unique = choices.find((name, i) => (!generic || i > 0) && counts.get(name) === 1);
		names.set(path, unique ?? choices.at(-1) ?? leaf);
	}
	return names;
}

const shell: Record<string, string> = {
	"git status": "check for uncommitted changes", "jj st": "check for uncommitted changes", "jj status": "check for uncommitted changes",
	"git diff": "review the changes", "jj diff": "review the changes", "git log": "review commit history", "jj log": "review commit history",
	"git push": "publish commits", "jj git push": "publish commits", "git commit": "save the changes", "jj commit": "save the changes",
	"git fetch": "fetch remote changes", "jj git fetch": "fetch remote changes", "nix flake update": "update flake inputs",
	"nix flake check": "check the flake", "nix build": "build the Nix package", "nix eval": "check the Nix configuration",
	rg: "search the codebase", grep: "search file contents", ls: "list directory contents", cat: "read file contents",
	curl: "send a web request", wget: "download a resource", export: "configure the shell environment", set: "configure shell options",
	corepack: "configure the package manager", statix: "check Nix files", nixfmt: "run the Nix formatter",
};
function shellAction(command: string) {
	const input = command.trim().replace(/^cd\s+[\w./~-]+\s*(?:&&|;)\s*/, "");
	const words = input.split(/[\s;&|]+/, 3);
	if (/^(npm|pnpm|bun|yarn|cargo)$/.test(words[0])) {
		const task = words[1] === "run" ? words[2] : words[1];
		if (task === "test") return "run the tests";
		if (task === "build") return "build the project";
		if (task === "install" || task === "ci") return "install dependencies";
	}
	for (let n = words.length; n; n--) {
		const key = words.slice(0, n).join(" ");
		if (Object.hasOwn(shell, key)) return shell[key];
	}
	return /^(for|while|until)\s/.test(input) ? "run a batch of commands" : "run a shell command";
}

const actions: Record<string, string> = {
	read: "read {file}", edit: "update {file}", write: "write {file}", grep: "search {file}", find: "look for files in {file}",
	synthetic_web_search: "search the web", web_fetch: "fetch a web page", ask_user_question: "ask for your input",
	bg_logs: "read background job logs", bg_status: "check background jobs", bg_kill: "stop a background job",
	ask_for_approval: "request approval", lens_diagnostics: "check for diagnostics", lsp_navigation: "inspect the code",
};
export function activity(tool: string, args: Record<string, unknown>, caption: string | undefined, hasFile: boolean) {
	let action = caption;
	if (!action || (!hasFile && action.includes("{file}"))) {
		if (tool === "bash") action = shellAction(String(args.command ?? ""));
		else if (tool === "bg_run" && typeof args.name === "string") action = `start the job: ${plain(args.name).replace(/\s+/g, " ")}`;
		else action = Object.hasOwn(actions, tool) ? actions[tool] : `run ${plain(tool).replaceAll("_", " ")}`;
	}
	if (hasFile && !action.includes("{file}")) action += " in {file}";
	return hasFile ? action : action.replace("{file}", tool === "find" || tool === "grep" ? "the project" : "the file");
}

export function sentence(action: string, state: "running" | "done" | "failed" | "queued" | "unfinished") {
	if (state === "failed") return `Failed to ${action}.`;
	if (state === "queued") return `Queued to ${action}.`;
	if (state === "unfinished") return `Did not finish: ${action}.`;
	const verb = action.split(" ", 1)[0] as keyof typeof verbs;
	const stem = verb === "run" ? "runn" : verb === "stop" ? "stopp" : verb.replace(/e$/, "");
	const word = state === "done" ? verbs[verb] : `${stem}ing`;
	return word[0].toUpperCase() + word.slice(1) + action.slice(verb.length) + (state === "done" ? "." : "…");
}
