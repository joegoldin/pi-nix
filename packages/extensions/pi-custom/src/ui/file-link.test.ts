import { expect, test } from "bun:test";
import { getCapabilities, setCapabilities, stripTerminalSequences } from "@earendil-works/pi-tui";
import { fileLink } from "./file-link.ts";

test("local links encode filenames, preserve copy text and degrade to their plain labels", () => {
	const prior = getCapabilities();
	try {
		setCapabilities({ ...prior, hyperlinks: true });
		const link = fileLink("artifact", "a #?.txt", "/project");
		expect(link).toContain("file:///project/a%20%23%3F.txt");
		expect(stripTerminalSequences(link)).toBe("artifact");
		expect(fileLink("old session", "relative-without-a-base")).toBe("old session");
		setCapabilities({ ...prior, hyperlinks: false });
		expect(fileLink("artifact", "/project/file")).toBe("artifact");
	} finally { setCapabilities(prior); }
});
