{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  callPackage,
  cctools,
  darwin,
  rcodesign,
  makeWrapper,
  fd,
  ripgrep,
  gitMinimal,
  openssh,
  sdk,
  nodejs,
  libxcb,
}:
let
  boltVersion = "1.4.9";
  runtimeBins = lib.makeBinPath [
    fd
    ripgrep
    gitMinimal
    openssh
    nodejs
  ];
  targets = {
    aarch64-darwin = {
      platform = "darwin-arm64";
      kitHash = "sha256-GJ8c33EHa0l09MYHIAtcOqEM4DDBWMujiL7s4duMD4E=";
      runtimeHash = "sha256-E4uIAejf0P+b/VO9H7ba3HTLAB2X4tTAFVLptffIX5Y=";
      hash = "sha256-Y9msy8saei6l16aPoCVfXwDxNMjBlGgLxE/MiTM4ieQ=";
    };
    x86_64-linux = {
      platform = "linux-x64";
      kitHash = "sha256-A9IRKso3x4fYHDPRPEnw4teEV79py7JvgzH2c1Knpqs=";
      runtimeHash = "sha256-vh3gdMCDwPoFl00p9Nntw6lUK7gQxeEQWSnWGMPcWMc=";
      hash = "sha256-igIaJSxGVdmMfRwHd5N4yqk7xEIr6xXTrycEtwMGz8s=";
    };
    aarch64-linux = {
      platform = "linux-arm64";
      kitHash = "sha256-sV2z3OqgRkYIy1++PpM2TKph9aUkyE2f7Qsr1nJFrVI=";
      runtimeHash = "sha256-yoCSdKehOvSo0lu9ePpMMLjIqYECzNcq1O1FRFWfUcs=";
      hash = "sha256-J1huDE8proqE8fLm7DLOHel46yvCFNNqqtrcJIPxuz4=";
    };
  };
  target = targets.${stdenv.hostPlatform.system};
  archive = "pi-bolt-${target.platform}-jit.tar.xz";
  # Match nixpkgs' Bun: Apple's system ICU expects data outside the build sandbox.
  fixDarwinIcu =
    file:
    lib.optionalString stdenv.hostPlatform.isDarwin ''
      ${lib.getExe' cctools "${cctools.targetPrefix}install_name_tool"} ${file} \
        -change /usr/lib/libicucore.A.dylib ${lib.getLib darwin.ICU}/lib/libicucore.A.dylib
      ${lib.getExe rcodesign} sign --code-signature-flags linker-signed ${file}
    '';
  release = stdenv.mkDerivation {
    pname = "pi-bolt-jit";
    version = "1.10.0"; # Pi's CLI and RPC version, not Bolt's release version.
    src = fetchurl {
      url = "https://github.com/opensec-git/Pi-Bolt/releases/download/bolt-v${boltVersion}/${archive}";
      inherit (target) hash;
    };
    nativeBuildInputs = [ makeWrapper ] ++ lib.optional stdenv.hostPlatform.isLinux autoPatchelfHook;
    buildInputs = lib.optionals stdenv.hostPlatform.isLinux [
      stdenv.cc.cc.lib
      libxcb
    ];
    dontBuild = true;
    # The executable carries its own heap and bytecode; stripping can discard them.
    dontStrip = true;
    dontPatchELF = true;
    dontPatchShebangs = true;
    installPhase = ''
      runHook preInstall
      mkdir -p "$out/libexec/pi-bolt" "$out/bin"
      cp -R . "$out/libexec/pi-bolt/"
      ${fixDarwinIcu ''"$out/libexec/pi-bolt/pi-bin"''}
      makeWrapper "$out/libexec/pi-bolt/pi" "$out/bin/pi" \
        --set PI_SKIP_VERSION_CHECK 1 \
        --set PIBOLT_NO_AUTO_UPDATE 1 \
        --suffix PATH : ${runtimeBins}
      runHook postInstall
    '';
    doInstallCheck = true;
    installCheckPhase = ''
      runHook preInstallCheck
      export HOME="$TMPDIR/check-home" PI_OFFLINE=1
      mkdir -p "$HOME"
      test "$(BUN_STATIC_HEAP_VERBOSE=1 "$out/bin/pi" --version 2>heap.log)" = \
        "$version (Pi-Bolt ${boltVersion}, ${target.platform}-jit, JIT on)"
      grep -F 'image registered: true' heap.log
      runHook postInstallCheck
    '';
    passthru = {
      inherit boltVersion;
      inherit (target) platform;
      recipeKit = fetchurl {
        url = "https://github.com/opensec-git/Pi-Bolt/releases/download/bolt-v${boltVersion}/pi-bolt-kit-${target.platform}.tar.gz";
        hash = target.kitHash;
      };
      withExtensions = callPackage ./bolt-extensions.nix {
        inherit
          release
          fixDarwinIcu
          sdk
          runtimeBins
          ;
        inherit (target) platform runtimeHash;
      };
    };
    meta = {
      description = "Pi-Bolt native coding agent with runtime extension JIT";
      homepage = "https://github.com/opensec-git/Pi-Bolt";
      license = lib.licenses.mit;
      platforms = builtins.attrNames targets;
      mainProgram = "pi";
    };
  };
in
release
