# Attribution

This flake is a fork of [lukasl-dev/pi.nix](https://github.com/lukasl-dev/pi.nix). The [packaging license](LICENSE) retains Lukas’s MIT notice. The flake builds [Pi](https://github.com/earendil-works/pi) from [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt); [the release review](docs/pi-bolt-audit.md) describes the source and binary inputs.

Two local extensions carry upstream code:

- [pi-custom’s credits](packages/extensions/pi-custom/ATTRIBUTION.md) distinguish the MIT-licensed Intercom broker port from the projects that informed the interface.
- [pi-permissions’ credits](packages/extensions/pi-permissions/ATTRIBUTION.md) identify the two vendored engines, their licenses, and the changes made here.

[`extensions.json`](extensions.json) records the separately packaged extensions and their versions. Packaging a dependency here does not change its license.
