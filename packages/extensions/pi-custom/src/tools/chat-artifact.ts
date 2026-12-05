import { Image, type ImageTheme } from "@earendil-works/pi-tui";
import type { ChatTurn } from "./chat-view.ts";

/** The controller must authorize and load the bytes; this renderer does no I/O. */
export function chatScreenshot(turn: ChatTurn, ref: string, bytes: Uint8Array, theme: ImageTheme) {
	if (!turn.artifacts?.some(a => a.ref === ref) || bytes.length < 33 || bytes.length > 2 * 1024 * 1024) return;
	const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (png.readBigUInt64BE(0) !== 0x89504e470d0a1a0an || png.readUInt32BE(8) !== 13 || png.toString("ascii", 12, 16) !== "IHDR") return;
	const widthPx = png.readUInt32BE(16), heightPx = png.readUInt32BE(20);
	if (!widthPx || !heightPx || widthPx * heightPx > 8_000_000) return;
	return new Image(png.toString("base64"), "image/png", theme, { maxWidthCells: 52, maxHeightCells: 14 }, { widthPx, heightPx });
}
