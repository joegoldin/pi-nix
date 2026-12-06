// The `intercom` tool. One tool for both kinds of peer, with pi-intercom's
// parameters minus Herdr's project-pane options, so recorded sessions carry over.

import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// Pi 1.5's StringEnum returns its own schema type, which loses its literal
// static type inside a typebox object. Unsafe keeps the same JSON schema.
const literalEnum = <T extends readonly string[]>(values: T, options?: Parameters<typeof StringEnum<T>>[1]) =>
	Type.Unsafe<T[number]>(StringEnum(values, options));
import type { Intercom } from "./runtime.ts";
import type { registerDesktopChildren } from "./desktop-child.ts";
import { registerPeerCompletion } from "./completion.ts";

const DESCRIPTION = `Send a message to another agent session running on this machine: another pi session, or a Claude Code session.
Use this to communicate findings, request help, or coordinate work with other sessions.

Target a session by name, full session ID, or the short id shown in parentheses
by "list" (a leading prefix of the ID is enough). Prefer the short id when two
sessions share a name. Claude Code sessions are listed separately; "claude:<name>"
or "pi:<name>" picks one when a name is in both lists. Re-list before reusing a
session ID; skip if it resolves to self.

For requested workers, start ordinary Pi in a fresh conversation. Send one short
opening message before the worker acts: what the user asked for and ruled out, why
this worker was started, which part it owns, and what to report. Relay later changes
or stop requests to affected workers. Send these as peer messages, not CLI user prompts. Use
pi --fork only when the worker needs the actual conversation and it is appropriate
to share the saved history and extension state. Never reopen a live parent with --session.

Usage:
  intercom({ action: "spawn", cwd: "/work" }) → Launch a requested disposable ordinary Pi beside you in Rex. Send its first brief via Intercom, not terminal input. Optional model override.
  intercom({ action: "stop", to: "full-child-id" }) → Stop only a disposable worker this live parent launched.
  intercom({ action: "list" })                    → List active sessions
  intercom({ action: "list-cwd" })                → List sessions in the current working directory
  intercom({ action: "list-cwd", cwd: "/path" })  → List sessions in a specific directory
  intercom({ action: "send", to: "name-or-id", message: "..." })  → Send message
  intercom({ action: "ask", to: "name-or-id", message: "..." })   → Ask and wait for reply
  intercom({ action: "handover", to: "name-or-id", message: "next task" }) → Summarize this session and hand it over; the receiver acts on it
  intercom({ action: "cancel", messageId: "..." })                 → Request cancellation of a sent message (pi sessions only)
  intercom({ action: "reply", message: "..." })                      → Reply to the active/single pending ask
  intercom({ action: "pending" })                                      → List unresolved inbound asks
  intercom({ action: "status" })                  → Show connection status and current Rex location, if any
  intercom({ action: "complete", to: "requester-id", message: "Evidence and results", requestCleanup: true, quit: "ask" }) → Report completion, request pane cleanup, optionally ask the local user to exit

Completion is self-reported, not proof of integration. Cleanup requests do not authorize pane closure.
Rex IDs in the Pi roster describe terminal location, not Intercom addresses or pane-control authorization. Verify the current pane and occupant in Rex before any terminal action.

A disposable tracked child reporting to its launcher defaults to auto after a clean final turn; use keep for failed or inspectable work. Otherwise quit defaults to "keep". "ask" requires local user confirmation; "auto" requires this Pi instance to have been launched with --peer-auto-exit after explicit user authorization. Exit waits for a clean final reply and refuses unfinished local work. It never closes panes or worktrees.`;

/** `intercom()` is null between sessions, before the first session_start. */
export function registerIntercomTool(pi: ExtensionAPI, intercom: () => Intercom | null, workBlockers: () => string[] = () => [], desktop?: ReturnType<typeof registerDesktopChildren>): void {
	const complete = registerPeerCompletion(pi, intercom, workBlockers);
	pi.registerTool({
		name: "intercom",
		label: "Intercom",
		description: DESCRIPTION,
		// One fixed string: a snippet that changed with state would break prompt caching (pi-intercom #118).
		promptSnippet: "For a requested new Pi worker in Rex use spawn, then send its brief. Use stop for your own live child. For existing Pi or Claude Code sessions, list peers, send updates or ask for help.",
		parameters: Type.Object({
			action: literalEnum(["list", "list-cwd", "send", "ask", "handover", "reply", "pending", "status", "cancel", "complete", "spawn", "stop"] as const, {
				description:
					"Action: 'list', 'list-cwd', 'send', 'ask', 'handover', 'reply', 'pending', 'status', 'cancel', 'complete', 'spawn', or 'stop'. 'complete' reports contribution evidence and optionally requests graceful exit; it never authorizes terminal cleanup. 'handover' summarizes this session with the current model and sends it to the target, which acts on it; 'message' is the optional next task.",
			}),
			to: Type.Optional(
				Type.String({
					description:
						"Target session: name, full session ID, or the short id shown in parentheses by 'list' (a leading ID prefix resolves); 'claude:<name>' or 'pi:<name>' when a name is in both lists. For stop use the full child ID returned by spawn. For send/ask/handover with cwd, omit to target the sole live session in that cwd. For 'reply', disambiguates the pending ask.",
				}),
			),
			message: Type.Optional(
				Type.String({ description: "Message to send (for 'send', 'ask', 'reply', or 'complete'; completion should include evidence and blockers). For 'handover', the optional next task for the receiver." }),
			),
			quit: Type.Optional(literalEnum(["keep", "ask", "auto"] as const, { description: "For complete: keep open, ask locally, or auto-exit after settlement. Omit for auto when reporting to a tracked launcher; otherwise defaults to keep. Use keep for failed or inspectable work." })),
			requestCleanup: Type.Optional(Type.Boolean({ description: "For complete: ask the requester to arrange terminal cleanup. This is a request, not permission to close anything." })),
			attachments: Type.Optional(
				Type.Array(
					Type.Object({
						type: literalEnum(["file", "snippet", "context"] as const),
						name: Type.String(),
						content: Type.String(),
						language: Type.Optional(Type.String()),
					}),
				),
			),
			replyTo: Type.Optional(Type.String({ description: "Message ID to reply to (for threading or responding to an 'ask')" })),
			messageId: Type.Optional(Type.String({ description: "Message ID for actions that operate on an existing message, such as 'cancel'." })),
			supersedes: Type.Optional(
				Type.String({ description: "Previous message ID this send/ask explicitly supersedes. Only works for the same sender and receiver." }),
			),
			retryOf: Type.Optional(
				Type.String({ description: "Previous message ID this send/ask is a user-authored retry of. Retries always send a new message ID." }),
			),
			model: Type.Optional(Type.String({description: "Optional provider/model for spawn; otherwise use the ordinary profile default."})),
			cwd: Type.Optional(
				Type.String({
					description:
						"Working directory for 'spawn' (defaults to this cwd), or filter for 'list-cwd'. For send/ask/handover, scopes target lookup to that directory; omit 'to' to target the sole live peer there. Absolute, or relative to the current session's cwd; '.' means the current cwd.",
				}),
			),
		}),

		async execute(_id, params, signal, _onUpdate, ctx) {
			const runtime = intercom();
			if (!runtime) return { content: [{ type: "text", text: "Intercom not connected: no session yet" }], details: { error: true } };
			const { action, to, message, attachments, replyTo, messageId, supersedes, retryOf, cwd } = params;
			const missing = (what: string) => ({ content: [{ type: "text" as const, text: what }], details: { error: true } });
			switch (action) {
				case "spawn":
				case "stop": {
					if (!desktop) return missing("Disposable peer lifecycle needs a Rex parent.");
					const allowed = action === "spawn" ? ["action", "cwd", "model"] : ["action", "to"];
					if (Object.keys(params).some(k => !allowed.includes(k)) || (action === "stop" && !to)) return missing("Use spawn with optional cwd/model, or stop with the full child ID.");
					try {
						const message = action === "spawn" ? await desktop.open(ctx, cwd, params.model) : await desktop.stop(ctx, to!.replace(/^pi:/, ""));
						return {content: [{type: "text" as const, text: message}], details: {}};
					} catch (error) { return missing(error instanceof Error ? error.message : "Worker lifecycle unavailable"); }
				}
				case "list":
					return runtime.list();
				case "list-cwd":
					return runtime.list(cwd ?? ".");
				case "send":
					if ((!to && !cwd) || !message) return missing("Missing 'to' or 'cwd', or missing 'message' parameter");
					return runtime.send(ctx, { to, cwd, message, attachments, replyTo, supersedes, retryOf }, signal);
				case "ask":
					if ((!to && !cwd) || !message) return missing("Missing 'to' or 'cwd', or missing 'message' parameter");
					return runtime.ask(ctx, { to, cwd, message, attachments, replyTo, supersedes, retryOf }, signal);
				case "handover":
					if (!to && !cwd) return missing("Missing 'to' or 'cwd' parameter");
					if (replyTo || supersedes || retryOf || attachments?.length) {
						return missing("Handover always sends a new message; replyTo, supersedes, retryOf, and attachments are not supported.");
					}
					return runtime.handover(ctx, { to, cwd, goal: message }, signal);
				case "reply":
					if (!message) return missing("Missing 'message' parameter");
					return runtime.reply({ to, replyTo, message, attachments });
				case "pending":
					return runtime.pending();
				case "status":
					return runtime.status();
				case "complete":
					if (!to || !message) return missing("Completion requires explicit 'to' and 'message' parameters");
					if (cwd || supersedes || retryOf || attachments?.length) return missing("Completion uses an explicit requester and its own metadata; cwd, supersedes, retryOf, and attachments are not supported.");
					return complete(_id, ctx, { to, message, replyTo, quit: params.quit, requestCleanup: params.requestCleanup }, signal);
				case "cancel":
					if (!messageId) return missing("Missing 'messageId' parameter");
					return runtime.cancel(messageId);
			}
		},
	});
}
