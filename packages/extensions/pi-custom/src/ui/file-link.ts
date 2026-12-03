import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getCapabilities, hyperlink } from "@earendil-works/pi-tui";

/** Link local files only. Keep a readable label when the terminal has no OSC 8. */
export function fileLink(label: string, path?: string, cwd?: string): string {
	if (!path || (!isAbsolute(path) && !cwd) || !getCapabilities().hyperlinks) return label;
	return hyperlink(label, pathToFileURL(resolve(cwd ?? "", path)).href);
}

/** Normalize tool arguments, not directory entries: a returned filename can literally start with @. */
export function toolPath(raw: string, cwd: string): string | undefined {
	const path = raw.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
	if (path.startsWith("file://")) {
		try { return fileURLToPath(path); } catch { return undefined; }
	}
	if (path === "~" || path.startsWith("~/")) return resolve(homedir(), path.slice(2));
	return path ? resolve(cwd, path) : undefined;
}
