// The intercom runtime: one session's connection to its peers, over two
// transports, with one inbox.
//
// pi sessions are reached through the broker (broker/), Claude Code sessions
// through Claude's own peer registry (claude/). Whatever carried a message, it
// goes through the same steps here: drop duplicates, hand it to an `ask`
// waiting on it, note it as answerable, then hold it or put it in front of the
// model under one trigger policy. Replies are always explicit tool calls;
// nothing is sent on the model's behalf.
//
import { randomUUID } from "node:crypto";
import { OWNER, STOP, validStop } from "./desktop-stop.ts";
import { resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { IntercomClient, type SendResult } from "./broker/client.ts";
import { spawnBrokerIfNeeded } from "./broker/spawn.ts";
import type { Attachment, Message, MessageControl, MessageReceiptStatus, SessionInfo, SessionRegistration } from "./broker/types.ts";
import { ClaudeTransport, type InboundMessage, type InboundReceipt } from "./claude/transport.ts";
import { askTimeoutMs, type IntercomConfig } from "./config.ts";
import {
	type Access,
	acceptClaimed,
	type ChildBinding,
	claimGrant,
	createGrant,
	defuse,
	describeScope,
	discardGrant,
	GRANT_FLAG,
	grantNotice,
	judge,
	normalizePaths,
	type ParentGrant,
	scopeExcess,
	signClaim,
	type StaleGrant,
	takeClaim,
	type Verdict,
} from "./delegation.ts";
import { gitState, handoverBody, handoverMessage } from "./handover.ts";
import {
	type ClaudeRow,
	claudeId,
	deliveryMetadata,
	formatAttachments,
	type PeerRef,
	piPeer,
	presenceName,
	resolveTarget,
	type Roster,
	rosterText,
	sameCwd,
	type Target,
} from "./peers.ts";
import { ReplyTracker } from "./reply-tracker.ts";
import { formatRexLocation, readRexLocation, type RexCaller } from "./rex.ts";

const SESSION_ID_ENV = "PI_INTERCOM_SESSION_ID";
const STABLE_ID_ENV = "PI_INTERCOM_STABLE_ID";
const DEDUPE_MAX = 1000;
const DEDUPE_MS = 60 * 60 * 1000;
const RECONNECT_MS = [1000, 2000, 5000, 10000, 30000];
const WAKE_RESERVATION_MS = 10_000;
const CLAUDE_OFF_NOTE = "Claude Code peering is off (intercom config claude.enabled).";

export interface ToolResult {
	content: Array<{ type: "text"; text: string }>;
	details: Record<string, unknown>;
}

export interface SendRequest {
	to?: string;
	cwd?: string;
	message: string;
	attachments?: Attachment[];
	replyTo?: string;
	supersedes?: string;
	retryOf?: string;
	/** Handovers are always new messages, never inferred replies. */
	handover?: boolean;
	/** Sign this as a follow-up under a launch grant this session holds. */
	grant?: string;
	paths?: string[];
	access?: Access;
}

export interface GrantRequest {
	/** Set to widen an existing grant; omitted to record a new one. */
	grant?: string;
	task?: string;
	paths?: string[];
	access?: Access;
}

interface Entry {
	from: PeerRef;
	message: Message;
	replyCommand?: string;
	bodyText: string;
	/** Whether this answers something we sent, which is what the "replies" policy lets trigger. */
	isReply: boolean;
	/** This session's delegation check, shown before anything the peer wrote. */
	check?: string;
	/** A verified message from the launching parent continues its assignment, so "replies" lets it trigger too. */
	delegated?: boolean;
}

type WaiterTarget = { kind: "pi"; peerId: string; replyTo: string } | { kind: "claude"; address: string; name: string; msgId?: string; held?: boolean };
type Waiter = WaiterTarget & { resolve(m: Message): void; reject(e: Error): void };

function text(t: string, details: Record<string, unknown> = {}): ToolResult {
	return { content: [{ type: "text", text: t }], details };
}

function fail(t: string, details: Record<string, unknown> = {}): ToolResult {
	return text(t, { error: true, ...details });
}

/** Peer-authored text and attachments, with lines imitating this session's delegation check defused. */
function defused(message: Message): Message {
	const { attachments } = message.content;
	return {
		...message,
		content: {
			text: defuse(message.content.text),
			...(attachments ? { attachments: attachments.map((a) => ({ ...a, name: defuse(a.name), content: defuse(a.content) })) } : {}),
		},
	};
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function deliveryDetails(result: SendResult): Record<string, unknown> {
	return {
		messageId: result.id,
		delivered: result.delivered,
		delivery: result.delivery,
		retryable: result.retryable,
		outcomeKnown: result.outcomeKnown,
		...(result.code ? { code: result.code } : {}),
		...(result.reason ? { reason: result.reason } : {}),
		...(result.demoted ? { demoted: result.demoted } : {}),
	};
}

const LATE_REPLY_NOTE = "The ask was no longer open, so the reply was delivered as a regular message.";

function isClosedAsk(result: SendResult): boolean {
	return result.code === "E_REPLY_TARGET" && result.reason === "Reply target does not match a pending ask";
}

function closedAskText(label: string): string {
	return `Reply to "${label}" was not delivered: the broker no longer has a matching ask. Use intercom with action "send" and no replyTo to send it as a new message.`;
}

function peerLabel(target: Target): string {
	return target.transport === "pi" ? target.session.name || target.session.id : target.row.name;
}

function targetPeer(target: Target): PeerRef {
	return target.transport === "pi"
		? piPeer(target.session)
		: { transport: "claude", id: claudeId(target.row), name: target.row.name, cwd: target.row.cwd, address: target.row.address };
}

export class Intercom {
	private client: IntercomClient | null = null;
	private connecting: Promise<IntercomClient> | null = null;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private reconnectAttempt = 0;
	private namePoll: ReturnType<typeof setInterval> | null = null;
	private claude: ClaudeTransport | null = null;
	private claudeNote: string | undefined;
	private claudeRows: ClaudeRow[] = [];

	private ctx: ExtensionContext | null = null;
	private generation = 0;
	private stopping = false;
	private piSessionId: string | null = null;
	private intercomId: string | null = null;
	private startedAt = 0;
	private rexLocation: Promise<RexCaller | undefined> = Promise.resolve(undefined);
	private model = "unknown";
	private agentRunning = false;
	private readonly activeTools = new Map<string, string>();
	private wakeAt = 0;
	private lastName: string | null = null;

	private readonly held: Entry[] = [];
	private heldTimer: ReturnType<typeof setInterval> | null = null;
	private readonly seen = new Map<string, number>();
	private readonly receipts = new Map<string, MessageReceiptStatus>();
	private waiter: Waiter | null = null;
	readonly tracker: ReplyTracker;
	private readonly askMs: number;
	private readonly previousEnvId = process.env[SESSION_ID_ENV];
	/** Launch grants this session created, by id. In memory only: they end with the session. */
	private readonly grants = new Map<string, ParentGrant>();
	/** The grant this process was launched under, while the claiming session lasts. */
	private binding: ChildBinding | undefined;
	private staleGrant: StaleGrant | undefined;
	private grantClaimed = false;

	constructor(
		private readonly pi: ExtensionAPI,
		readonly config: IntercomConfig,
	) {
		this.askMs = askTimeoutMs();
		this.tracker = new ReplyTracker(this.askMs);
	}

	// ── lifecycle ─────────────────────────────────────────────────────────

	/** Session start or replacement, preserving the native session id by default. */
	start(ctx: ExtensionContext): void {
		this.teardownSession("Session replaced");
		this.generation++;
		this.ctx = ctx;
		this.piSessionId = ctx.sessionManager.getSessionId();
		this.intercomId = process.env[STABLE_ID_ENV]?.trim() || this.config.stableId || this.piSessionId;
		process.env[SESSION_ID_ENV] = this.intercomId;
		this.model = ctx.model?.id ?? "unknown";
		this.startedAt = Date.now();
		this.rexLocation = readRexLocation();
		this.agentRunning = false;
		this.lastName = this.identity().name;
		this.startNamePoll();
		this.bindLaunchGrant(ctx);
		// Known now, so a list made before the deferred start below still says why.
		if (!this.config.claude.enabled) this.claudeNote = CLAUDE_OFF_NOTE;
		const generation = this.generation;
		// A connected Pi broker can answer a roster request before the startup timer fires.
		this.claudeNote = !this.config.claude.enabled ? "Claude Code peering is off (intercom config claude.enabled)."
			: !ctx.hasUI ? "Claude Code sessions are reachable from interactive sessions only." : undefined;
		// After session_start returns, so a slow broker never delays startup.
		setTimeout(() => {
			if (generation !== this.generation) return;
			void this.connect().catch(() => this.scheduleReconnect());
			if (this.config.claude.enabled && ctx.hasUI) void this.startClaude(ctx, generation);
		}, 0);
	}

	async shutdown(): Promise<void> {
		this.teardownSession("Session shutting down");
		this.generation++;
		this.ctx = null;
		if (this.previousEnvId === undefined) delete process.env[SESSION_ID_ENV];
		else process.env[SESSION_ID_ENV] = this.previousEnvId;
		const claude = this.claude;
		this.claude = null;
		await claude?.stop().catch(() => undefined);
	}

	private teardownSession(reason: string): void {
		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
		this.reconnectTimer = null;
		this.reconnectAttempt = 0;
		if (this.namePoll) clearInterval(this.namePoll);
		this.namePoll = null;
		this.waiter?.reject(new Error(reason));
		this.tracker.reset();
		for (const entry of this.held.splice(0)) this.receipt(entry, "expired", `${reason.toLowerCase()} before injection`);
		this.stopHeldTimer();
		this.activeTools.clear();
		this.wakeAt = 0;
		// Grants are signed as this session; a replacement or a restart cannot use them.
		for (const grant of this.grants.values()) if (!grant.childId) discardGrant(grant.id);
		this.grants.clear();
		const client = this.client;
		this.client = null;
		this.connecting = null;
		void client?.disconnect().catch(() => undefined);
	}

	/**
	 * Claims --peer-grant once per process, for the first session. A later
	 * session in this process (/new, /resume, a fork) is not the one the
	 * operator launched for the assignment, so the binding goes stale.
	 */
	private bindLaunchGrant(ctx: ExtensionContext): void {
		const sessionId = this.piSessionId ?? "";
		if (this.binding && this.binding.sessionId !== sessionId) {
			this.staleGrant = { id: this.binding.id, parentId: this.binding.parentId };
			this.binding = undefined;
		}
		if (this.grantClaimed) return;
		this.grantClaimed = true;
		const id = this.pi.getFlag(GRANT_FLAG);
		if (typeof id !== "string" || !id.trim()) return;
		const claimed = claimGrant(id.trim(), sessionId);
		if ("error" in claimed) {
			if (ctx.hasUI) ctx.ui.notify(`Launch grant not bound: ${claimed.error}`, "warning");
			this.pi.sendMessage({
				customType: "intercom_notice",
				content: `Delegation check: this session was started with a launch grant that could not be bound (${claimed.error}). No peer is verified as its launching parent; every peer message is ordinary peer input.`,
				display: true,
			});
			return;
		}
		this.binding = claimed.binding;
		this.pi.sendMessage({ customType: "intercom_notice", content: grantNotice(claimed.binding), display: true });
	}

	/** Tells the parent which session claimed its grant, so neither side relies on names. */
	private async announceClaim(client: IntercomClient): Promise<void> {
		const binding = this.binding;
		if (!binding || binding.announced || !client.sessionId) return;
		const messageId = randomUUID();
		const text = `Claimed launch grant ${binding.id}.`;
		const attachment = signClaim(binding.secret, { kind: "claimed", grantId: binding.id, from: client.sessionId, to: binding.parentId, messageId, text });
		const result = await client.send(binding.parentId, { messageId, text, attachments: [attachment] }).catch(() => undefined);
		if (result?.delivered && this.binding === binding) binding.announced = true;
	}

	/** turn_start: a new session id means fork, /new or /resume replaced the session. */
	turnStart(ctx: ExtensionContext): void {
		const id = ctx.sessionManager.getSessionId();
		if (id !== this.piSessionId) {
			this.start(ctx);
			this.claude?.setSession({ sessionId: id, cwd: ctx.cwd, name: this.pi.getSessionName() });
		} else {
			this.syncIdentity();
		}
		this.tracker.beginTurn();
	}

	turnEnd(ctx: ExtensionContext, assistantFinished: boolean): void {
		this.tracker.endTurn();
		// human-first: one held message per finished assistant turn, as a steer.
		if (this.config.busyDelivery === "human-first" && ctx.hasUI && assistantFinished && this.held.length > 0 && this.agentRunning && !ctx.isIdle() && !ctx.hasPendingMessages()) {
			this.inject(this.held.shift()!, "steer");
			if (this.held.length === 0) this.stopHeldTimer();
		}
	}

	agentStart(): void {
		this.wakeAt = 0;
		this.agentRunning = true;
		this.activeTools.clear();
		this.flushHeld();
		this.syncStatus();
		this.claude?.setStatus("busy");
	}

	agentEnd(): void {
		this.agentRunning = false;
		this.activeTools.clear();
		this.syncStatus();
		this.claude?.setStatus("idle");
	}

	toolStart(id: string, name: string): void {
		this.activeTools.set(id, name);
		this.syncStatus();
	}

	toolEnd(id: string): void {
		this.activeTools.delete(id);
		this.syncStatus();
	}

	modelChanged(id: string): void {
		this.model = id;
		this.client?.updatePresence({ ...this.presence(), model: id, status: this.statusLine() });
	}

	// ── identity and presence ─────────────────────────────────────────────

	private identity(): { name: string; fallback: boolean } {
		return presenceName(this.pi.getSessionName(), this.intercomId ?? this.piSessionId ?? "");
	}

	private presence(): { name: string; runtimeFallbackAlias: boolean } {
		const { name, fallback } = this.identity();
		return { name, runtimeFallbackAlias: fallback };
	}

	private statusLine(): string {
		const tool = this.activeTools.values().next().value;
		const base = tool ? `tool:${tool}` : this.agentRunning ? "thinking" : "idle";
		return this.config.status ? `${base} · ${this.config.status}` : base;
	}

	private contextUsage(): { contextPct?: number | null; contextTokens?: number | null; contextWindow?: number } {
		const usage = this.ctx?.getContextUsage?.();
		if (!usage) return {};
		return {
			contextPct: typeof usage.percent === "number" && Number.isFinite(usage.percent) ? Math.round(usage.percent) : null,
			contextTokens: typeof usage.tokens === "number" && Number.isFinite(usage.tokens) ? usage.tokens : null,
			...(typeof usage.contextWindow === "number" && usage.contextWindow > 0 ? { contextWindow: usage.contextWindow } : {}),
		};
	}

	private registration(rex: RexCaller | undefined): SessionRegistration {
		const ctx = this.ctx;
		if (!ctx) throw new Error("Intercom runtime not initialized");
		const pane = process.env.TMUX_PANE?.trim();
		const usage = this.contextUsage();
		return {
			...this.presence(),
			cwd: ctx.cwd,
			model: this.model,
			pid: process.pid,
			startedAt: this.startedAt,
			lastActivity: Date.now(),
			status: this.statusLine(),
			...(pane ? { tmuxPane: pane } : {}),
			// Older brokers require a session ID when Rex metadata is present.
			...(rex?.sessionId ? { rex: { ...rex, sessionId: rex.sessionId } } : {}),
			...(typeof usage.contextPct === "number" ? { contextPct: usage.contextPct } : {}),
			...(typeof usage.contextTokens === "number" ? { contextTokens: usage.contextTokens } : {}),
			...(usage.contextWindow ? { contextWindow: usage.contextWindow } : {}),
		};
	}

	private syncStatus(): void {
		this.client?.updatePresence({ status: this.statusLine(), ...this.contextUsage() });
	}

	private syncIdentity(): void {
		const { name } = this.identity();
		if (name === this.lastName) return;
		this.lastName = name;
		this.client?.updatePresence({ ...this.presence(), status: this.statusLine(), ...this.contextUsage() });
		this.claude?.setName(this.pi.getSessionName());
	}

	private startNamePoll(): void {
		const configured = Number(process.env.PI_INTERCOM_NAME_POLL_MS);
		const ms = Number.isFinite(configured) && configured > 0 ? configured : 1000;
		this.namePoll = setInterval(() => this.syncIdentity(), ms);
		this.namePoll.unref?.();
	}

	// ── broker connection ─────────────────────────────────────────────────

	async connect(): Promise<IntercomClient> {
		if (this.client?.isConnected()) return this.client;
		if (this.connecting) return this.connecting;
		if (!this.ctx) throw new Error("Intercom runtime not initialized");
		const generation = this.generation;
		const rexLocation = this.rexLocation;
		const attempt: Promise<IntercomClient> = (async () => {
			const client = new IntercomClient();
			this.attach(client);
			await spawnBrokerIfNeeded(this.config.brokerCommand, this.config.brokerArgs);
			const rex = await rexLocation;
			if (generation !== this.generation) throw new Error("Intercom runtime no longer active");
			await client.connect(this.registration(rex), this.intercomId ?? undefined);
			if (generation !== this.generation) {
				await client.disconnect();
				throw new Error("Intercom runtime no longer active");
			}
			this.client = client;
			this.reconnectAttempt = 0;
			void this.announceClaim(client);
			return client;
		})();
		this.connecting = attempt;
		const settle = () => {
			if (this.connecting === attempt) this.connecting = null;
		};
		attempt.then(settle, settle);
		return attempt;
	}

	private scheduleReconnect(): void {
		if (this.reconnectTimer || !this.ctx) return;
		const generation = this.generation;
		const delay = RECONNECT_MS[Math.min(this.reconnectAttempt, RECONNECT_MS.length - 1)]!;
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			if (generation !== this.generation) return;
			this.reconnectAttempt++;
			void this.connect().catch(() => this.scheduleReconnect());
		}, delay);
		this.reconnectTimer.unref?.();
	}

	private attach(client: IntercomClient): void {
		client.on("message", (from: SessionInfo, message: Message) => {
			if (this.client === client) this.fromPi(from, message);
		});
		client.onMessageReceipt((_from, receipt) => this.receipts.set(receipt.messageId, receipt.status));
		client.onMessageControl((_from, control) => this.control(control));
		client.on("disconnected", (error: Error) => {
			if (this.client !== client) return;
			if (this.waiter?.kind === "pi") this.waiter.reject(new Error(`Disconnected while waiting for reply: ${error.message}`));
			this.client = null;
			this.scheduleReconnect();
		});
		// Socket noise stays out of the TUI; the disconnect path reconnects.
		client.on("error", () => {});
	}

	// ── Claude Code peering ───────────────────────────────────────────────

	private async startClaude(ctx: ExtensionContext, generation: number): Promise<void> {
		if (!this.config.claude.enabled) {
			this.claudeNote = CLAUDE_OFF_NOTE;
			return;
		}
		// One-shot runs would be listed only until they exit.
		if (!ctx.hasUI) {
			this.claudeNote = "Claude Code sessions are reachable from interactive sessions only.";
			return;
		}
		if (this.claude) return;
		const claude = new ClaudeTransport({
			onMessage: (m) => this.fromClaude(m),
			onReceipt: (r) => this.claudeReceipt(r),
		});
		try {
			await claude.start({ sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd, name: this.pi.getSessionName() });
		} catch (error) {
			this.claudeNote = `Not registered with Claude Code: ${errorText(error)}`;
			return;
		}
		if (generation !== this.generation) {
			await claude.stop().catch(() => undefined);
			return;
		}
		this.claude = claude;
		this.claudeNote = undefined;
		claude.setStatus(this.agentRunning ? "busy" : "idle");
	}

	/** Live Claude Code sessions, without pi sessions registered there too: those are reached through the broker. */
	private async claudePeers(): Promise<ClaudeRow[]> {
		if (!this.claude) return [];
		const peers = await this.claude.peers();
		this.claudeRows = peers
			.filter((p) => p.live && p.entrypoint !== "pi" && p.socketPath !== this.claude?.socketPath)
			.map((p) => ({ sessionId: p.sessionId ?? "", name: p.name, cwd: p.cwd ?? "", ...(p.status ? { status: p.status } : {}), address: p.address }));
		return this.claudeRows;
	}

	private claudeReceipt(r: InboundReceipt): void {
		const waiter = this.waiter;
		const who = r.sent?.name ?? "a Claude Code session";
		if (waiter?.kind === "claude" && waiter.msgId === r.origMsgId) {
			if (r.status === "held") {
				waiter.held = true;
				this.ctx?.ui.notify(`${who} is holding the message for approval`, "info");
				return;
			}
			if (r.status === "delivered") return;
			waiter.reject(new Error(`${who} ${r.status} the message${r.reason ? `: ${r.reason}` : ""}.`));
			return;
		}
		if (r.status === "delivered") return;
		// A send the model thinks went through was held, refused or dropped on the
		// Claude side; tell it, without starting a turn.
		this.pi.sendMessage(
			{
				customType: "intercom_notice",
				content: `Claude Code session "${who}" reported your message ${r.origMsgId} as ${r.status}${r.reason ? `: ${r.reason}` : ""}${r.status === "held" ? " (waiting for its user's approval)" : ""}.`,
				display: true,
			},
			{ deliverAs: "steer" },
		);
	}

	// ── inbound ───────────────────────────────────────────────────────────

	private duplicate(fromId: string, messageId: string, now: number): boolean {
		for (const [key, at] of this.seen) if (now - at > DEDUPE_MS) this.seen.delete(key);
		const key = `${fromId}\0${messageId}`;
		if (this.seen.has(key)) return true;
		this.seen.set(key, now);
		while (this.seen.size > DEDUPE_MAX) {
			const oldest = this.seen.keys().next().value;
			if (typeof oldest !== "string") break;
			this.seen.delete(oldest);
		}
		return false;
	}

	/** Receipts go back over the broker; Claude peers get none (see claude/README.md). */
	private receipt(entry: Pick<Entry, "from" | "message">, status: MessageReceiptStatus, detail?: string): void {
		if (entry.from.transport === "pi") this.brokerReceipt(entry.message.id, status, detail);
	}

	private brokerReceipt(messageId: string, status: MessageReceiptStatus, detail?: string): void {
		try {
			this.client?.sendMessageReceipt({ messageId, status, timestamp: Date.now(), ...(detail ? { detail } : {}) });
		} catch {
			// Receipts are diagnostics; a gone sender is not this session's problem.
		}
	}

	private fromPi(from: SessionInfo, message: Message): void {
		if (!this.ctx) return;
		const control = message.content.attachments?.find(a => a.name === STOP);
		if (control) {
			const ctx = this.ctx, client = this.client, generation = this.generation;
			// Control frames are never instructions for the model, including malformed and stale ones.
			if (client && this.pi.getFlag(OWNER)) void client.listSessions().then(sessions => {
				const self = sessions.find(s => s.id === client.sessionId);
				if (this.stopping || this.ctx !== ctx || this.client !== client || generation !== this.generation || !self || !validStop(this.pi.getFlag(OWNER), from.id, self, ctx, control)) return;
				this.stopping = true;
				ctx.abort(); ctx.shutdown();
			}).catch(() => {});
			return;
		}
		const now = Date.now();
		const peer = piPeer(from);
		if (this.duplicate(peer.id, message.id, now)) {
			this.receipt({ from: peer, message }, "acknowledged", "duplicate message id suppressed");
			return;
		}
		this.receipt({ from: peer, message }, "receiver_received");
		const taken = takeClaim(message);
		if (taken.claim?.kind === "claimed") {
			this.receipt({ from: peer, message }, "acknowledged", this.grantClaimedBy(peer, taken.message, taken.claim.grantId, taken.claim));
			return;
		}
		const verdict = this.judge(peer, taken.message, taken.claim, taken.malformed);
		const received = { ...defused(taken.message), receiverReceivedAt: now };
		const waiter = this.waiter;
		if (
			waiter?.kind === "pi" &&
			received.replyTo === waiter.replyTo &&
			(from.id === waiter.peerId || (from.name || from.id).toLowerCase() === waiter.peerId.toLowerCase())
		) {
			this.receipt({ from: peer, message }, "acknowledged", "matched reply waiter");
			waiter.resolve(verdict ? { ...received, content: { ...received.content, text: `${verdict.line}\n\n${received.content.text}` } } : received);
			return;
		}
		this.tracker.record(peer, received, now);
		this.receipt({ from: peer, message }, "acknowledged", "accepted by receiver");
		this.route({
			from: peer,
			message: received,
			replyCommand: this.config.replyHint && received.expectsReply ? `intercom({ action: "reply", message: "..." })` : undefined,
			bodyText: `${received.content.text}${formatAttachments(received.content.attachments)}`,
			isReply: Boolean(received.replyTo),
			...(verdict ? { check: verdict.line, delegated: verdict.fromParent } : {}),
		});
	}

	/** The child's side: judge a message against this session's launch grant, applying a verified amendment. */
	private judge(peer: PeerRef, message: Message, claim: ReturnType<typeof takeClaim>["claim"], malformed: boolean): Verdict | undefined {
		const verdict = judge(this.binding, this.staleGrant, this.client?.sessionId ?? this.intercomId ?? "", peer, message, claim, malformed);
		if (verdict?.amend && this.binding) {
			this.binding.scope = verdict.amend.scope;
			if (verdict.amend.task) this.binding.task = verdict.amend.task;
		}
		return verdict;
	}

	/** The parent's side: a child proved it holds a grant's secret, and the broker vouches for its id. */
	private grantClaimedBy(peer: PeerRef, message: Message, grantId: string, claim: NonNullable<ReturnType<typeof takeClaim>["claim"]>): string {
		const grant = this.grants.get(grantId);
		const refused = acceptClaimed(grant, claim, peer, message);
		if (refused || !grant) return `launch grant claim ignored: ${refused ?? "unknown grant"}`;
		this.pi.sendMessage(
			{
				customType: "intercom_notice",
				content: `Launch grant ${grant.id} (${describeScope(grant.scope)}) was claimed by session ${peer.id} (${peer.name ?? "unnamed"}, ${peer.cwd}). Address follow-ups to that id with grant "${grant.id}" and the paths each one covers.`,
				display: true,
			},
			{ deliverAs: "steer" },
		);
		return "launch grant claimed";
	}

	private fromClaude(m: InboundMessage): void {
		if (!this.ctx) return;
		const now = Date.now();
		const known = m.address ? this.claudeRows.find((r) => r.address === m.address) : undefined;
		const peer: PeerRef = {
			transport: "claude",
			id: claudeId({ sessionId: m.fromSession ?? known?.sessionId ?? "", address: m.address ?? m.from ?? m.fromName }),
			name: m.fromName,
			cwd: known?.cwd ?? "",
			...(m.address ? { address: m.address } : {}),
		};
		if (this.duplicate(peer.id, m.msgId, now)) return;
		// Claude has no reply ids; every message from a peer we can answer is an ask.
		const message: Message = { id: m.msgId, timestamp: now, receiverReceivedAt: now, expectsReply: Boolean(m.address), content: { text: defuse(m.body) } };
		const verdict = this.judge(peer, message, undefined, false);
		const waiter = this.waiter;
		if (waiter?.kind === "claude" && m.address === waiter.address) {
			waiter.resolve(message);
			return;
		}
		this.tracker.record(peer, message, now);
		this.route({
			from: peer,
			message,
			replyCommand: this.config.replyHint && m.address ? `intercom({ action: "reply", message: "..." })` : undefined,
			bodyText: message.content.text,
			isReply: Boolean(m.address && this.claude?.recentSends().some((s) => s.address === m.address)),
			...(verdict ? { check: verdict.line } : {}),
		});
	}

	private control(control: MessageControl): void {
		this.tracker.dismiss(control.messageId);
		const index = this.held.findIndex((e) => e.message.id === control.messageId);
		if (index >= 0) {
			const [entry] = this.held.splice(index, 1);
			this.receipt(entry!, control.action === "cancel" ? "cancelled" : "superseded", control.action === "cancel" ? "dropped before injection" : control.supersededBy);
			return;
		}
		if (control.action === "supersede") this.brokerReceipt(control.messageId, "superseded", control.supersededBy);
		if (control.action === "cancel") {
			this.brokerReceipt(control.messageId, "cancellation_requested", "message may already be injected or processed");
		}
	}

	/**
	 * Hold or deliver. A session busy without an agent run (compaction) can't
	 * take a steer, and a busy session with no one at the keyboard is finishing
	 * a task it was launched for, so both hold until idle. pi-intercom answered
	 * the second case with a canned "can't respond" sent as a reply, which the
	 * asker took for the answer.
	 */
	private route(entry: Entry): void {
		const ctx = this.ctx;
		if (!ctx) return;
		const busy = !ctx.isIdle();
		const humanFirst = this.config.busyDelivery === "human-first" && ctx.hasUI;
		if (this.held.length > 0 || (busy && (!this.agentRunning || !ctx.hasUI || humanFirst))) {
			this.held.push(entry);
			this.receipt(entry, "queued", "held until delivery is safe");
			if (!this.heldTimer) {
				this.heldTimer = setInterval(() => this.flushHeld(), 100);
				this.heldTimer.unref?.();
			}
			return;
		}
		this.inject(entry, busy ? "steer" : "trigger");
	}

	private flushHeld(): void {
		const ctx = this.ctx;
		if (!ctx) return;
		if (this.config.busyDelivery === "human-first" && ctx.hasUI) {
			if (ctx.isIdle() && !this.wakePending() && this.held.length > 0) this.inject(this.held.shift()!, "trigger");
		} else {
			while (this.held.length > 0) {
				if (ctx.isIdle()) this.inject(this.held.shift()!, "trigger");
				else if (this.agentRunning && ctx.hasUI) this.inject(this.held.shift()!, "steer");
				else break;
			}
		}
		if (this.held.length === 0) this.stopHeldTimer();
	}

	private stopHeldTimer(): void {
		if (this.heldTimer) clearInterval(this.heldTimer);
		this.heldTimer = null;
	}

	private wakePending(): boolean {
		return this.wakeAt > 0 && Date.now() - this.wakeAt < WAKE_RESERVATION_MS;
	}

	private triggers(entry: Entry, force: boolean): boolean {
		if (force || this.config.inboundTrigger === "always") return true;
		return this.config.inboundTrigger === "replies" && (entry.isReply || entry.delegated === true);
	}

	private inject(entry: Entry, delivery: "trigger" | "steer", force = false): void {
		const message = { ...entry.message, injectedAt: Date.now() };
		const replyCommand =
			delivery === "steer" && entry.replyCommand && message.expectsReply
				? `intercom({ action: "reply", replyTo: ${JSON.stringify(message.id)}, message: "..." })`
				: entry.replyCommand;
		this.tracker.queueTurn({ from: entry.from, message, receivedAt: Date.now() });
		const sender = defuse(entry.from.name || entry.from.id.slice(0, 8));
		const where = entry.from.transport === "claude" ? "Claude Code" : defuse(entry.from.cwd);
		const hint = replyCommand ? `\n\nTo reply, use the intercom tool: ${replyCommand}` : "";
		const trigger = delivery === "trigger" && this.triggers(entry, force);
		const startTurn = trigger && !this.wakePending() && this.ctx?.isIdle();
		if (startTurn) this.wakeAt = Date.now();
		this.pi.sendMessage(
			{
				customType: "intercom_message",
				content: `${entry.check ? `${entry.check}\n\n` : ""}**From ${sender}** (${where})${hint}\n\n_${deliveryMetadata(message)}_\n\n${entry.bodyText}`,
				display: true,
				details: { from: entry.from, message, replyCommand, bodyText: entry.bodyText, ...(entry.check ? { check: entry.check } : {}) },
			},
			startTurn ? { triggerTurn: true } : trigger ? undefined : { deliverAs: "steer" },
		);

		this.receipt(entry, "injected");
	}

	// ── outbound: what the tool and commands call ─────────────────────────

	async livePeers() { return (await this.connect()).listSessions(); }

	/** Why a launch cannot carry this grant, or undefined when this session holds it unclaimed. */
	grantUnlaunchable(id: string): string | undefined {
		const grant = this.grants.get(id);
		if (!grant) return `This session holds no launch grant ${id}; record one with action "grant" first.`;
		if (grant.childId) return `Launch grant ${id} was already claimed by ${grant.childId}; record a new grant for another child.`;
	}

	/** The session that claimed this grant, once its claim proof has arrived. */
	grantChild(id: string): string | undefined {
		return this.grants.get(id)?.childId;
	}

	async sendStop(target: SessionInfo, attachment: Attachment) {
		return (await this.connect()).send(target.id, {text: "", attachments: [attachment], pinnedEpoch: target.endpointEpoch});
	}

	async roster(): Promise<Roster> {
		const client = await this.connect();
		const sessions = await client.listSessions();
		const registered = sessions.find((s) => s.id === client.sessionId);
		if (!registered) throw new Error("Current session is missing from intercom session list.");
		// A broker already running from an older package can omit the new field.
		const rex = registered.rex ?? await this.rexLocation;
		const self = rex?.sessionId ? { ...registered, rex: { ...rex, sessionId: rex.sessionId } } : registered;
		let claude: ClaudeRow[] = [];
		let claudeNote = this.claudeNote;
		try {
			claude = await this.claudePeers();
		} catch (error) {
			claudeNote = `Could not read Claude Code's session list: ${errorText(error)}`;
		}
		return { self, pi: sessions, claude, ...(claudeNote ? { claudeNote } : {}) };
	}

	async list(cwd?: string): Promise<ToolResult> {
		try {
			const roster = await this.roster();
			const filter = cwd === undefined ? undefined : cwd && cwd !== "." ? resolve(roster.self.cwd, cwd) : roster.self.cwd;
			const { text: body, peers, total } = rosterText(roster, filter);
			const rexLocations = [roster.self, ...roster.pi.filter((s) => s.id !== roster.self.id && (!filter || sameCwd(s.cwd, filter)))]
				.flatMap((s) => s.rex ? [{ id: s.id, rex: s.rex }] : []);
			return text(body, { roster: { peers, total, ...(filter ? { cwd: filter } : {}), ...(rexLocations.length ? { rexLocations } : {}) } });
		} catch (error) {
			return fail(`Failed to list sessions: ${errorText(error)}`);
		}
	}

	private async target(to: string | undefined, cwd: string | undefined, roster: Roster): Promise<Target> {
		if (to) {
			const resolved = resolveTarget(to, roster.pi, roster.claude);
			if (!resolved.ok) throw new Error(resolved.error);
			if (cwd) {
				const where = resolved.target.transport === "pi" ? resolved.target.session.cwd : resolved.target.row.cwd;
				if (!sameCwd(where, resolve(roster.self.cwd, cwd))) throw new Error(`"${to}" is not in ${cwd}.`);
			}
			return resolved.target;
		}
		const dir = resolve(roster.self.cwd, cwd ?? ".");
		const candidates: Target[] = [
			...roster.pi.filter((s) => s.id !== roster.self.id && sameCwd(s.cwd, dir)).map((session) => ({ transport: "pi" as const, session })),
			...roster.claude.filter((r) => sameCwd(r.cwd, dir)).map((row) => ({ transport: "claude" as const, row })),
		];
		if (candidates.length === 1) return candidates[0]!;
		throw new Error(candidates.length === 0 ? `No intercom session is connected in ${dir}.` : `Several sessions are connected in ${dir}; name one with "to".`);
	}

	private async confirm(ctx: ExtensionContext, label: string, body: string): Promise<boolean> {
		if (!this.config.confirmSend || !ctx.hasUI) return true;
		return ctx.ui.confirm("Send message", `Send to "${label}":\n\n${body}`);
	}

	private fromName(): string {
		return this.pi.getSessionName()?.trim() || this.claude?.name || this.identity().name;
	}

	async send(ctx: ExtensionContext, request: SendRequest, signal?: AbortSignal): Promise<ToolResult> {
		try {
			const roster = await this.roster();
			const target = await this.target(request.to, request.cwd, roster);
			const peer = targetPeer(target);
			const label = request.to ?? peerLabel(target);
			if (target.transport === "pi" && target.session.id === roster.self.id) return fail("Cannot message the current session");
			const mismatch = request.replyTo ? null : this.tracker.activeMismatch(peer.id);
			if (mismatch) {
				const sender = mismatch.from.name || mismatch.from.id;
				return fail(
					`This turn is responding to an intercom ask from "${sender}". Use intercom({ action: "reply", message: "..." }) or set replyTo: "${mismatch.message.id}". Refusing non-reply send to "${label}" to avoid a misdirected reply.`,
					{ replyTo: mismatch.message.id },
				);
			}
			const inferred = request.replyTo || request.handover ? null : this.tracker.uniqueAskFrom(peer.id, peer.name);
			const replyTo = request.replyTo ?? inferred?.message.id;
			const messageId = randomUUID();
			const signed = this.signFollowUp(request, peer, messageId, roster.self.cwd);
			if (typeof signed === "string") return fail(signed);
			const attachmentText = formatAttachments(request.attachments);
			if (!replyTo && !(await this.confirm(ctx, label, `${request.message}${attachmentText}`))) return text("Message cancelled by user");
			if (request.handover && signal?.aborted) return fail("Handover was cancelled before delivery.");

			if (target.transport === "claude") {
				if (request.supersedes || request.retryOf) return fail("Claude Code peers do not support supersedes or retryOf.");
				const { msgId } = await this.sendClaude(target.row, `${request.message}${attachmentText}`);
				if (replyTo) this.tracker.dismiss(replyTo);
				this.pi.appendEntry("intercom_sent", { to: label, message: { text: request.message, replyTo }, messageId: msgId, timestamp: Date.now() });
				return text(inferred ? `Reply sent to ${label} (inferred from pending ask)` : `Message sent to ${label}`, { messageId: msgId, delivered: true, transport: "claude", ...(replyTo ? { replyTo } : {}) });
			}

			const client = await this.connect();
			const result = await client.send(target.session.id, {
				messageId,
				text: request.message,
				attachments: signed ? [...(request.attachments ?? []), signed] : request.attachments,
				replyTo,
				supersedes: request.supersedes,
				retryOf: request.retryOf,
			});
			if (!result.delivered && replyTo && isClosedAsk(result)) {
				this.tracker.dismiss(replyTo);
				return fail(closedAskText(label), deliveryDetails(result));
			}
			if (!result.delivered) return text(`Message to "${label}" was not delivered: ${result.reason ?? "Session may not exist or has disconnected."}`, deliveryDetails(result));
			this.pi.appendEntry("intercom_sent", {
				to: label,
				message: { text: request.message, attachments: request.attachments, replyTo, supersedes: request.supersedes, retryOf: request.retryOf },
				messageId: result.id,
				timestamp: Date.now(),
			});
			if (replyTo) this.tracker.dismiss(replyTo);
			return text(result.demoted ? `Message sent to ${label}. ${LATE_REPLY_NOTE}` : inferred ? `Reply sent to ${label} (inferred from pending ask)` : `Message sent to ${label}`, {
				...deliveryDetails(result),
				...(replyTo ? { replyTo } : {}),
			});
		} catch (error) {
			return fail(`Failed to send: ${errorText(error)}`);
		}
	}

	private async sendClaude(row: ClaudeRow, body: string): Promise<{ msgId: string }> {
		if (!this.claude) throw new Error(this.claudeNote ?? "Not registered with Claude Code.");
		const peer = (await this.claude.peers()).find((p) => p.address === row.address);
		if (!peer?.live) throw new Error(`Claude Code session "${row.name}" is no longer running.`);
		return this.claude.send(peer, body, { fromName: this.fromName(), fromMode: this.config.claude.fromMode });
	}

	private waitFor(waiter: WaiterTarget, signal: AbortSignal | undefined, onAbort?: () => void): { promise: Promise<Message>; waiter: Waiter } {
		let resolveFn!: (m: Message) => void;
		let rejectFn!: (e: Error) => void;
		const promise = new Promise<Message>((resolve, reject) => {
			resolveFn = resolve;
			rejectFn = reject;
		});
		const timeout = setTimeout(() => {
			const minutes = this.askMs % 60000 === 0 ? `${this.askMs / 60000} minutes` : `${this.askMs}ms`;
			full.reject(new Error(`No reply within ${minutes}. The message may still be queued or actionable in the recipient session.`));
		}, this.askMs);
		const abort = () => {
			onAbort?.();
			full.reject(new Error("Cancelled"));
		};
		const cleanup = () => {
			clearTimeout(timeout);
			signal?.removeEventListener("abort", abort);
			if (this.waiter === full) this.waiter = null;
		};
		const full = {
			...waiter,
			resolve: (m: Message) => {
				cleanup();
				resolveFn(m);
			},
			reject: (e: Error) => {
				cleanup();
				rejectFn(e);
			},
		} as Waiter;
		signal?.addEventListener("abort", abort, { once: true });
		this.waiter = full;
		promise.catch(() => undefined);
		return { promise, waiter: full };
	}

	async ask(ctx: ExtensionContext, request: SendRequest, signal?: AbortSignal): Promise<ToolResult> {
		if (this.waiter) return fail("Already waiting for a reply");
		if (signal?.aborted) return fail("Cancelled");
		let questionId: string | undefined;
		try {
			const roster = await this.roster();
			let target: Target;
			try {
				target = await this.target(request.to, request.cwd, roster);
			} catch (error) {
				return fail(
					`${errorText(error)} Blocking asks are not queued; use send for a non-blocking mailbox delivery or retry after the session reconnects.`,
				);
			}
			const label = request.to ?? peerLabel(target);
			if (target.transport === "pi" && target.session.id === roster.self.id) return fail("Cannot message the current session");
			if (this.waiter) return fail("Already waiting for a reply");
			questionId = randomUUID();
			const signed = this.signFollowUp(request, targetPeer(target), questionId, roster.self.cwd);
			if (typeof signed === "string") return fail(signed);
			const attachmentText = formatAttachments(request.attachments);

			if (target.transport === "claude") {
				if (request.supersedes || request.retryOf) return fail("Claude Code peers do not support supersedes or retryOf.");
				const { promise, waiter } = this.waitFor({ kind: "claude", address: target.row.address, name: target.row.name }, signal);
				let msgId: string;
				try {
					({ msgId } = await this.sendClaude(target.row, `${request.message}${attachmentText}`));
				} catch (error) {
					waiter.reject(error instanceof Error ? error : new Error(String(error)));
					throw error;
				}
				if (waiter.kind === "claude") waiter.msgId = msgId;
				this.pi.appendEntry("intercom_sent", { to: label, message: { text: request.message }, messageId: msgId, timestamp: Date.now() });
				const reply = await promise;
				this.pi.appendEntry("intercom_received", { from: label, message: { text: reply.content.text }, messageId: reply.id, timestamp: reply.timestamp });
				return text(`**Reply from ${label}:**\n${reply.content.text}`, { transport: "claude" });
			}

			const client = await this.connect();
			const id = questionId;
			const { promise, waiter } = this.waitFor({ kind: "pi", peerId: target.session.id, replyTo: id }, signal, () => client.cancelAsk(id));
			const sent = await client.send(target.session.id, {
				messageId: id,
				text: request.message,
				attachments: signed ? [...(request.attachments ?? []), signed] : request.attachments,
				replyTo: request.replyTo,
				expectsReply: true,
				supersedes: request.supersedes,
				retryOf: request.retryOf,
			});
			if (!sent.delivered) {
				const reason = `Message to "${label}" was not delivered: ${sent.reason ?? "Session may not exist or has disconnected."}`;
				waiter.reject(new Error(reason));
				return fail(reason, deliveryDetails(sent));
			}
			this.pi.appendEntry("intercom_sent", {
				to: label,
				message: { text: request.message, attachments: request.attachments, replyTo: request.replyTo, supersedes: request.supersedes, retryOf: request.retryOf },
				messageId: sent.id,
				timestamp: Date.now(),
			});
			const reply = await promise;
			this.pi.appendEntry("intercom_received", {
				from: label,
				message: { text: reply.content.text, attachments: reply.content.attachments },
				messageId: reply.id,
				timestamp: reply.timestamp,
			});
			return text(`**Reply from ${label}:**\n${reply.content.text}${formatAttachments(reply.content.attachments)}`);
		} catch (error) {
			return fail(`Failed: ${errorText(error)}`, questionId ? { messageId: questionId, deliveryState: this.receipts.get(questionId) ?? "unknown" } : {});
		}
	}

	async reply(request: { to?: string; replyTo?: string; message: string; attachments?: Attachment[]; grant?: string; paths?: string[]; access?: Access }): Promise<ToolResult> {
		try {
			const context = this.tracker.resolve({ to: request.to, replyTo: request.replyTo });
			const label = context.from.name || context.from.id;
			const messageId = randomUUID();
			const signed = this.signFollowUp(request, context.from, messageId, this.ctx?.cwd ?? "/");
			if (typeof signed === "string") return fail(signed);
			if (context.from.transport === "claude") {
				const row = this.claudeRows.find((r) => r.address === context.from.address) ?? {
					sessionId: "",
					name: label,
					cwd: context.from.cwd,
					address: context.from.address ?? "",
				};
				if (!row.address) return fail(`"${label}" gave no address to reply to.`);
				const { msgId } = await this.sendClaude(row, `${request.message}${formatAttachments(request.attachments)}`);
				this.tracker.dismiss(context.message.id);
				this.pi.appendEntry("intercom_sent", { to: label, message: { text: request.message, replyTo: context.message.id }, messageId: msgId, timestamp: Date.now() });
				return text(`Reply sent to ${label}`, { messageId: msgId, delivered: true, replyTo: context.message.id, transport: "claude" });
			}
			const client = await this.connect();
			if (context.from.id === client.sessionId) return fail("Cannot message the current session");
			const result = await client.send(context.from.id, {
				messageId,
				text: request.message,
				attachments: signed ? [...(request.attachments ?? []), signed] : request.attachments,
				replyTo: context.message.id,
			});
			if (!result.delivered) {
				const closedAsk = isClosedAsk(result);
				if (closedAsk || result.code === "E_TARGET_NOT_FOUND") this.tracker.dismiss(context.message.id);
				if (closedAsk) return fail(closedAskText(label), deliveryDetails(result));
				return text(`Reply to "${label}" was not delivered: ${result.reason ?? "Session may not exist or has disconnected."}`, deliveryDetails(result));
			}
			this.tracker.dismiss(context.message.id);
			this.pi.appendEntry("intercom_sent", {
				to: label,
				message: { text: request.message, attachments: request.attachments, replyTo: context.message.id },
				messageId: result.id,
				timestamp: Date.now(),
			});
			return text(result.demoted ? `Message sent to ${label}. ${LATE_REPLY_NOTE}` : `Reply sent to ${label}`, { ...deliveryDetails(result), replyTo: context.message.id });
		} catch (error) {
			return fail(`Failed to reply: ${errorText(error)}`);
		}
	}

	/**
	 * Signs a follow-up under a grant this session created, or says why not.
	 * Undefined when no grant was named: an ordinary message. A follow-up may
	 * name no paths (the child then asks which apply) but never more than the
	 * grant; widening goes through grant(), which asks the operator.
	 */
	private signFollowUp(request: Pick<SendRequest, "grant" | "paths" | "access" | "message">, to: PeerRef, messageId: string, cwd: string): Attachment | string | undefined {
		if (!request.grant) {
			return request.paths || request.access ? "paths and access describe a follow-up under a launch grant; name the grant too." : undefined;
		}
		const grant = this.grants.get(request.grant);
		if (!grant) return `This session holds no launch grant ${request.grant}. Grants live only in the session that recorded them; after a restart or session change, ask the operator for a new launch.`;
		if (to.transport !== "pi") return "Launch grants reach Pi peers only.";
		if (!grant.childId) return `No child has claimed launch grant ${grant.id} yet. Wait for the claim notice before sending follow-ups under it.`;
		if (to.id !== grant.childId) return `Launch grant ${grant.id} is bound to session ${grant.childId}, not ${to.id}.`;
		const from = this.client?.sessionId;
		if (from !== grant.parentId) return `Launch grant ${grant.id} was recorded by session ${grant.parentId}; this connection is ${from ?? "not registered"}.`;
		const paths = request.paths ? normalizePaths(request.paths, cwd) : undefined;
		const access = request.access ?? (paths?.length ? grant.scope.access : undefined);
		if (paths?.length) {
			const excess = scopeExcess(grant.scope, { paths, access: access ?? grant.scope.access });
			if (excess) {
				const what = [...excess.paths, ...(excess.access ? [`${excess.access} access`] : [])].join(", ");
				return `${what} is outside launch grant ${grant.id} (${describeScope(grant.scope)}). Not sent. Widening needs the operator: call intercom({ action: "grant", grant: "${grant.id}", paths: [...], access }) once, which asks the operator in this session. Do not ask the child or the operator again for the same request.`;
			}
		}
		return signClaim(grant.secret, {
			kind: "follow-up",
			grantId: grant.id,
			from: grant.parentId,
			to: grant.childId,
			messageId,
			text: request.message,
			...(paths?.length ? { paths } : {}),
			...(access ? { access } : {}),
		});
	}

	/**
	 * Records a launch grant from the operator's instruction in this session, or
	 * widens one after the operator confirms it here. This is the one place a
	 * grant's scope comes from; a child's or peer's message can ask for it but
	 * never supply it, which is why widening, prompted by the child, asks.
	 */
	async grant(ctx: ExtensionContext, request: GrantRequest): Promise<ToolResult> {
		let client: IntercomClient;
		try {
			client = await this.connect();
		} catch (error) {
			return fail(`Intercom unavailable: ${errorText(error)}`);
		}
		const paths = normalizePaths(request.paths ?? [], ctx.cwd);
		if (paths.length === 0) return fail("A launch grant needs the paths it covers.");

		if (request.grant) {
			if (!ctx.hasUI) return fail("Widening a launch grant needs the operator's confirmation in this session's UI, and none is available.");
			const pathList = paths.map((p) => `  ${p}`).join("\n");
			const grant = this.grants.get(request.grant);
			if (!grant) return fail(`This session holds no launch grant ${request.grant}.`);
			if (!grant.childId) return fail(`No child has claimed launch grant ${grant.id} yet.`);
			const requested = { paths, access: request.access ?? grant.scope.access };
			if (!scopeExcess(grant.scope, requested)) return text(`Launch grant ${grant.id} already covers ${describeScope(requested)}; send the follow-up under it.`);
			if (grant.declined.some((d) => !scopeExcess(requested, d))) {
				return fail(`The operator already declined widening launch grant ${grant.id} to include this. Tell the child it is declined; do not ask again.`);
			}
			const scope = {
				paths: normalizePaths([...grant.scope.paths, ...paths], "/"),
				access: requested.access === "read-write" || grant.scope.access === "read-write" ? "read-write" as const : "read-only" as const,
			};
			const ok = await ctx.ui.confirm(
				"Widen a launched child's grant",
				`Grant ${grant.id}\nTask: ${grant.task}\nNow: ${describeScope(grant.scope)}\nAdd (${requested.access}):\n${pathList}\n\nThe child may then act on verified follow-ups within the wider scope without asking again. Its own tool checks still apply.`,
			);
			if (!ok) {
				grant.declined.push(requested);
				return text(`The operator declined widening launch grant ${grant.id}. Tell the child the request is declined; do not ask again.`, { declined: true });
			}
			const messageId = randomUUID();
			const body = `Launch grant ${grant.id} widened by the operator to ${describeScope(scope)}.`;
			const attachment = signClaim(grant.secret, { kind: "amend", grantId: grant.id, from: grant.parentId, to: grant.childId, messageId, text: body, paths: scope.paths, access: scope.access });
			const result = await client.send(grant.childId, { messageId, text: body, attachments: [attachment] });
			if (!result.delivered) return fail(`The operator approved, but the child did not receive the amendment: ${result.reason ?? "it may have exited"}. The grant is unchanged.`, deliveryDetails(result));
			grant.scope = scope;
			return text(`${body} The child has been told.`, { grant: { id: grant.id, scope }, ...deliveryDetails(result) });
		}

		const task = request.task?.trim();
		if (!task) return fail("A launch grant needs the task it is for.");
		if (!request.access) return fail("A launch grant needs access: \"read-only\" or \"read-write\".");
		const scope = { paths, access: request.access };
		const grant = createGrant(client.sessionId!, task, scope);
		this.grants.set(grant.id, grant);
		return text(
			`Launch grant ${grant.id} recorded (${describeScope(scope)}). Launch the child as ordinary pi with the native flag --peer-grant ${grant.id} within 15 minutes; one session can claim it. You will be told the child's session id when it does. Send follow-ups to that id with grant: "${grant.id}" and the paths each covers.`,
			{ grant: { id: grant.id, scope, task }, launchArgs: [`--${GRANT_FLAG}`, grant.id] },
		);
	}

	/** The current completion call may finish; other local conversations may not. */
	exitBlockers(completionCallId: string): string[] {
		return [
			...([...this.activeTools.keys()].some(id => id !== completionCallId) ? ["Other tools are still executing"] : []),
			...(this.waiter ? ["An outbound peer ask is still waiting"] : []),
			...(this.held.length ? ["Held peer messages need attention"] : []),
			...(this.tracker.pending().length ? ["Unanswered peer asks need attention"] : []),
		];
	}

	pending(): ToolResult {
		const asks = this.tracker.pending();
		if (asks.length === 0) return text("No unresolved inbound asks.");
		const now = Date.now();
		const lines = asks.map(({ from, message, receivedAt }) => {
			const seconds = Math.max(0, Math.floor((now - receivedAt) / 1000));
			const via = from.transport === "claude" ? " (Claude Code)" : "";
			return `- ${from.name || from.id}${via} · ${message.id} · ${seconds}s ago · ${message.content.text.replace(/\s+/g, " ").slice(0, 80)}`;
		});
		return text(`**Pending asks:**\n${lines.join("\n")}`);
	}

	async cancel(messageId: string): Promise<ToolResult> {
		if (this.claude?.sentRecord(messageId)) return fail(`${messageId} went to a Claude Code session; those cannot be cancelled.`, { messageId });
		try {
			const result = await (await this.connect()).cancelMessage(messageId);
			if (!result.delivered) {
				return text(`Cancellation for ${messageId} was not delivered: ${result.reason ?? "Message may not exist or may belong to another sender."}`, {
					messageId,
					delivered: false,
					reason: result.reason,
				});
			}
			return text(`Cancellation requested for ${messageId}`, { messageId, delivered: true });
		} catch (error) {
			return fail(`Failed to cancel message: ${errorText(error)}`, { messageId });
		}
	}

	async status(): Promise<ToolResult> {
		try {
			const client = await this.connect();
			const sessions = await client.listSessions();
			const claude = this.claude?.address ? `registered as "${this.claude.name}" at ${this.claude.address}` : (this.claudeNote ?? "not registered");
			const rex = sessions.find((s) => s.id === client.sessionId)?.rex ?? await this.rexLocation;
			const ownFile = this.ctx?.sessionManager.getSessionFile();
			return text(`**Intercom Status:**\nConnected: Yes\nSession ID: ${client.sessionId}${ownFile ? `\nOwn Pi session file: ${ownFile}` : ""}\nActive sessions: ${sessions.length}\nClaude Code: ${claude}${rex ? `\n${formatRexLocation(rex)}` : ""}`, rex ? { rex } : {});
		} catch (error) {
			return fail(`Failed to get status: ${errorText(error)}`);
		}
	}

	async handover(ctx: ExtensionContext, request: { to?: string; cwd?: string; goal?: string; text?: string }, signal?: AbortSignal): Promise<ToolResult> {
		let body = request.text;
		if (body === undefined) {
			try {
				body = await this.handoverText(ctx, request.goal, signal);
			} catch (error) {
				return fail(`Handover failed: ${errorText(error)}`);
			}
		}
		return this.send(ctx, { to: request.to, cwd: request.cwd, message: body, handover: true }, signal);
	}

	async handoverText(ctx: ExtensionContext, goal: string | undefined, signal?: AbortSignal): Promise<string> {
		const [body, git] = await Promise.all([handoverBody(ctx, goal, signal), gitState(ctx.cwd)]);
		if (signal?.aborted) throw new Error("Handover generation was aborted.");
		return handoverMessage({
			senderName: this.pi.getSessionName()?.trim() || (this.intercomId ?? ctx.sessionManager.getSessionId()).slice(0, 8),
			senderCwd: ctx.cwd,
			sessionFile: ctx.sessionManager.getSessionFile(),
			...(git ? { git } : {}),
			body,
		});
	}

	get sessionId(): string | null {
		return this.client?.sessionId ?? this.intercomId;
	}
}
