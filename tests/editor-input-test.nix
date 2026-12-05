{ pkgs, self, ... }:
let
  pi = self.packages.${pkgs.stdenv.hostPlatform.system}.coding-agent-bun;
in
pkgs.runCommand "pi-editor-input-tests"
  {
    nativeBuildInputs = [
      pkgs.bun
      pkgs.tmux
    ];
  }
  ''
    export HOME="$TMPDIR"
    bun ${./editor-input.mjs} ${pi}/lib/node_modules
    bash ${./chat-terminal.sh} ${pi}/bin/pi ${../packages/extensions/pi-custom/src}/tools
    touch $out
  ''
