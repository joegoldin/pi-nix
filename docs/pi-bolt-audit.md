# Pi-Bolt release verification and security review

## Current pin: 1.4.9

Release commit `836911bcdeb8c22069b8ef4ad599363c189ed965` ships Pi 1.10.0. The new manifest passed Ed25519 verification with the previously verified release key. The JIT executable archive, compiler kit, and runtime for each of `darwin-arm64`, `linux-arm64`, and `linux-x64` matched the signed manifest and passed GitHub attestation verification restricted to the release workflow, this tag, and this source commit. These checks establish provenance, not an independent security review of changes since 1.4.1.

## Historical review: 1.4.1

Scope: `opensec-git/Pi-Bolt` at `6fdcb5d915c7a158d1d489dbcdf663965b5a32d0` (tag `bolt-v1.4.1`). Its upstream Pi ancestor is `1a6ac0bd5f435e21e35f1f9314ac24765664820d` (`v1.9.0`). The baseline for this branch is pi-nix `3c7362fc`, with patched Pi 1.7.0 on Nix Bun. This is a targeted source and provenance review, not a malware certificate or reproducible build.

**Disposition:** isolated trials only. No evidence of automatic prompt or credential uploads to OpenSec was identified in the reviewed paths. Do not infer equal process hardening from that result.

- On macOS, `scripts/lib/darwin-launcher.c:74–98` starts a child-process helper and explicitly requests no address slide for the main executable. The Bun Pi runtime installed on the reviewed Mac is a PIE executable. This difference matters if the native runtime ever has a memory-safety bug. It does not disable ASLR for the entire system. Both Bolt variants use the launcher; selecting JIT-off is not a fix.
- The trust base includes changes to Bun and JavaScriptCore, not just a JS bundle (`sources.json:2–17`). The packaged signing identity of the Darwin executable is ad hoc, not an Apple Developer ID. Artifact provenance establishes which workflow produced the bytes; it does not establish the absence of malicious code in them.
- `packages/coding-agent/src/core/settings-manager.ts:1082–1086` requires explicit global opt-in for remote control. The remote control service can listen on the LAN and use a Cloudflare tunnel. The updater is off by default; `packages/coding-agent/src/pi-bolt-auto-update.ts:129–136` checks the disable flags. Version checking and automatic installation are distinct. The Nix wrapper disables both and never runs the installer.
- Bolt uses Pi's agent directory unless configured otherwise. Neither build sandboxes its own extensions. Inlining an extension does not make it trusted: it still runs in the agent process and can start children or import code at run time. Do not supply an actual `auth.json`, real repository, credential-bearing environment, SSH/agent socket or real home for the trial.
- The root npm lockfile adds `uqr@0.1.3`; the pre-existing registry entries retain their integrity values. This does not cover the native build chain. `.github/workflows/runtime.yml:93–108` bootstraps tools from network sources, and `.github/workflows/release.yml:147–208` has explicit digest exceptions for historical runtimes. This review did not establish that an exception was used for this release.

## Plugin releases

The independent reviewer compared all five packages in `extensions.json` with their published repository tags and npm artifacts. Only `pi-lens` changed. The npm registry signatures and archive hashes matched for all five. The reviewer verified Sigstore provenance for Lens, Synthetic, and Umans. Web Access and MCP Adapter did not advertise a provenance attestation.

| Plugin | Reviewed release | Relevant trust boundary |
| --- | --- | --- |
| pi-web-access | 0.48.0 | Search and media features can send queries or files to external providers. Browser cookie access is opt-in. The published CLI and entry bundle are not checked into the release tag; a reproducible build was not verified. |
| pi-lens | 4.6.0 | Runs project tools and language servers. Review project configuration before allowing tools to execute. |
| pi-mcp-adapter | 7.0.1 | Can launch configured stdio servers and credential commands. Trust the config and server independently. |
| @aliou/pi-synthetic | 0.32.2 | Uses authenticated provider endpoints and declares exact Pi AI, Chord, and Durable 1.5.0 peers. Loading its factory does not test those APIs on 1.9.0. |
| pi-provider-umans | 1.5.1 | The configured base URL receives provider requests. The package is available but not enabled in the reviewed profile. |

The review found no evidence of malicious behavior in the inspected paths. It was static: the reviewer did not run downloaded code, exercise providers, or audit every transitive dependency.

## Artifact checks

The release's `SHA256SUMS.sig` verified against `keys/release.pub` from the tagged tree. For each pi-nix target, the JIT archive, matching compile kit and runtime matched that manifest and passed GitHub attestation verification restricted to the release workflow, exact tag and source digest. For the Darwin default (non-JIT) archive, the checksum and release attestation passed too. The fixed-output hashes of the nine JIT build inputs are in `coding-agent/bolt-release.nix`. Repeat both signature and attestation checks before changing any pin; a hash alone does not identify who supplied it.

The independent reviewer used static inspection only. No full native dependency audit, traffic capture, bit-for-bit rebuild, or platform-wide behavioral equivalence has been established. The actual daily-driver configuration must not be used as the test environment.
