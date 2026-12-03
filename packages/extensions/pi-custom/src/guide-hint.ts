import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, getPackageDir, VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Store paths change on a patched runtime or extension rebuild even if the upstream version doesn't. */
export function guideHint(mode: string, agentDir: string, build: readonly string[], notify: (text: string) => void): void {
	if (mode !== "tui") return;
	const key = createHash("sha256").update(JSON.stringify(build)).digest("hex");
	const dir = join(agentDir, "pi-custom", "guide-hints");
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		// Two panes launching the same build should not both announce it.
		writeFileSync(join(dir, key), "", { flag: "wx", mode: 0o600 });
	} catch {
		// Already shown, or state is read-only. Neither should interrupt startup.
		return;
	}
	notify("New to this Pi build? Press ? at an empty prompt for shortcuts, then V for the visual key.");
}

export function registerGuideHint(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		guideHint(ctx.mode, getAgentDir(), [VERSION, getPackageDir(), import.meta.url], text => ctx.ui.notify(text, "info"));
	});
}
