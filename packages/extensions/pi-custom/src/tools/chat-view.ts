// Presentation contract shared with read-only consumers. Nothing here opens a session.
import { stripVTControlCharacters } from "node:util";

export type ChatFact = { turnId: string; label: string; state: "running" | "done" | "failed" | "interrupted" };
export interface ChatTurn {
	turnId: string;
	question: string;
	activity: ChatFact[];
	reply?: string;
	idle?: boolean;
	/** Only references authorized by the calling controller; never raw artifact bytes. */
	artifacts?: readonly { label: string; ref: string }[];
}

export const plain = (text: string) => stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
export function splitChatReply(reply: string): { answer: string; details?: string } {
	const lines = plain(reply).split("\n");
	let fence = "";
	for (const [i, line] of lines.entries()) {
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence) {
			if (marker?.startsWith(fence) && /^ {0,3}(?:`+|~+)\s*$/.test(line)) fence = "";
			continue;
		}
		if (marker) { fence = marker; continue; }
		if (!/^ {0,3}(?:#{1,6}\s+What I checked\s*#*|\*\*What I checked:?\*\*:?)\s*$/i.test(line)) continue;
		const answer = lines.slice(0, i).join("\n").trim();
		const details = lines.slice(i + 1).join("\n").trim();
		if (answer && details) return { answer, details };
	}
	return { answer: lines.join("\n") };
}

export function renderChatTurn(turn: ChatTurn, expanded = false): string[] {
	const facts = turn.activity.filter(f => f.turnId === turn.turnId);
	return [plain(turn.question), ...(facts.length ? [`${expanded ? "▾" : "▸"} Activity · ${facts.length}`] : []),
		...(expanded ? facts.slice(-5).map(f => `${plain(f.label).replace(/\s+/g, " ")} · ${f.state}`) : []),
		...(turn.reply !== undefined ? [plain(turn.reply)] : turn.idle ? [] : ["Thinking…"]),
		...(turn.artifacts ?? []).slice(0, 3).map(a => `${plain(a.label)} · ${plain(a.ref)}`)];
}

interface SynthesisInput { question: string; findings: string; failures: string[]; artifacts: string[] }
export type SynthesisProvider = (input: SynthesisInput, signal: AbortSignal) => Promise<{ text: string; tokens: number }>;
export interface DisplayReply { text: string; tokens: number | null; elapsedMs: number; fallback: boolean }

// Never truncate a finding to fit: its missing tail may qualify the entire answer.
// Code, links, attached file expansions and credential-bearing prose stay local.
export function shareable(text: string): boolean {
	return !/[\x00-\x08\x0b-\x1f\x7f]|```|~~~|<\/?[\w:-]+[\s>]|:\/\/|(?:^|\s)[~/.]\S*\/|(?:[\w+/=-]{28,})|(?:api.?key|token|pass(?:word|phrase)|secret|credential|cookie|authorization|bearer|private.key)\b|\w[\w.-]*=\S+|^\s*(?:[$#>] |at \S+\()|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]+/im.test(text);
}

// A keyword filter cannot recognize an arbitrary credential. Send only comparison
// vocabulary and prices; refer to other literals by request-local aliases. Keep
// the lookup table in process, never in the provider request or session metadata.
const words = new Set(("a an the this that those these it i you we they is was are were be been has have had can could did do does not no yes and or but if than then with without in on of to from as for at by which what why when how much more less most least best better worst cheaper cheapest higher lower price cost costs total delivered delivery shipping free before after both either neither only per option page a b first second one two item quoted verified verify unknown unavailable missing found failed failure timeout timed out partial success passed run test tests check checks build fix fixed file change changes compare comparison result answer cannot confirm confirmed still need needed available complete incomplete").split(" "));
function privateLiterals() {
	const byText = new Map<string, number>();
	const originals: string[] = [];
	const encode = (text: string) => text.replace(/[$€£]\d{1,5}(?:[.,]\d{2})?(?![\d.,])|[\p{L}\p{N}_-]+|[^\s.,?!:;]/gu, literal => {
		if (words.has(literal.toLowerCase()) || /^[$€£]\d/.test(literal)) return literal;
		let index = byText.get(literal);
		if (index === undefined) { index = originals.length; originals.push(literal); byText.set(literal, index); }
		return `⟦${index}⟧`;
	});
	const decode = (text: string) => text.replace(/⟦(\d+)⟧/g, (_, n) => originals[Number(n)] ?? "");
	return { encode, decode };
}

export async function finalizeChat(turn: ChatTurn, original: string, provider: SynthesisProvider,
	signal?: AbortSignal, deadlineMs = 8000): Promise<DisplayReply> {
	const start = Date.now();
	const fallback = (tokens: number | null = 0) => ({ text: original, tokens, elapsedMs: Date.now() - start, fallback: true });
	if (!original.trim() || original.length > 6000 || turn.question.length > 1500 || !shareable(turn.question) || !shareable(original) || signal?.aborted) return fallback();
	const abort = new AbortController();
	const stop = () => abort.abort();
	signal?.addEventListener("abort", stop, { once: true });
	const timer = setTimeout(stop, deadlineMs);
	const literals = privateLiterals();
	try {
		const { text, tokens } = await Promise.race([
			new Promise<never>((_, reject) => abort.signal.addEventListener("abort", () => reject(new Error("Cancelled")), { once: true })),
			provider({ question: literals.encode(turn.question), findings: literals.encode(original), artifacts: (turn.artifacts ?? []).slice(0, 3).map(a => a.ref).filter(ref => /^[a-z][a-z0-9-]{0,39}$/i.test(ref)), failures: turn.activity.filter(f => f.turnId === turn.turnId && f.state === "failed").slice(-5).map(f => literals.encode(f.label.slice(0, 60))) }, abort.signal),
		]);
		return text.trim() && text.length <= 3000 ? { text: plain(literals.decode(text.trim())), tokens, elapsedMs: Date.now() - start, fallback: false } : fallback(tokens);
	} catch { return fallback(null); }
	finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }
}
