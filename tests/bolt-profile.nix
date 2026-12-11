{ pkgs, ... }:
let
  inherit (pkgs) lib;
  single = pkgs.writeTextDir "package.json" (builtins.toJSON { pi.extensions = [ "./index.ts" ]; });
  multi = pkgs.writeTextDir "package.json" (
    builtins.toJSON {
      pi.extensions = [
        "./one.ts"
        "./two.ts"
      ];
    }
  );
  fixture =
    manifest: files:
    pkgs.runCommand "pi-bolt-test-extension" { } ''
      mkdir -p "$out"
      cp ${manifest}/package.json "$out/"
      touch ${lib.concatMapStringsSep " " (file: ''"$out/${file}"'') files}
    '';
  one = fixture single [ "index.ts" ];
  two = fixture multi [
    "one.ts"
    "two.ts"
  ];
  settings = pkgs.writeText "settings.json" (
    builtins.toJSON {
      packages = [ (toString one) ];
      extensions = [
        "${one}/index.ts"
        "${two}/two.ts"
        "-builtin:mcp"
      ];
    }
  );
in
pkgs.runCommand "pi-bolt-profile-check"
  {
    nativeBuildInputs = [
      pkgs.nodejs
      pkgs.jq
    ];
  }
  ''
    node ${../coding-agent/bolt-profile.mjs} ${settings} output.json
    jq -e --arg one ${one} --arg two ${two}/two.ts \
      '.packages == [$one] and .extensions == [$two, "-builtin:mcp"]' output.json
    printf '%s' '{"packages":["npm:unlocked"],"extensions":[]}' > remote.json
    if node ${../coding-agent/bolt-profile.mjs} remote.json rejected.json; then
      echo 'unexpectedly accepted unpinned package' >&2
      exit 1
    fi
    touch "$out"
  ''
