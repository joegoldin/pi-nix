// Inbound custom messages and outbound tool calls share the same receipt, including on replay.
import { stripTerminalSequences, type Component } from "@earendil-works/pi-tui";
import { CardComponent, type CardModel, type CardState, type UiTheme } from "../ui/card.ts";
import type { Message } from "./broker/types.ts";

export interface InboundDetails {
	from: { id: string; name?: string; cwd?: string; transport?: "pi" | "claude" };
	message: Message;
	replyCommand?: string;
	bodyText?: string;
	check?: string;
}

const clean = (text: string) => stripTerminalSequences(text).replace(/\r\n/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "").replaceAll("\t", "    ");
const flat = (text: string) => clean(text).replace(/\s+/g, " ").trim();

export interface PeerReceipt { label: string; text: string; state: CardState; notes?: string[]; preview?: string }

export function receiptModel(receipt: PeerReceipt, theme: UiTheme): CardModel {
	return { title: "Intercom", target: flat(receipt.label), state: receipt.state,
		foldedPreview: theme.fg(receipt.state === "error" ? "error" : "toolOutput", flat(receipt.preview || receipt.text) || "…"),
		body: [...clean(receipt.text).split("\n"), ...(receipt.notes ?? []).flatMap(note => clean(note).split("\n").map(line => theme.fg("muted", line)))],
	};
}

export function outboundReceipt(args: Record<string, unknown>, state: CardState, result?: string): PeerReceipt | undefined {
	const { action, message, to, cwd, replyTo } = args;
	if (typeof action !== "string" || !["send", "ask", "reply", "complete", "handover"].includes(action) || typeof message !== "string") return;
	const peer = [to, cwd, replyTo].find(value => typeof value === "string" && value);
	const count = Array.isArray(args.attachments) ? args.attachments.length : 0;
	const notes = count ? [`${count} attachment${count === 1 ? "" : "s"}`] : [];
	if (result) notes.push(result);
	return { label: peer ? `${action} → ${peer}` : `${action} →`, state, text: message,
		preview: state === "error" ? result || "Delivery failed" : undefined, notes };
}

export function inboundReceipt(details: InboundDetails): PeerReceipt {
	const { from, message, replyCommand } = details;
	const sender = from.name || from.id.slice(0, 8);
	const kind = message.expectsReply ? "ask" : message.replyTo ? "reply" : "receive";
	const notes: string[] = [];
	if (details.check) notes.push(details.check);
	if (from.cwd) notes.push(from.cwd);
	if (replyCommand) notes.push(`To reply: ${replyCommand}`);
	if (message.replyTo) notes.push(`Reply to ${message.replyTo.slice(0, 8)}`);
	const count = message.content.attachments?.length;
	if (count) notes.push(`${count} attachment${count === 1 ? "" : "s"}`);
	return { label: `${kind} ← ${sender}${from.transport === "claude" ? " · Claude Code" : ""}`, state: "success",
		text: details.bodyText || message.content.text, preview: message.content.text, notes };
}

export function receiptComponent(receipt: PeerReceipt, options: { expanded: boolean; toggleExpanded?: () => void }, theme: UiTheme): Component {
	return Object.assign(new CardComponent(receiptModel(receipt, theme), { mode: "on", expanded: options.expanded,
		collapsedLines: 0, expandedLines: Infinity, expandHint: "" }, theme), {
		handleMouse(event: Parameters<NonNullable<Component["handleMouse"]>>[0]) {
			if (event.type !== "click" || event.button !== "left" || !options.toggleExpanded) return;
			options.toggleExpanded(); return { handled: true, render: true };
		},
	});
}

export function messageComponent(details: InboundDetails, options: { expanded: boolean; toggleExpanded?: () => void }, theme: UiTheme): Component {
	return receiptComponent(inboundReceipt(details), options, theme);
}
