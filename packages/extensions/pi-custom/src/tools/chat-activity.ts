import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { plain, shareable } from "./chat-view.ts";

// Only accept an explicit public caption, never prose, reasoning or a tool result.
const verbs = {
	wait: "waited", report: "reported", complete: "completed", assess: "assessed", add: "added", build: "built", change: "changed", check: "checked", compare: "compared", configure: "configured",
	create: "created", download: "downloaded", edit: "edited", fetch: "fetched", find: "looked for", fix: "fixed",
	inspect: "inspected", install: "installed", list: "listed", load: "loaded", look: "looked", open: "opened",
	prepare: "prepared", publish: "published", read: "read", remove: "removed", review: "reviewed", run: "ran",
	search: "searched", start: "started", stop: "stopped", test: "tested", trace: "traced", update: "updated",
	verify: "verified", write: "wrote", ask: "asked", request: "requested", save: "saved", send: "sent",
};
// Decorate only the provider projection, never the registered execution schema.
const described = new Set(["bash", "read", "edit", "write", "find", "grep", "ls", "lsp_navigation", "lens_diagnostics", "web_search", "fetch_content", "synthetic_web_search", "codemode", "mcp"]);
const hint = "Set activity to a short public purpose (base verb, e.g. Check domain records). Prefix + to continue the preceding activity, or use + alone. Omit paths, commands, secrets and results.";

export function description(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > 80) return;
	const text = value.trim().replace(/\.$/, "");
	if (text === "+") return text;
	const match = /^(\+\s*)?([a-z]+) ([\p{L}\p{M}\p{N} ,’'().-]+)$/iu.exec(text);
	if (!match || !shareable(text) || !match[3].trim() || /\.[a-z]{2,}\b/i.test(match[3])) return;
	const verb = match[2].toLowerCase();
	if (!Object.hasOwn(verbs, verb)) return;
	const action = `${verb} ${match[3].trim()}`;
	if (/^(run (?:a )?shell command|configure shell options|read file contents|send a web request)$/i.test(action)) return;
	return match[1] ? `+ ${action}` : action;
}

export function registerActivity(pi: ExtensionAPI, enabled: () => boolean) {
	// Capture the loadout for the in-flight request: switching views cannot
	// change how that response is decoded. Tools with their own field keep it.
	const offered = new Set<string>();
	pi.on("context_with_system", (event, ctx) => {
		offered.clear();
		if (ctx.mode !== "tui" || !enabled()) return;
		const messages = event.messages.map(message => {
			if (message.role !== "system" || !message.toolsAdded) return message;
			const toolsAdded = message.toolsAdded.map(tool => {
				if (!described.has(tool.name)) return tool;
				offered.delete(tool.name);
				const schema = tool.parameters as { type?: string; properties?: Record<string, unknown> };
				if (schema.type !== "object" || !schema.properties || "activity" in schema.properties) return tool;
				offered.add(tool.name);
				return { ...tool, parameters: { ...schema, properties: { ...schema.properties, activity: { type: "string", description: "Short public purpose" } } } };
			});
			return { ...message, toolsAdded };
		});
		const head = messages[0];
		if (!offered.size || head?.role !== "system") { offered.clear(); return; }
		messages[0] = { ...head, sections: { ...head.sections, chatActivity: `\n\n${hint}` } };
		return { messages };
	});
	return (name: string) => offered.has(name);
}

// Legacy sessions used separate text lines. New requests never ask for these.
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
	rg: "search the codebase", grep: "search the codebase", ls: "list directory contents",
	wget: "download a resource",
	corepack: "configure the package manager", statix: "check Nix files", nixfmt: "run the Nix formatter",
};
function shellAction(command: string) {
	const input = command.trim().replace(/^(?:(?:cd\s+[\w./~-]+|set[ \t]+-[\w -]+|export[ \t]+\w+=[\w./~-]+)\s*(?:&&|;|\n)\s*)+/, "");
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
	return "";
}

const actions: Record<string, string> = {
	ls: "list files in {file}", read: "read {file}", edit: "update {file}", write: "write {file}", grep: "search {file}", find: "look for files in {file}",
	synthetic_web_search: "search the web", web_fetch: "fetch a web page", ask_user_question: "ask for your input",
	goal_wait: "wait for the goal to resume", goal_complete: "complete the goal", goal_blocked: "report a goal blocker",
	work_result_wait: "wait for background checks", work_result_assess: "assess the result", bg_status: "check background jobs", bg_kill: "stop a background job",
	ask_for_approval: "request approval", lens_diagnostics: "check for diagnostics", lsp_navigation: "inspect the code",
};
export function activity(tool: string, args: Record<string, unknown>, caption: string | undefined, hasFile: boolean) {
	let action = caption;
	if (!action || (!hasFile && action.includes("{file}"))) {
		if (tool === "bash") action = shellAction(String(args.command ?? ""));
		else if (tool === "bg_run" && typeof args.name === "string") action = `start the job: ${plain(args.name).replace(/\s+/g, " ")}`;
		else action = Object.hasOwn(actions, tool) ? actions[tool] : "";
	}
	if (!action) return "";
	if (hasFile && !action.includes("{file}")) action += " in {file}";
	return hasFile ? action : action.replace("{file}", tool === "find" || tool === "grep" || tool === "ls" ? "the project" : "the file");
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
