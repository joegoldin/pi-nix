{
  lib,
  runCommand,
  fetchurl,
  nodejs,
  writeText,
  makeWrapper,
  jq,
  stdenv,
  patchelf,
  release,
  platform,
  kitHash,
  runtimeHash,
  fixDarwinIcu,
}:
{ packages, extensions }:
let
  archive =
    kind: hash:
    fetchurl {
      inherit hash;
      url = "https://github.com/opensec-git/Pi-Bolt/releases/download/bolt-v${release.boltVersion}/pi-bolt-${kind}-${platform}.tar.gz";
    };
  settings = writeText "pi-bolt-build-settings.json" (
    builtins.toJSON {
      packages = lib.unique (map toString packages);
      extensions = lib.unique (map toString extensions);
    }
  );
in
runCommand "pi-bolt-with-extensions-${release.version}"
  {
    inherit (release) meta version;
    nativeBuildInputs = [
      jq
      makeWrapper
    ]
    ++ lib.optional stdenv.hostPlatform.isLinux patchelf;
  }
  ''
    set -euo pipefail
    export HOME="$TMPDIR/home" PI_CODING_AGENT_DIR="$TMPDIR/agent" PI_OFFLINE=1 NO_COLOR=1
    mkdir -p "$HOME" "$PI_CODING_AGENT_DIR" "$out/bin" "$out/libexec"
    ${lib.getExe nodejs} ${./bolt-profile.mjs} ${settings} "$PI_CODING_AGENT_DIR/settings.json"
    tar -xzf ${archive "runtime" runtimeHash}
    runtime="$PWD/pi-bolt-runtime-${platform}/bun"
    ${fixDarwinIcu ''"$runtime"''}
    ${lib.optionalString stdenv.hostPlatform.isLinux ''
      chmod u+w "$runtime"
      patchelf --set-interpreter ${stdenv.cc.bintools.dynamicLinker} --set-rpath ${stdenv.cc.cc.lib}/lib "$runtime"
    ''}
    # Bolt copies asset directory modes and removes its staging area on exit. Store
    # modes make those copies undeletable. Only the temporary build inputs are writable.
    cp -R ${release}/libexec/pi-bolt ./base
    chmod -R u+w ./base
    tar -xzf ${archive "kit" kitHash}
    if ! ./base/pi compile --kit "$PWD/pi-bolt-kit-${platform}" --runtime "$runtime" --out "$PWD/compiled" 2>&1 | tee compile.log; then
      if test -f compiled.compile.log; then tail -80 compiled.compile.log >&2; fi
      exit 1
    fi
    # Upstream accepts a partial compile and falls back to disk. A Nix build must not.
    if grep -E ': (not compiled in|passed over):| left to load from their files' compile.log; then exit 1; fi
    mv compiled "$out/libexec/pi-bolt"
    makeWrapper "$out/libexec/pi-bolt/pi" "$out/bin/pi" \
      --set PIBOLT_NO_AUTO_UPDATE 1 --set PI_SKIP_VERSION_CHECK 1
    PIBOLT_COMPILE_CHECK="$TMPDIR/loaded.json" "$out/bin/pi" --offline --help >/dev/null
    jq -e 'length > 0 and all(.[]; .loaded == true and .failed == null)' "$TMPDIR/loaded.json" >/dev/null || {
      jq '.[] | select(.loaded != true or .failed != null)' "$TMPDIR/loaded.json" >&2
      exit 1
    }
    mkdir -p "$out/share/pi-bolt"
    cp "$TMPDIR/loaded.json" "$out/share/pi-bolt/compiled-extensions.json"
    # The factories reference files at their original paths. Keep these paths
    # live even if Nix cannot scan through Bolt's serialized executable image.
    ln -s ${settings} "$out/share/pi-bolt/profile-inputs.json"
  ''
