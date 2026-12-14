# The pi jail

`programs.pi.coding-agent.jail.enable = true` wraps pi in bubblewrap via
jail.nix. Linux only; upstream throws on Darwin.

Upstream's default is `[ network mount-cwd ]`, which reaches a model API and
edits the working directory and nothing else: no git, no node, no dbus. pi-nix
widens it. The widening arrives as `lib.mkDefault` from
`coding-agent/extra-options.nix`, not as an edit to the option's own default,
so the generated option default still shows upstream’s two entries. The [module](../coding-agent/extra-options.nix) carries the full package and mount lists.

A plain `jail.permissions` definition takes priority over the module’s `mkDefault` list. If you replace it and use dictation, include `voice.jailPermissions` so the recorder can reach the audio socket and its config files.

## What the default grants

| Permission | Why |
| --- | --- |
| `network` | Model API access. |
| `mount-cwd` | The working directory, read-write. |
| `add-pkg-deps [...]` | The toolchain pi shells out to: git, openssh, make, jq, node, python3, ripgrep, fd, gh. |
| `try-readonly ~/.1password/agent.sock` | Agent-backed SSH and commit signing. |
| `try-readonly ~/.ssh/known_hosts`, `known_hosts2`, `config` | Host-key verification and per-host config. |
| `try-fwd-env SSH_AUTH_SOCK` | So git finds the agent. |

Set `jail.nixAccess = true` only if the agent needs Nix. This exposes the whole store read-only and the daemon socket read-write. The agent can then build and run programs beyond the toolchain listed above. The default is off.

On macOS, `sandbox.enable` selects a separate experimental Seatbelt profile. It restricts writes and excludes selected credential paths from reads; it does not give the Linux jail’s isolation. Checking the generated profile on Linux is not a test of enforcement on a Mac.

## What it deliberately does not grant

`~/.ssh/id_*`. This mirrors `dotfiles/modules/ai/claude.nix`, where the same
four paths are the entire `extraSandbox.filesystem.allowRead` list and private
keys are omitted on purpose: the 1Password agent is the supported signing path
on this machine. The jail is the layer that makes that omission enforceable.

Verified inside the jail: `cat ~/.ssh/id_ed25519` answers `No such file or
directory`.

## The socket, and one prediction that did not hold

The plan expected `try-readonly` to break the agent, on the reasoning that
connecting to an `AF_UNIX` socket needs write permission on the inode, and that
bubblewrap's `--ro-bind` therefore denies it.

Measured on this machine, it does not. With `--ro-bind-try` on
`~/.1password/agent.sock`, `ssh-add -l` inside the jail listed the key. So the
default is read-only, which matches the Claude allowlist exactly rather than
approximately.

If a kernel ever disagrees the failure is loud (`Error connecting to agent:
Permission denied`) and the fix is one line:

    (combinators.try-readwrite (combinators.noescape "~/.1password/agent.sock"))

Change that line only. The three `~/.ssh` entries are read-only data and must
stay read-only.

## Terminal status and config files

Program status travels through the existing terminal connection as OSC 7501.
The default jail grants no notification D-Bus access and adds no desktop-notifier
binaries. Rex owns its alerts; there is no parallel Pi desktop-notification path.

`pi-automode.json` is a store path interpolated into the launcher script, so it
enters the runtime closure and jail.nix binds it with the rest of the store
closure. It is read by `$(cat …)` into `PI_AUTOMODE_SETTINGS_JSON` before Pi
starts, so the bind has to be there even though nothing opens the file after
launch.

## Verifying a change

The jail wrapper is a bash script whose last line is one `bwrap` invocation. To
exercise the sandbox without a model or an API key, swap the command it runs:

    sed 's| -- /nix/store/.*-pi-coding-agent-bun-.*/bin/pi "$@"| -- /bin/sh -c "$1"|' \
      "$JAILED/bin/pi" > /tmp/jailsh && chmod +x /tmp/jailsh
    cd /some/repo && /tmp/jailsh 'git --version; node --version; ssh-add -l'

`pi --print` cannot stand in for this: it needs a configured provider before it
will run anything at all.
