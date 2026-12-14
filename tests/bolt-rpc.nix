{ pkgs, self, ... }:
let
  inherit (pkgs.stdenv.hostPlatform) system;
  packages = self.packages.${system};
  host = packages.coding-agent-bolt.withExtensions {
    packages = [
      packages.ext-pi-permissions
      packages.ext-pi-custom
    ];
    extensions = [ ];
  };
in
pkgs.runCommand "pi-bolt-native-rpc" { nativeBuildInputs = [ pkgs.jq ]; } ''
  export HOME="$TMPDIR/home" PI_CODING_AGENT_DIR="$TMPDIR/agent" PI_OFFLINE=1
  mkdir -p "$HOME" "$PI_CODING_AGENT_DIR"
  cp ${host}/share/pi-bolt/profile-inputs.json "$PI_CODING_AGENT_DIR/settings.json"
  jq -e 'length == 2 and all(.[]; .loaded == true)' ${host}/share/pi-bolt/compiled-extensions.json
  printf '%s\n' '{"type":"get_state","id":"native"}' | ${host}/bin/pi --offline --mode rpc --no-session > rpc.jsonl
  jq -es 'any(.[]; .type == "response" and .id == "native" and .success == true)' rpc.jsonl > "$out"
''
