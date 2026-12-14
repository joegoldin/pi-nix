import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { expect, it } from "bun:test";
import { type InboundDetails, messageComponent } from "./render.ts";

const details = {
	from: { id: "worker", name: "review-peer" },
	message: { content: { text: "Worker needs attention.\n" + "More context. ".repeat(30) + "END_OF_MESSAGE" } },
} as InboundDetails;
const theme = { bold: (s: string) => s, italic: (s: string) => s, fg: (_slot: string, text: string) => text };

it("keeps collapsed peer messages compact without repeated expansion instructions", () => {
	const draw = (expanded: boolean, width: number) => messageComponent({ ...details, replyCommand: "intercom reply" }, { expanded }, theme).render(width);
	for (const width of [12, 32, 60, 180]) {
		const lines = draw(false, width);
		expect(lines).toHaveLength(2);
		expect(stripTerminalSequences(lines[1]!)).toEndWith("…");
		expect(lines.every(row => visibleWidth(row) <= width)).toBe(true);
		expect(lines.join("\n")).not.toContain("END_OF_MESSAGE");
	}
	expect(draw(true, 60).join("\n")).toContain("END_OF_MESSAGE");
	expect(draw(true, 60).join("\n")).toContain("To reply: intercom reply");
});

it("delegates primary clicks to native expansion without swallowing scrolling or other buttons", () => {
	let toggles = 0;
	const component = messageComponent(details, { expanded: false, toggleExpanded: () => toggles++ }, theme);
	const click = { type: "click", button: "left", x: 1, y: 1, screenX: 1, screenY: 1, width: 60, height: 3, shift: false, alt: false, ctrl: false } as const;
	expect(component.handleMouse?.(click)).toEqual({ handled: true, render: true });
	expect(toggles).toBe(1);
	expect(component.handleMouse?.({ ...click, button: "right" })).toBeUndefined();
	expect(component.handleMouse?.({ ...click, type: "wheel", button: "none", wheelDelta: 1 })).toBeUndefined();
	expect(toggles).toBe(1);
	expect(messageComponent(details, { expanded: false }, theme).handleMouse?.(click)).toBeUndefined();
});


it("clips a long peer name by columns without hiding who sent it on expansion", () => {
	const from = { id: "worker", name: "資料".repeat(30) + "PEER_END" };
	const card = (expanded: boolean) => messageComponent({ ...details, from }, { expanded }, theme).render(27).map(stripTerminalSequences);
	expect(card(false)[0]).toMatch(/receive ← .*…$/);
	expect(card(false)).toHaveLength(2);
	expect(card(true).join("").replaceAll(" ", "")).toContain("PEER_END");
});
