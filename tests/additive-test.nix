# The fork's central promise is that upstream rebases stay clean. That promise
# is only worth something if it is a test. This one is a content check rather
# than a git check, so it works inside the Nix sandbox: each protected file's
# hash is recorded here, and any edit to one breaks the build with the file
# name in the message.
#
# When a reviewed upstream rebase or Pi runtime upgrade changes these files,
# update its hash here in the same commit as the rebase. That is the point:
# the hash changing should be a deliberate act, never a side effect.
{ pkgs, ... }:
let
  protected = {
    "coding-agent/options.nix" = ../coding-agent/options.nix;
    "coding-agent/package.nix" = ../coding-agent/package.nix;
    "coding-agent/package-bun.nix" = ../coding-agent/package-bun.nix;
    "coding-agent/bun.nix" = ../coding-agent/bun.nix;
    "sync.nix" = ../sync.nix;
    "regenerate-models.nix" = ../regenerate-models.nix;
    "scan.nix" = ../scan.nix;
    "VERSION.json" = ../VERSION.json;
  };

  actual = pkgs.lib.mapAttrs (_name: path: builtins.hashFile "sha256" path) protected;

  # Recorded for Pi 1.4.0, on the upstream/master @ b4773a5 base, plus fork edits
  # to the protected files. Earlier baselines included edits to four
  # of them. Each is a deliberate divergence with its reason written where it
  # lives:
  #
  #   bun.nix, package-bun.nix, sync.nix -- copyPathToStore on a
  #   workspace member reads the path at evaluation time, which is
  #   import-from-derivation and serialised every build behind a single-threaded
  #   eval. Replaced by a runCommand factory. sync.nix's rewrite seds keep
  #   `just update-pi` from reintroducing it.
  #
  #   options.nix -- jail.privateAgentSubdirs has to append its tmpfs after the
  #   agent-directory bind, and that bind is emitted here.
  #   VERSION.json, bun.nix -- the Pi 1.7.0 source and generated dependencies;
  #   bun.nix also maps apps/* workspace members through workspaceSubdir.
  #   package.nix, package-bun.nix -- upstream's pi-patch hook, as upstream.
  #   aa195db refreshed the npm dependency hash and Bun fetches. sync.nix and
  #   regenerate-models.nix apply runtime-dependencies.patch before pi-patch
  #   so regeneration uses the same dependencies as the packaged runtime.
  #   options.nix -- retain the published launcher configuration/MCP merge wiring.
  #   runtime-check.mjs checks model-selection and package-filter glob
  #   compatibility against the minimatch that Pi ships.
  #   scan.nix -- supply zizmor's missing system AWS-LC build dependency.
  # Pi-Bolt 1.4.9: tag-based regeneration, 1.10.0 workspace locks, matching
  # SDK/compile kit, NixOS formatter interpreter, and replacement model data.
  expected = {
    "VERSION.json" = "16db497aa448036a452a0040f625d92ddcfbba483b8f0de52806f2b33d61855c";
    "coding-agent/bun.nix" = "14ce584a49cd407363f878efcafe7df9c367c4056a08b7632ac5678cdcc38ecf";
    "coding-agent/options.nix" = "8e4d15055baf64dd62f7e5d724d1fd958eee1cbec2299f5a414a8d8fb001747a";
    "coding-agent/package-bun.nix" = "b6cc31d399507938693bac37f9057134ee3080123799f4e3479861496dc89589";
    "coding-agent/package.nix" = "6453c734f510016f2c26fd5dba489238608d9cc224a6d640708df4d459fce589";
    "regenerate-models.nix" = "62f6a40ac8c69fea08c019aba7f45c694b445ed7a6f217e50ce3289ff6841847";
    "scan.nix" = "f38a44631dd39dc4d4e2759760fa45909b5c50264b6b27b055d67d37a682d446";
    "sync.nix" = "91b3838fc03eccbed1ae139f82ea1c289a8dafdc5e57f3ac17505f0428834da5";
  };

  drifted = pkgs.lib.attrNames (
    pkgs.lib.filterAttrs (name: h: (expected.${name} or null) != h) actual
  );
in
pkgs.runCommand "pi-nix-additive-test"
  {
    drifted = pkgs.lib.concatStringsSep " " drifted;
    recorded = builtins.toJSON actual;
  }
  ''
    set -euo pipefail
    if [ -n "$drifted" ]; then
      echo "Upstream files outside the permitted edit set changed: $drifted"
      echo ""
      echo "See docs/REBASING.md. If this is a deliberate upstream rebase, paste"
      echo "these hashes into the expected binding in tests/additive-test.nix,"
      echo "in the same commit as the rebase:"
      echo "$recorded"
      exit 1
    fi
    touch $out
  ''
