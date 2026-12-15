{
  pkgs,
  # nixpkgs with bun2nix.overlays.default applied. Defaults to pkgs so a caller
  # that already applied the overlay can pass one argument.
  bunPkgs ? pkgs,
  lib ? pkgs.lib,
}:
# Every pin in extensions.json becomes packages.ext-<slug>. The pin file is
# read with fromJSON/readFile, never through IFD, so `nix flake show` stays
# evaluable offline.
let
  pins = builtins.fromJSON (builtins.readFile ../../extensions.json);

  mkPiExtension = bunPkgs.callPackage ./mk-pi-extension.nix { };

  slugOf = name: lib.replaceStrings [ "@" "/" ] [ "" "-" ] name;

  mkOne =
    name: pin:
    let
      slug = slugOf name;
    in
    mkPiExtension {
      pname = name;
      inherit (pin)
        version
        url
        hash
        bundled
        entrypoints
        skills
        prompts
        ;
      bunLock = if pin.bundled then null else ./. + "/${slug}/bun.lock";
      bunNix = if pin.bundled then null else ./. + "/${slug}/bun.nix";
      promptFragment = null;
      # recheck's native regex validator links against zlib on Linux.
      extraBuildInputs = lib.optionals (name == "pi-mcp-adapter") [ pkgs.zlib ];
      patchPhaseExtra =
        lib.optionalString (name == "pi-web-access") ''
          patch -p1 < ${./pi-web-access/failure-panel.patch}
          cp ${./pi-web-access/failure-panel.js} failure-panel.js
        ''
        + lib.optionalString (name == "@aliou/pi-synthetic") ''
          patch -p1 < ${./aliou-pi-synthetic/ergo.patch}
        ''
        + lib.optionalString (name == "pi-mcp-adapter") ''
          patch -p1 < ${./pi-mcp-adapter/panel-paint.patch}
          patch -p1 < ${./pi-mcp-adapter/footer-status.patch}
          # Pi credentials must not silently enable model-assisted metadata sharing.
          substituteInPlace semantic-settings.ts --replace-fail \
            ${lib.escapeShellArg "  if (value === undefined) return { ...DEFAULTS, allowedServers: [] };\n  if (value === false)"} \
            ${lib.escapeShellArg "  if (value === undefined || value === false)"}
          substituteInPlace dist/semantic-settings.js --replace-fail \
            ${lib.escapeShellArg "    if (value === undefined)\n        return { ...DEFAULTS, allowedServers: [] };\n    if (value === false)"} \
            ${lib.escapeShellArg "    if (value === undefined || value === false)"}
        '';
    };
  # First-party extensions. No pin, no lockfile: the source is in this repo and
  # neither package has a runtime dependency, so mkPiExtension's local-src arm
  # copies the tree and stops. They are named the same way as the pinned ones so
  # `extensionPackages` treats every extension alike.
  firstParty = {
    ext-pi-fast = bunPkgs.callPackage ./pi-fast { inherit mkPiExtension; };
    ext-pi-minimap = bunPkgs.callPackage ./pi-minimap { inherit mkPiExtension; };
    ext-pi-terminal = bunPkgs.callPackage ./pi-terminal { inherit mkPiExtension; };
    ext-pi-voice = bunPkgs.callPackage ./pi-voice { inherit mkPiExtension; };
    ext-pi-foreign-skills = bunPkgs.callPackage ./pi-foreign-skills { inherit mkPiExtension; };
    ext-pi-custom = bunPkgs.callPackage ./pi-custom { inherit mkPiExtension; };
    ext-pi-permissions = bunPkgs.callPackage ./pi-permissions { inherit mkPiExtension; };
  };

  # These npm packages need integration patches in addition to the generic build.
  patched = {
    ext-pi-lens = mkPiExtension {
      pname = "pi-lens";
      inherit (pins."pi-lens")
        version
        url
        hash
        bundled
        entrypoints
        skills
        prompts
        ;
      bunLock = ./pi-lens/bun.lock;
      bunNix = ./pi-lens/bun.nix;
      patchPhaseExtra =
        let
          patches = bunPkgs.callPackage ./pi-lens-patches.nix { };
        in
        patches.lazyCoreTools
        + patches.quietEmptyWidget
        + patches.compactToggleWidget
        + bunPkgs.callPackage ./pi-lens-grammars.nix { };
    };
  };
in
lib.mapAttrs' (name: pin: lib.nameValuePair "ext-${slugOf name}" (mkOne name pin)) pins
// firstParty
// patched
