import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [modules, pinned] = process.argv.slice(2);
const { DefaultResourceLoader } = await import(`${modules}/@earendil-works/pi-coding-agent/dist/core/resource-loader.js`);
const agentDir = join(process.env.HOME, ".pi/agent");
const cwd = join(process.env.TMPDIR, "project");
mkdirSync(agentDir, { recursive: true });
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [pinned] }));
for (const [root, names] of [[process.env.HOME, ["example", "personal", "ambiguous"]], [cwd, ["ambiguous", "project-only"]]]) {
  for (const name of names) {
    const dir = join(root, ".agents/skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Local copy.\n---\nBody`);
  }
}
const loader = new DefaultResourceLoader({ cwd, agentDir, noExtensions: true });
for (const trusted of [false, true]) {
  await loader.reload({ resolveProjectTrust: async () => trusted });
  const { skills, diagnostics } = loader.getSkills();
  const winner = skills.find(s => s.name === "example");
  assert.equal(winner.description, "Pinned copy.");
  assert.equal(winner.filePath, join(pinned, "skills/example/SKILL.md"));
  assert.equal(skills.filter(s => s.name === "example").length, 1);
  assert.ok(skills.some(s => s.name === "personal"));
  assert.equal(skills.some(s => s.name === "project-only"), trusted);
  assert.deepEqual(diagnostics.map(d => d.collision?.name), trusted ? ["ambiguous"] : []);
}
