{
  lib,
  mkPiExtension,
}:
mkPiExtension {
  pname = "pi-custom";
  version = "0.1.0";

  # First-party, with one dependency of its own: FFF's native file index,
  # vendored through bun.lock like a pinned extension's. Everything else it
  # imports (pi-coding-agent, pi-tui, pi-ai) pi supplies.
  src = ./.;
  bunLock = ./bun.lock;
  bunNix = ./bun.nix;

  # Bolt bundles JS into $bunfs, but FFF's dlopen target lives in this store
  # output. Resolve its optional platform package from here, not the bundle.
  postInstall = ''
    fff="$out/node_modules/@ff-labs/fff-bun"
    substituteInPlace "$fff/src/download.ts" "$fff/dist/index.js" \
      --replace-fail 'createRequire(join(getPackageDir(), "package.json"))' \
                     "createRequire(\"$out/package.json\")"
  '';

  entrypoints = [ "src/index.ts" ];

  meta = {
    description = "This setup's own pi features: interface, prompt handling and agent tools";
    license = lib.licenses.mit;
    platforms = lib.platforms.unix;
  };
}
