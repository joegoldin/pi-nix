# Launch grants end to end on the launcher the modules install: a parent, the
# child it launches, an unrelated peer and a later session reusing the parent's
# id, as real Pi processes over the real broker, with pi-permissions and the
# appended prompt in place. Only the model is scripted (intercom/scripted-model.ts);
# auto mode's classifier is pointed at a scripted model that allows, so the
# `permissions.deny` rule below is what must still refuse the child's read.
{
  pkgs,
  self,
  ...
}:
let
  inherit (pkgs) lib;

  agent = self.lib.mkCodingAgent {
    inherit pkgs;
    modules = [
      {
        pi.coding-agent = {
          custom.enable = true;
          messaging.enable = true;
          # Its registry lives in the real home; nothing here needs it.
          messaging.claude.enable = false;
          autoMode = {
            enable = true;
            classifierModel = "scripted/classifier";
            permissions.deny = [ "read(*secret*)" ];
          };
        };
      }
    ];
  };
in
pkgs.runCommand "pi-nix-intercom-delegation"
  {
    nativeBuildInputs = [ pkgs.bun ];
  }
  ''
    export HOME=$TMPDIR/home
    mkdir -p "$HOME"

    bun ${./intercom/intercom-delegation.mjs} ${lib.getExe agent.package} ${./intercom/scripted-model.ts}

    touch $out
  ''
