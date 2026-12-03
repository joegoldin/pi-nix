import { sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { DiffRow } from "./diff.ts";
import type { CardDeps } from "./tools.ts";

const tint = { add: "\x1b[48;2;48;56;36m", del: "\x1b[48;2;66;39;38m" };
const emphasis = { add: "\x1b[48;2;72;91;46m", del: "\x1b[48;2;114;48;44m" };

/** Only emphasize a paired replacement's changed cells; keep the syntax foreground. */
function changedSpan(source: string, other: string, code: string, kind: keyof typeof tint): string {
	const a = Array.from(source), b = Array.from(other);
	let start = 0, end = 0;
	while (start < a.length && a[start] === b[start]) start++;
	while (end < Math.min(a.length, b.length) - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
	const left = visibleWidth(a.slice(0, start).join(""));
	const right = visibleWidth(a.slice(0, a.length - end).join(""));
	const width = visibleWidth(code);
	if (right <= left || (!left && right === width)) return code;
	return sliceByColumn(code, 0, left, true) + emphasis[kind] + sliceByColumn(code, left, right - left, true)
		+ tint[kind] + sliceByColumn(code, right, width - right, true);
}

export function reviewDiff(rows: DiffRow[], width: number, path: string, deps: CardDeps): string[] {
	const digits = rows.reduce((n, row) => Math.max(n, String(row.line ?? "").length), 1);
	const space = Math.max(1, width - digits - 5);
	const highlighted = deps.highlight(rows.map(row => row.text).join("\n"), deps.languageOf(path));
	return rows.flatMap((row, i) => {
		const kind = row.kind === "add" || row.kind === "del" ? row.kind : undefined;
		const sign = kind === "add" ? "+" : kind === "del" ? "−" : " ";
		const color = kind === "add" ? "toolDiffAdded" : kind === "del" ? "toolDiffRemoved" : "dim";
		const bg = kind ? tint[kind] : "";
		let code = row.kind === "skip" ? "⋯" : highlighted[i] ?? row.text;
		const other = kind === "del" ? rows[i + 1] : rows[i - 1];
		if (kind && other?.kind === (kind === "del" ? "add" : "del") && row.line === other.line) {
			code = changedSpan(row.text, other.text, code, kind);
		}
		return wrapTextWithAnsi(code || " ", space, true).map((part, j) => {
			const number = String(j ? "" : row.line ?? "").padStart(digits);
			const gutter = deps.theme.fg("dim", number + " │ ") + deps.theme.fg(color, j ? " " : sign) + " ";
			const line = truncateToWidth(gutter + part, width, "");
			return bg ? bg + line + " ".repeat(Math.max(0, width - visibleWidth(line))) + "\x1b[49m" : line;
		});
	});
}
