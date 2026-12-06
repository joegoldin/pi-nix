import { createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Attachment, SessionInfo } from "./broker/types.ts";

export const STOP = "pi-disposable-stop-v1";
export const OWNER = "peer-lifecycle-owner";
export function newOwner(parent: string, child: string) {
	const {publicKey, privateKey} = generateKeyPairSync("ed25519");
	const flag = JSON.stringify([parent, child, publicKey.export({type: "spki", format: "der"}).toString("base64")]);
	return {flag, privateKey};
}
export function readOwner(flag: unknown, child: string) {
	if (typeof flag !== "string" || flag.length > 1024) return;
	try {
		const [parent, id, key] = JSON.parse(flag);
		if (typeof parent !== "string" || !parent || id !== child) return;
		const publicKey = createPublicKey({key: Buffer.from(key, "base64"), type: "spki", format: "der"});
		if (publicKey.asymmetricKeyType === "ed25519") return {parent, publicKey};
	} catch { /* A malformed opt-in grants nothing. */ }
}
export function stopReceipt(key: KeyObject, target: SessionInfo, block: string): Attachment {
	const payload = JSON.stringify([STOP, target.id, target.endpointEpoch, target.pid, block, Date.now()]);
	return {type: "context", name: STOP, content: JSON.stringify([payload, sign(null, Buffer.from(payload), key).toString("base64")])};
}
/** Peer text is never authority. Only the launcher's in-memory key can sign for this live endpoint. */
export function validStop(flag: unknown, parent: string, self: SessionInfo, ctx: ExtensionContext, attachment: Attachment) {
	const id = ctx.sessionManager.getSessionId(), owner = readOwner(flag, id);
	if (!owner || owner.parent !== parent || ctx.mode !== "tui" || self.id !== id || self.pid !== process.pid || !self.endpointEpoch || !self.rex?.blockId || attachment.name !== STOP || attachment.content.length > 2048) return false;
	try {
		const [payload, signature] = JSON.parse(attachment.content);
		const [verb, child, epoch, pid, block, timestamp] = JSON.parse(payload);
		return verb === STOP && child === id && epoch === self.endpointEpoch && pid === process.pid && block === self.rex.blockId &&
			Number.isSafeInteger(timestamp) && timestamp <= Date.now() && Date.now() - timestamp < 10_000 && verify(null, Buffer.from(payload), owner.publicKey, Buffer.from(signature, "base64"));
	} catch { return false; }
}
