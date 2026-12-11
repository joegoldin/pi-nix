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
  nodejs,
  libxcb,
}:
let
  boltVersion = "1.4.1";
  targets = {
    aarch64-darwin = {
      platform = "darwin-arm64";
      kitHash = "sha256-uU+xrPGCTzZEtVYO9ZomL0ZRPfhTJZhpWrWyFTtdg5A=";
      runtimeHash = "sha256-LNApmFtarqjopsl1ksrFcvhhYK3+cNrkqiBw7+WcKRE=";
      hash = "sha256-MqVTyVQvCtPfUN8LLmCZwghSvIIHBdY7tL5Pg8nRCzc=";
    };
    x86_64-linux = {
      platform = "linux-x64";
      kitHash = "sha256-caL8nfhwzLrEQzyPkNwv8CnD0uUu1uHuPtgAht7gIoY=";
      runtimeHash = "sha256-mWxdOlEhYrK1B6viysmZzje+I5qmufSLhYaCiFgiB2Y=";
      hash = "sha256-xVTMH/y0pjn0p8ShCdGEwC4ynncdLmZbgIertGRhh4g=";
    };
    aarch64-linux = {
      platform = "linux-arm64";
      kitHash = "sha256-NEFOZL4cA5YPL+SBsWmRhwqEWLIb4EBdRCIvjCXiJe0=";
      runtimeHash = "sha256-OmmmSReQLMmj2qj1fMr4dErGIcZnc1RtBBUkhxqjF38=";
      hash = "sha256-AtVXseMeRw80KKAEjwofp3FIcW9b5+yx/ZDdBjKSNhs=";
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
    version = "1.9.0"; # Pi's CLI and RPC version, not Bolt's release version.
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
        --suffix PATH : ${
          lib.makeBinPath [
            fd
            ripgrep
            gitMinimal
            openssh
            nodejs
          ]
        }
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
      withExtensions = callPackage ./bolt-extensions.nix {
        inherit release fixDarwinIcu;
        inherit (target) platform kitHash runtimeHash;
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
