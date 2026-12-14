# Every check in this repo is assembled here so flake.nix has exactly one
# insertion point. Each test file takes the same argument set; unused
# arguments are absorbed by the `...` in its header.
{
  pkgs,
  self,
  jail-nix,
  src,
}:
let
  args = { inherit pkgs self jail-nix; };
in
{
  smoke = import ./smoke-test.nix args;
  builders = import ./lib-test.nix args;
  upstream-parity = import ./upstream-parity.nix { inherit pkgs self src; };
  bolt-rpc = import ./bolt-rpc.nix args;
  bolt-profile = import ./bolt-profile.nix args;
  extensions = import ./extensions-test.nix args;
  web-access = import ./web-access-test.nix args;
  mcp-adapter = import ./mcp-adapter-test.nix args;
  queued-messages = import ./queued-messages-test.nix args;
  editor-input = import ./editor-input-test.nix args;
  selection-copy = import ./selection-copy-test.nix args;
  relative-markdown-links = import ./relative-markdown-links-test.nix args;
  program-status = import ./program-status-test.nix args;
  startup-animation = import ./startup-animation-test.nix args;
  terminal-notifications = import ./terminal-notifications-test.nix args;
  sidebar = import ./sidebar-test.nix args;
  extension-dialogs = import ./extension-dialogs-test.nix args;
  install-lock-sync = import ./install-lock-sync-test.nix args;
  fast-mode = import ./fast-mode-test.nix args;
  openai-models = import ./openai-models-test.nix args;
  user-message-timestamps = import ./user-message-timestamps-test.nix args;
  pi-lens-grammars = import ./pi-lens-grammars-test.nix args;
  update-app = import ./update-app-test.nix args;
  options = import ./options-test.nix args;
  additive = import ./additive-test.nix args;
  extension-contract = import ./extension-contract-test.nix args;
  permissions-upstream = import ./permissions-upstream-test.nix args;
  intercom-hardening = import ./intercom-hardening-test.nix args;
  intercom-smoke = import ./intercom-smoke-test.nix args;
  intercom-delegation = import ./intercom-delegation-test.nix args;
  messaging-option = import ./messaging-option-test.nix args;
  prompt-fragment-inventory = import ./prompt-lint.nix args;
  pinned-skills = import ./pinned-skills.nix args;
  pi-patches = pkgs.runCommand "pi-thinking-display-test" { nativeBuildInputs = [ pkgs.bun ]; } ''
    export HOME="$TMPDIR"
    bun ${./thinking-display.mjs} ${
      self.packages.${pkgs.stdenv.hostPlatform.system}.coding-agent-bun
    }/lib/node_modules
    touch "$out"
  '';
}
// import ./extension-tests.nix args
// pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
  open-browser = import ./open-browser-test.nix args;
}
