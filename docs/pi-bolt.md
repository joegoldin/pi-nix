# Building the Pi-Bolt candidate

`packages.<system>.coding-agent-bolt` packages the JIT release. It is a build input for the extension compiler, not a replacement for the configured `pi` launcher. Read [the security comparison](pi-bolt-audit.md) before a trial.

`programs.pi.coding-agent.boltCandidate` builds the extension set selected by a Home Manager configuration. It combines the module's `--extension` entries, the statusline, and `settings.packages` and `settings.extensions`. The compiler reads only those store inputs and an empty temporary home, not the user's mutable agent directory. Keep the source packages installed at their immutable paths: Bolt matches the compiled factories to the original extension files on startup. It does not replace the settings, skills, prompts, assets or helper programs those packages provide. A project-local extension that isn't in the Nix profile is not part of this build.

For an isolated build of just the native release (does not install it):

```fish
nix build --option sandbox true --option sandbox-fallback false --no-link .#coding-agent-bolt
```

For a trial of the complete launcher, set `programs.pi.coding-agent.runtime = "bolt"` in an isolated module evaluation and build `installedPackage` without activating it. Bun remains the default. For the native executable alone, build `boltCandidate` from the consuming module evaluation. The same builder is available as `packages.<system>.coding-agent-bolt.withExtensions { packages = [ ... ]; extensions = [ ... ]; }`. `packages` names pinned package roots; `extensions` can select individual entrypoints. The selected inputs are required at build time. The result's `share/pi-bolt/compiled-extensions.json` records which factories actually loaded in the build check. A skipped extension, runtime fallback, or factory that never loaded fails the derivation. A successful compile proves loading, not that every feature behaves correctly.

## Host compatibility

Target the Pi version shipped by the tagged Bolt release: `bolt-v1.4.9` contains Pi `1.10.0`. `VERSION.json` records both identities. The SDK build produces the native compile kit from the same patched workspace. It uses the signed release kit for its build settings and training profile, not for application code. For example, `pi-custom` calls the patched `setChatProjection` on TUI session start even when chat view is off. A successful factory load will not catch that failure.

The npm `latest` tag is not a host compatibility guarantee: `@aliou/pi-synthetic` 0.32.2 still declares exact 1.5.0 peers for Pi AI, Chord, and Durable. Test provider behavior separately before switching runtimes.

## Replacement gates

- Verify the core patches and model/provider overrides in the native executable, including the source port of the thinking renderer.
- Keep the configured launcher and its extension config-file writer, entrypoint ordering, environment, and isolation. Do not set `package` to the raw Bolt output as a shortcut. Test an expected permission denial end to end with harmless fixtures and without a real provider account.
- Keep the SDK tree for consumers that import `lib/node_modules` and verify that its behavior matches the native executable. Preserve Pi Manager's check against the actual installed CLI: Bolt's `--version` includes the Bolt version, platform and JIT mode in addition to the Pi version.
- Test the installed launcher on all supported targets with the same profile. Do not claim the published Node speedup for an installation currently running on Bun.
