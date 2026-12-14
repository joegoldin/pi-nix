import { randomUUID } from "node:crypto";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

// Stock Pi has the dialog API but not the patched terminal status reporter.
export type PermissionStatusUi = Pick<ExtensionUIContext, "custom"> & {
	setProgramStatus?(key: string, status: { state: "blocked"; kind: "permission"; title: string; message: string } | undefined): void;
};

/** Report the wait, never the private command or the authorization decision. */
export function beginPermissionStatus(ui: PermissionStatusUi): () => void {
	const key = `permissions/${randomUUID().replaceAll("-", "")}`;
	try { ui.setProgramStatus?.(key, { state: "blocked", kind: "permission", title: "Approval", message: "Waiting for your permission" }); } catch {}
	return () => { try { ui.setProgramStatus?.(key, undefined); } catch {} };
}
