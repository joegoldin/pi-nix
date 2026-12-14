# pi-nix

I use this flake to build [Pi](https://github.com/earendil-works/pi), the terminal coding agent, for Linux and Apple Silicon Macs. It’s a fork of [lukasl-dev/pi.nix](https://github.com/lukasl-dev/pi.nix), which supplies the Nix packages, Home Manager and NixOS modules, and Linux jail. This fork builds from a pinned [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt) source tree and adds the fullscreen interface, packaged extensions, and a choice of runtimes.

## Run Pi or build a profile

With Nix and flakes enabled, try the standalone Bun build:

```fish
nix run github:joegoldin/pi-nix#coding-agent-bun -- --version
```

Omit `-- --version` to open a session. Without `#coding-agent-bun`, Nix selects the separate npm build. At the Pi 1.10.0 pin its x86-64 Linux build fails in schema generation when it starts Biome. Neither standalone executable loads my Nix profile. For the launcher with my skills, working rules, and extensions already configured, run `nix run github:joegoldin/agent-skills#pi` instead.

A profile controls what the `pi` command starts. For example, with `pi-nix` in your flake inputs, this Home Manager module adds the custom terminal interface:

```nix
{ inputs, ... }:
{
  imports = [ inputs.pi-nix.homeManagerModules.coding-agent ];
  programs.pi.coding-agent = {
    enable = true;
    custom.enable = true;
    settings.tuiMode = "fullscreen";
  };
}
```

With that profile, press `?` at an empty prompt for the keyboard guide. `/changes` shows the working-copy diff without staging it. `/jobs` opens background job logs; `/result` returns to the agent’s report. A job can exit successfully without answering the question you asked.

## How the build fits together

[`VERSION.json`](VERSION.json) identifies the Pi source and Bolt release. [`extensions.json`](extensions.json) pins external extensions; [pi-custom](packages/extensions/pi-custom/README.md) and [pi-permissions](packages/extensions/pi-permissions/README.md) live in this repo. The [module](coding-agent/extra-options.nix) turns your selections into a launcher with the executable, tools, and extension settings it needs. At launch it merges declared Pi settings into `settings.json`. An interactive model choice lasts until the next launch if Nix declares a different value.

The module defaults to Bun. Set `programs.pi.coding-agent.runtime = "bolt";` to compile the selected extensions into a native Pi-Bolt executable. Keep the configured launcher: the binary alone doesn’t supply the skills, helper programs, or permission settings. You can build the profile’s `installedPackage` and try it before activating a host. An explicit `package` override takes precedence over `runtime`.

My [agent-skills profile](https://github.com/joegoldin/agent-skills/blob/main/modules/pi-profile.nix) enables the statusline, peer messaging, and Auto mode. My [dotfiles](https://github.com/joegoldin/dotfiles/blob/main/modules/ai/pi.nix) import that profile, select Bolt, and supply the voice recorder and paths to credentials. To change how Pi draws a job card, change this repo. To change which recorder one machine uses, change the host. Build or publish the Pi change first, then pin it in its consumers; updating a pin doesn’t switch the running host.

## Start here

| What you need | Read |
| --- | --- |
| Install a profile, use a binary cache, or look up an option | [Home Manager example](docs/configuration.md#home-manager), [runtime options](docs/configuration.md#settings-and-runtime), and [cache settings](docs/configuration.md#binary-cache) |
| Review changes, copy a table, or dictate a prompt | [Using fullscreen Pi](docs/using-pi.md), including [dictation](docs/using-pi.md#dictation) |
| Build the native launcher without switching a host | [Pi-Bolt builds](docs/pi-bolt.md) and [replacement gates](docs/pi-bolt.md#replacement-gates) |
| Understand a permission prompt or isolate a session | [How a tool call is decided](packages/extensions/pi-permissions/README.md#how-a-tool-call-is-decided) and [the Linux jail](docs/jail.md) |
| Change a card, shortcut, or terminal alert | [Interface owners](docs/INTERFACE.md) and [who sends notifications](docs/PROGRAM-STATUS.md#notification-ownership) |
| Update Pi or its extensions | [Updating the pins](docs/REBASING.md#update-the-pins) and [rebasing on upstream](docs/REBASING.md#procedure) |

See [Attribution](ATTRIBUTION.md) for upstream projects and component credits.
