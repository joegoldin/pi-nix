# Building the Pi-Bolt candidate

`packages.<system>.coding-agent-bolt` packages the JIT release. It is a build input for the extension compiler, not a replacement for the configured `pi` launcher. Read [the security comparison](pi-bolt-audit.md) before a trial.

`programs.pi.coding-agent.boltCandidate` builds the extension set selected by a Home Manager configuration. It combines the module's `--extension` entries, the statusline, and `settings.packages` and `settings.extensions`. The compiler reads only those store inputs and an empty temporary home, not the user's mutable agent directory. Keep the source packages installed at their immutable paths: Bolt matches the compiled factories to the original extension files on startup. It does not replace the settings, skills, prompts, assets or helper programs those packages provide. A project-local extension that isn't in the Nix profile is not part of this build.

For an isolated build of just the native release (does not install it):

```fish
nix build --option sandbox true --option sandbox-fallback false --no-link .#coding-agent-bolt
```

For a configured build, build `boltCandidate` from the consuming module evaluation. The same builder is available as `packages.<system>.coding-agent-bolt.withExtensions { packages = [ ... ]; extensions = [ ... ]; }`. `packages` names pinned package roots; `extensions` can select individual entrypoints. The selected inputs are required at build time. The result's `share/pi-bolt/compiled-extensions.json` records which factories actually loaded in the build check. A skipped extension, runtime fallback, or factory that never loaded fails the derivation. A successful compile proves loading, not that every feature behaves correctly.

## Host compatibility

Target the Pi version shipped by the tagged Bolt release: `bolt-v1.4.1` contains Pi `1.9.0`. `VERSION.json` records both identities. The native compile kit and the source-built SDK are separate: regenerating locks and models from the Bolt tag does not put the repo's patches into the native executable. For example, `pi-custom` calls the patched `setChatProjection` on TUI session start even when chat view is off. A successful factory load will not catch that failure.

The npm `latest` tag is not a host compatibility guarantee: `@aliou/pi-synthetic` 0.32.2 still declares exact 1.5.0 peers for Pi AI, Chord, and Durable. Test provider behavior separately before switching runtimes.

## Replacement gates

- Port the core patches and model/provider overrides before AOT compilation. The prebuilt kit contains stock Bolt's Pi, not this repo's patched Pi. In particular the stock kit cannot retain the post-install edits to `assistant-message.js`.
- Keep the configured launcher and its extension config-file writer, entrypoint ordering, environment, and isolation. Do not set `package` to the raw Bolt output as a shortcut. Test an expected permission denial end to end with harmless fixtures and without a real provider account.
- Keep the SDK tree for consumers that import `lib/node_modules` and verify that its behavior matches the native executable. Preserve Pi Manager's check against the actual installed CLI: Bolt's `--version` includes the Bolt version, platform and JIT mode in addition to the Pi version.
- Test the installed launcher on all supported targets and measure ready-to-type, session resume and RPC initialization with the same profile. Do not claim the published Node speedup for an installation currently running on Bun.
