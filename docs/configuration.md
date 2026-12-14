# Configure the Pi launcher

The default flake package starts Pi without a Nix profile. Import a module to set defaults, install extensions, or build a launcher for a host. Examples below assume the flake input is named `pi-nix`. The modules support `x86_64-linux`, `aarch64-linux`, and `aarch64-darwin`, not Intel macOS. If you supply your own nixpkgs, set `inputs.pi-nix.inputs.nixpkgs.follows = "nixpkgs";` in your flake.

## Home Manager

```nix
{ inputs, pkgs, ... }:
{
  imports = [ inputs.pi-nix.homeModules.default ];

  programs.pi.coding-agent = {
    enable = true;
    systemPrompt = ./SYSTEM.md;
    extensionPackages = with inputs.pi-nix.packages.${pkgs.stdenv.hostPlatform.system}; [
      ext-pi-web-access
    ];
    custom.enable = true;
    statusline.enable = true;
  };
}
```

For a NixOS system module use `nixosModules.coding-agent` instead. For the shared skills and working rules, use the [agent-skills installation guide](https://github.com/joegoldin/agent-skills/blob/main/docs/install.md); it imports the base Pi module for you.

## Settings and runtime

`programs.pi.coding-agent.settings` is merged into the agent directory’s `settings.json` at launch. Pi can still write the file. If you declare a model in Nix and choose a different one interactively, the declared value wins next launch. `systemPrompt` replaces the stock prompt; `rules` appends instructions. `extensionPackages` takes packaged extensions, including the entrypoints and assets in each package’s `passthru`.

The module defaults to Bun. Set `runtime = "bolt"` to compile the selected extension set into Pi-Bolt. An explicit `package` overrides that choice. `boltCandidate` is the native executable with those extensions; `installedPackage` is the configured launcher. See [build and test Bolt](pi-bolt.md) for checking the actual profile without activation.

For the complete list of options, types, and defaults, build the reference from the same checkout as your module:

```fish
nix build .#docs-md
```

Open `result/index.md`, or build `.#docs-html` for HTML. The option declarations live in [options.nix](../coding-agent/options.nix) and [extra-options.nix](../coding-agent/extra-options.nix). The following distinctions matter when reading them:

| Setting | What changes |
| --- | --- |
| `custom.enable`, `messaging.enable` | The first loads pi-custom. The second configures its Intercom tool; it requires the first. The base module defaults to waking for replies, including verified follow-ups from the launching parent. A profile can choose differently. A wake-up grants no tool permissions. See [peer messaging](../packages/extensions/pi-custom/src/intercom/README.md). |
| `minimap.enable` | Installs the sidebar, not a visible panel in every session. New chats start with it closed. Use `/minimap on` to open it. |
| `voice.enable`, `voice.audiomemo` | Loads `ext-pi-voice` and uses the specified AudioMemo package to record. Device, backend, and key-file paths belong to the host. See [dictation](using-pi.md#dictation). |
| `autoMode.enable` | Enables the guard in [pi-permissions](../packages/extensions/pi-permissions/README.md). Permission rules, deterministic checks, and the classifier have distinct roles. A classifier failure blocks; a hard restriction cannot be approved. |
| `autoMode.allow`, `soft_deny`, `hard_deny`, `environment`, `protectedPaths` | Under `autoMode`, `null` leaves the package default alone. A list replaces that section, even if empty. Include `$defaults` to retain its defaults alongside additions. Environment entries describe the machine; they do not authorize actions. |
| `jail.enable`, `sandbox.enable` | The Linux jail uses bubblewrap. The separate experimental Darwin Seatbelt profile is off by default and its enforcement has not been verified. See [sandbox boundaries](jail.md). |
| `statusline.enable` | Sets environment variables for agent-statusline. Use the attribute-set form of `environment`; a shell environment file cannot merge with these settings. Terminal-owned alerts are separate. |

For a permission change, start with the [decision order](../packages/extensions/pi-permissions/README.md#how-a-tool-call-is-decided). The module exports the policy as `PI_AUTOMODE_SETTINGS_JSON`, not as Pi settings. The engine tests (`permissions-upstream`) and [historical acceptance run](automode-acceptance.md) answer different questions: a past result does not verify a new profile. For messaging changes, `intercom-smoke` tests the broker and `intercom-delegation` exercises launch grants with separate Pi processes. The [jail socket probe](../scripts/verify-jail-socket.sh) needs a Linux host with user namespaces; an in-process test cannot establish that two jails can talk.

## MCP servers

To use the adapter instead of Pi’s built-in MCP client, while keeping codemode:

```nix
programs.pi.coding-agent = {
  extensionPackages = [ inputs.pi-nix.packages.${pkgs.stdenv.hostPlatform.system}.ext-pi-mcp-adapter ];
  settings.extensions = [ "-builtin:mcp" ];
  settings.defaultTools = [ "+codemode" ];
};
```

The adapter reads shared `.mcp.json` files and Pi's existing `mcp.json` files;
no server definitions need copying. Adapter-specific settings belong in
`mcp-adapter.json`. Project servers retain the adapter's trust/approval checks.
Codemode can call `tools.mcp(...)`; adapter 7 removed the separate `mcpScript`
tool. Semantic search and extraction remain opt-in: configure
`settings.semanticSearch` or `settings.extraction` explicitly in
`mcp-adapter.json` before sharing metadata or results with a model provider.
Permission extensions see proxy calls, not each underlying MCP tool's
native identity. Existing built-in OAuth sign-ins require the adapter's import
flow; the two clients do not share subsequent sign-ins or sign-outs.

## Upgrading an existing profile

Remove old `notifications.*` options and `ext-pi-notify` entries. Pi reports activity to the terminal instead; [Rex decides when to alert](PROGRAM-STATUS.md#notification-ownership). Remove `ext-pi-subagents` too: the fleet UI and `@agent:` references no longer exist. Use ordinary [peer sessions](using-pi.md#peers-and-side-conversations) for parallel work; `@session:` still references a saved conversation.

## Binary cache

To use the project’s caches, review and accept the flake configuration, or add the substituters and their public keys to your Nix settings:

```nix
nix.settings = {
  extra-substituters = [
    "https://pi.cachix.org"
    "https://nix-community.cachix.org"
  ];
  extra-trusted-public-keys = [
    "pi.cachix.org-1:lGeoGJaZ5ZDabuRzkcD5EBTNnDM4HJ1vqeOxlWk1Flk="
    "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
  ];
};
```
