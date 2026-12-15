{ lib, mkPiExtension }:
mkPiExtension {
  pname = "pi-terminal";
  version = "0.1.0";
  src = ./.;
  entrypoints = [ "src/index.ts" ];
  meta = {
    description = "Read-only headless terminals for Pi background jobs";
    platforms = lib.platforms.unix;
  };
}
