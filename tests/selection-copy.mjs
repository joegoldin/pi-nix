import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
const extension = process.argv[3] ?? "js";
const load = (path) => import(pathToFileURL(`${root}/${path}.${extension}`).href);
const { TuiAltScreen } = await load("tui-alt-screen");
const { Text } = await load("components/text");
const { Markdown } = await load("components/markdown");
const { Editor } = await load("components/editor");
const { stripTerminalSequences, visibleWidth, withCopyTracking, isCopyTrackingEnabled } = await load("utils");

const render = (text, width = 24) => withCopyTracking(() => text.render(width));

const clipboard = [];
const tui = new TuiAltScreen({ columns: 24, rows: 80, write() {} }, undefined, undefined, {
  copySelection: async (text) => { clipboard.push(text); return true; },
});
tui.flash = () => {};

function select(lines, start = { row: 0, col: 2 }, end = { row: lines.length - 1, col: 24 }) {
  tui.previousScreen = lines;
  tui.selectionAnchor = start;
  tui.selectionFocus = end;
  return tui.getActiveSelectionText();
}

// Drive actual press/motion/release dispatch, not just normalized clipboard bounds.
function drag(from, to, word = false, lines = ["alpha", "beta", "gamma"]) {
  const view = new TuiAltScreen({ columns: 24, rows: 3, write() {} });
  view.requestRender = () => {};
  view.copyOnSelect = false;
  view.previousScreen = lines;
  view.dispatchMouseToLayout = event => event.type === "drag" ? { handled: true, target: { component: {} } } : undefined;
  const mouse = (button, y, release = false) => view.handleMouseEvent({ button, x: 1, y, release });
  if (word) { mouse(0, from); mouse(0, from, true); }
  mouse(0, from);
  mouse(32, to);
  const preview = view.applySelection(lines);
  assert.match(preview[1], /\x1b\[7m/);
  mouse(0, to, true);
  assert.deepEqual(view.applySelection(lines), preview);
  return [preview, view.getActiveSelectionText()];
}
assert.deepEqual(drag(0, 2), drag(2, 0));
assert.deepEqual(drag(0, 2, true), drag(2, 0, true));
assert.equal(drag(2, 0, true, ["", "beta", "gamma"])[1], "\nbeta\ngamma");
assert.equal(drag(0, 2, true, ["alpha", "beta", ""])[1], "alpha\nbeta\n");

const url = "https://auth.example.test/authorize?client_id=pi&code_challenge_method=S256&scope=openid%20profile";
const wrappedUrl = render(new Text(url, 2, 0));
assert.equal(select(wrappedUrl), url, "soft wrapping must not insert whitespace into URLs");
assert.equal(await tui.copyActiveSelectionToClipboard(), true);
assert.equal(clipboard.at(-1), url, "the configured clipboard receives the original URL");

for (const source of [
  "a real space at a word boundary must survive",
  "  real leading indentation must remain when text wraps",
  "multiple   spaces    at wrapping boundaries survive too",
  "abcdefghijklmnopqrst abcdefghijklmnopqrst",
  "abcdefghijklmnopqrstabcdefghijklmnopqrst",
  "first paragraph wraps across the display\nsecond paragraph also wraps across the display",
  "short line\nnext line wraps across the display and keeps its spaces",
  "a long paragraph that wraps and has trailing spaces   \nnext paragraph",
  "first paragraph wraps across the display\n\nlast paragraph preserves the empty line",
  "漢字の長い文章は画面の端で折り返しても空白を追加しません",
  "emoji 👩‍💻 and e\u0301 characters remain intact when text wraps",
]) {
  const lines = render(new Text(source, 2, 0));
  assert.equal(select(lines), source, JSON.stringify(source));
  assert.equal(select(lines, { row: lines.length - 1, col: 24 }, { row: 0, col: 2 }), source,
    "backward selections preserve the same source text");
  assert.ok(lines.every((line) => visibleWidth(line) === 24), "metadata must not affect display width");
}

const styled = render(new Text(`\x1b[31m${url}\x1b[0m`, 2, 0));
assert.equal(select(styled), url, "styling never enters copied text");
assert.equal(select(render(new Text(url, 2, 0, (text) => `\x1b[44m${text}\x1b[49m`))), url,
  "background padding is not source text");
const linked = render(new Text(`\x1b]8;;${url}\x07${url}\x1b]8;;\x07`, 2, 0));
assert.equal(select(linked), url, "OSC 8 hyperlinks retain exact URL text");
assert.equal(select(wrappedUrl, { row: 1, col: 2 }, { row: 2, col: 7 }), url.slice(20, 46),
  "partial selections copy only the selected graphemes");
assert.equal(select(["literal first line", "literal second line"], { row: 0, col: 0 }, { row: 1, col: 18 }),
  "literal first line\nliteral second line", "unannotated lines retain explicit newlines");
assert.ok(!stripTerminalSequences(wrappedUrl.join("")).includes("pi:copy"), "metadata is non-printing");
const theme = Object.fromEntries([
  "heading", "link", "linkUrl", "code", "codeBlock", "codeBlockBorder", "quote", "quoteBorder", "hr", "listBullet",
  "bold", "italic", "strikethrough", "underline",
].map((key) => [key, (text) => text]));
assert.equal(select(render(new Markdown(url, 2, 0, theme))), url, "Markdown URLs also copy without visual wraps");
const paragraph = "real   spaces in a long paragraph must survive the display wrapping";
assert.equal(select(render(new Markdown(paragraph, 2, 0, theme))), paragraph);
assert.equal(select(render(new Markdown(`- ${paragraph}`, 2, 0, theme))), `- ${paragraph}`,
  "a genuine list bullet remains, but continuation indentation does not");
const report = "**Built locally.** [Details](https://example.test/docs)\n\n```text\n    MACHINE → BROWSER\n    second row\n```";
const panel = new Markdown(report, 2, 0, { ...theme, codePanel: value => value });
for (const width of [20, 24, 80]) {
  const rows = render(panel, width);
  assert.equal(select(rows, { row: 0, col: 2 }, { row: rows.length - 1, col: width }), report,
    "a full report copies inline Markdown and the original code fence, not the language badge");
  const last = rows.findIndex(line => stripTerminalSequences(line).includes("second row"));
  assert.ok(last > 0);
  assert.equal(select(rows, { row: 0, col: 2 }, { row: last, col: 13 }),
    "**Built locally.** [Details](https://example.test/docs)\n\n```text\n    MACHINE → BROWSER\n    second\n```",
    "a selection ending inside a code panel keeps only selected code and is still fenced");
}
assert.ok(!panel.render(24).some(line => line.includes("pi:md-")), "Markdown metadata is fullscreen only");
const text = new Text(url, 2, 0);
for (const width of [12, 24, 60, 120, 24]) {
  const lines = render(text, width);
  assert.equal(select(lines, { row: 0, col: 2 }, { row: lines.length - 1, col: width }), url,
    `copy remains exact after resizing to ${width} columns`);
}
assert.equal(text.render(24).some((line) => line.includes("pi:copy")), false,
  "returning to ordinary rendering must not reuse a fullscreen cache");
assert.equal(select(render(text)), url, "fullscreen rendering must not reuse an ordinary cache");
for (const payload of ["not-json", "[]", '["wrong",0,""]', '[1,0,"hidden text"]']) {
  const line = `\x1b_pi:copy-start\x1b\\safe\x1b_pi:copy-end;${payload}\x1b\\`;
  assert.equal(select([line, "tail"], { row: 0, col: 0 }, { row: 1, col: 24 }), "safe\ntail",
    "invalid provenance falls back to literal rows without copying hidden payloads");
}
const other = "https://other.example.test/a-different-long-url-to-wrap";
assert.equal(select([wrappedUrl[0], render(new Text(other, 2, 0))[1]]), `${url.slice(0, 20)}\n${other.slice(20, 40)}`,
  "unrelated wrapped regions must not be silently joined");
assert.throws(() => withCopyTracking(() => { throw new Error("render failure"); }), /render failure/);
assert.equal(isCopyTrackingEnabled(), false, "render failures must restore ordinary rendering mode");

const editor = new Editor(tui, { borderColor: (line) => line, selectList: {} }, { paddingX: 2 });
const draft = "  a | literal │ very long editor line wraps here  \n\n  界🙂 é\n";
editor.setText(draft);
const draftRows = render(editor);
assert.match(stripTerminalSequences(draftRows[0]), /^─+$/);
assert.equal(select(draftRows, { row: 0, col: 0 }, { row: draftRows.length - 1, col: 23 }), draft,
  "the native editor copies draft characters and hard newlines, not its frame, cursor or padding");
assert.equal(select(draftRows, { row: 1, col: 4 }, { row: 1, col: 6 }), "a |", "literal pipes survive a partial selection");
assert.equal(editor.render(24).some((line) => line.includes("pi:copy")), false, "regular editors do not emit fullscreen copy metadata");

const table = new Markdown(
  "| Name | Long | Num |\n|:-----|------|----:|\n| 漢字 | wraps around at some arbitrary spaces │ and \\| | 12 |\n| next | | 4 |\n\nprose",
  2, 0, theme,
);
for (const width of [28, 52, 120, 28]) {
  const rows = render(table, width);
  const plain = rows.map(stripTerminalSequences);
  const grid = [...plain[0].matchAll(/[┌┬┐]/g)].map((match) => match.index);
  const bottom = plain.findIndex((line) => /^\s*└/.test(line));
  const header = 1;
  const body = plain.findIndex((line) => line.includes("漢字"));
  const point = (row, column) => ({ row, col: grid[column] + 2 });
  const from = point(header, 0);
  assert.equal(select(rows, { ...from, col: from.col + 1 }, { ...from, col: from.col + 2 }), "am");
  assert.equal(select(rows, { ...from, col: from.col + 2 }, { ...from, col: from.col + 1 }), "am");
  assert.equal(select(rows, point(body, 0), { ...point(body, 0), col: point(body, 0).col + 1 }), "漢",
    "dragging over a wide grapheme never splits it or copies its neighbor");
  assert.equal(select(rows, point(header, 0), point(header, 2)), "Name\tLong\tNum");
  assert.equal(select(rows, point(header, 0), point(body, 0)), "Name\n漢字");
  assert.equal(select(rows, point(header, 1), point(body, 1)), "Long\nwraps around at some arbitrary spaces │ and |");
  assert.equal(select(rows, point(body, 2), point(header, 0)), "Name\tLong\tNum\n漢字\twraps around at some arbitrary spaces │ and |\t12");
  assert.equal(select(rows, { row: 0, col: grid[0] }, { row: bottom, col: grid.at(-1) }),
    "Name\tLong\tNum\n漢字\twraps around at some arbitrary spaces │ and |\t12\nnext\t\t4");
  assert.match(select(rows, point(header, 0), { row: rows.length - 1, col: width - 1 }), /prose$/,
    "selecting across a table and prose still uses the ordinary linear selection");
}
const wrappedCell = render(new Markdown("| SQL file | Other |\n|---|---|\n| abcdefghijklmnopqrstuvwxyz | NOT-COPIED |", 0, 0, theme), 21);
const cellLines = wrappedCell.map(stripTerminalSequences);
const firstRow = cellLines.findIndex(line => line.includes("abc"));
const column = cellLines[firstRow].indexOf("abc");
const continuation = cellLines[firstRow + 1].slice(column, column + 2);
assert.match(continuation, /^[a-z]{2}$/);
const partial = select(wrappedCell, { row: firstRow + 1, col: column + 1 }, { row: firstRow, col: column + 1 });
const alphabet = "abcdefghijklmnopqrstuvwxyz";
assert.equal(partial, alphabet.slice(1, alphabet.indexOf(continuation) + continuation.length),
  "a backwards drag across a soft wrap stays in the cell and adds no spaces or neighbor text");
assert(!table.render(28).some((line) => line.includes("pi:table")), "table metadata is fullscreen only");
assert(!render(table, 9).some((line) => line.includes("pi:table")), "narrow raw-Markdown fallback is not a visual grid");
console.log("selection copy regressions passed");
