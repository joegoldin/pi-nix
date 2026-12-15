import { spawn } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface Job {
	cwd: string;
	shell: string;
	command: string;
	append(data: Buffer): void;
}

// Only SGR can cross into Pi. In particular, do not replay OSC links, clipboard
// commands, cursor moves or mode changes from the inner terminal.
export function screen(data: string): string[] {
	return data.replace(/\x1b\[[0-9;:]*m|[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
		match => match.length > 1 ? match : "").split("\n");
}

function startTerminal(host: string, { cwd, shell, command, append }: Job) {
	const child = spawn(host, [shell, "-c", command], { cwd, detached: true, stdio: "pipe" });
	let pending = false;
	let lines: string[] = [];
	const header = Buffer.alloc(5);
	let used = 0;
	let body: Buffer | undefined;
	child.stdin.on("error", () => { pending = false; }); // A resize can race job exit.
	child.stdout.on("data", (chunk: Buffer) => {
		// A frame can span many pipe reads. Copy each byte only once.
		let offset = 0;
		while (offset < chunk.length) {
			const dest = body ?? header;
			const n = chunk.copy(dest, used, offset);
			offset += n;
			used += n;
			if (used < dest.length) return;
			used = 0;
			if (!body) {
				const size = header.readUInt32BE(1);
				if (size > 16 * 1024 * 1024) { child.stdin.destroy(); return; }
				body = Buffer.allocUnsafe(size);
				if (size) continue;
			}
			const kind = String.fromCharCode(header[0]);
			if (kind === "D") append(body);
			else {
				pending = false;
				if (kind === "F") lines = screen(body.toString());
			}
			body = undefined;
		}
	});
	return {
		child,
		read(width: number, height: number) {
			if (!pending && child.stdin.writable && child.exitCode === null && !child.signalCode) {
				const request = Buffer.alloc(4);
				request.writeUInt16BE(Math.min(512, width));
				request.writeUInt16BE(Math.min(256, height), 2);
				pending = true;
				child.stdin.write(request);
			}
			return lines;
		},
	};
}

export default function terminal(pi: ExtensionAPI) {
	const host = process.env.PI_TERMINAL_HOST;
	if (!host) return;
	pi.events.on("pi-custom:background-terminal", data => {
		const request = data as { provide(start: (job: Job) => ReturnType<typeof startTerminal>): void };
		request.provide(job => startTerminal(host, job));
	});
}
