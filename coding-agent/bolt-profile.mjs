import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// A package root on Pi's --extension command line is a manifest, not a folder
// of loose extensions. Bolt's compiler needs that distinction in settings.json.
export function compileSettings({ packages, extensions }) {
  const roots = new Set(packages);
  const files = new Set();
  for (const entry of extensions) {
    if (/^[!+-]|^builtin:/.test(entry)) {
      files.add(entry);
      continue;
    }
    if (!entry.startsWith("/nix/store/")) throw new Error(`not a pinned extension: ${entry}`);
    if (statSync(entry).isDirectory() && existsSync(join(entry, "package.json"))) {
      roots.add(entry);
      continue;
    }
    // Only promote a file to its package when doing so would load exactly
    // the same entry. Hosts can deliberately select one of several factories.
    let dir = dirname(entry);
    let root;
    while (dir.startsWith("/nix/store/")) {
      const manifest = join(dir, "package.json");
      if (existsSync(manifest)) {
        const declared = JSON.parse(readFileSync(manifest, "utf8")).pi?.extensions;
        if (declared?.length === 1 && resolve(dir, declared[0]) === entry) root = dir;
        break;
      }
      dir = dirname(dir);
    }
    if (root) roots.add(root);
    else files.add(entry);
  }
  for (const root of roots) {
    if (typeof root !== "string" || !root.startsWith("/nix/store/")) {
      throw new Error(`build-time packages must be pinned Nix paths: ${JSON.stringify(root)}`);
    }
  }
  return { packages: [...roots], extensions: [...files] };
}

const [input, output] = process.argv.slice(2);
writeFileSync(output, JSON.stringify(compileSettings(JSON.parse(readFileSync(input, "utf8")))));
