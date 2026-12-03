import { keyText } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** The upstream plan owns diagnostics. Frame only its collapsed preview. */
export function failurePanel(plan, title, theme, cancelled) {
  const role = cancelled ? "warning" : "error";
  const key = keyText("app.tools.expand");
  const hint = plan.expandHint && (key ? `${key} Show diagnostics` : "Expand for diagnostics");
  const content = new Text([
    theme.fg("text", plan.expanded[0]),
    ...plan.collapsed.map(line => theme.fg("dim", line)),
    ...(hint ? [theme.fg("muted", hint)] : []),
  ].join("\n"), 0, 0);
  let selection;
  return {
    ownsResultBackground: true,
    invalidate() { content.invalidate(); },
    getSelectionLayout() { return selection; },
    render(width) {
      if (width < 6) { selection = undefined; return content.render(width); }
      const paint = theme.panelPaint(role);
      const inner = width - 4, label = truncateToWidth(` ${title} `, width - 3, "…");
      const lines = [paint.rule("╭─") + paint.title(label) + paint.rule("─".repeat(width - 3 - visibleWidth(label)) + "╮")];
      for (const line of content.render(inner)) {
        lines.push(paint.rule("│") + paint.body(" " + line + " ".repeat(Math.max(0, inner - visibleWidth(line))) + " ") + paint.rule("│"));
      }
      lines.push(paint.rule("╰" + "─".repeat(width - 2) + "╯"));
      selection = { component: content, width: inner, outerWidth: width, lines, left: 2, top: 1, bottom: 1 };
      return lines;
    },
  };
}
