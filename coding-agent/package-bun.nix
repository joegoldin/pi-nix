{
  stdenv,
  lib,
  runCommand,
  bun2nix,
  bolt,
  jq,
  patchelf,
  bun,
  nodejs,
  callPackage,
  src,
  version,
  patch,
}:
let
  bunInstallFlags =
    if stdenv.hostPlatform.isDarwin then
      [
        "--linker=hoisted"
        "--backend=copyfile"
        "--frozen-lockfile"
      ]
    else
      [
        "--linker=hoisted"
        "--frozen-lockfile"
      ];
  workspacePackages = stdenv.mkDerivation {
    pname = "pi-coding-agent-bun-workspace";
    inherit src version bunInstallFlags;
    outputs = [
      "out"
      "compileKit"
    ];

    nativeBuildInputs = [
      bun2nix.hook
      bun
      nodejs
    ];

    bunDeps = bun2nix.fetchBunDeps {
      bunNix =
        {
          copyPathToStore,
          fetchFromGitHub,
          fetchgit,
          fetchurl,
          ...
        }@args:
        import ./bun.nix (
          args
          // {
            # A DERIVATION per workspace member, not a path read during
            # evaluation. bun2nix emits `copyPathToStore ./packages/x`, and
            # copyPathToStore reads its argument while nix is still evaluating;
            # pointed at the fetched pi source that meant downloading and
            # unpacking pi's tarball before a single build line appeared, which
            # is import-from-derivation and cost minutes on a cold eval cache.
            #
            # `${src}/${sub}` inside a builder is a store-path reference instead,
            # resolved when the build is scheduled. Evaluation never touches it.
            workspaceSubdir =
              sub:
              runCommand "pi-workspace-${lib.replaceStrings [ "/" ] [ "-" ] sub}" { } ''
                cp -R ${src}/${sub} "$out"
              '';
          }
        );
    };

    dontRunLifecycleScripts = true;

    postPatch = ''
      ${patch}/bin/pi-patch
      cp ${../bun.lock} bun.lock
      # The native launcher is bin/pi, including in resume commands and CLI examples.
      substituteInPlace packages/coding-agent/src/config.ts \
        --replace-fail 'export const COMMAND_NAME: string = typeof PIBOLT_BUILD === "string" ? "pi-bolt" : APP_NAME;' \
                       'export const COMMAND_NAME: string = "pi";'
    '';

    preBuild = ''
          ${lib.optionalString stdenv.hostPlatform.isLinux ''
            # Biome's npm launcher can return success with empty stdout when the
            # vendor ELF interpreter is missing. Run the locked binary on NixOS.
            cp "node_modules/@biomejs/cli-linux-${
              if stdenv.hostPlatform.isAarch64 then "arm64" else "x64"
            }/biome" "$TMPDIR/biome"
            chmod u+w "$TMPDIR/biome"
            ${lib.getExe patchelf} --set-interpreter ${stdenv.cc.bintools.dynamicLinker} --set-rpath ${stdenv.cc.cc.lib}/lib "$TMPDIR/biome"
            export BIOME_BINARY="$TMPDIR/biome"
            "$BIOME_BINARY" --version
          ''}
          # npm hoists the TUI's marked, but Bun hoists the newer desktop app copy.
          # Bind this tokenizer's peer to the parser that actually invokes it.
          tokenizer=$(realpath node_modules/marked-cjk-friendly)
          mkdir -p "$tokenizer/node_modules"
          ln -s "$(realpath packages/tui/node_modules/marked)" "$tokenizer/node_modules/marked"

          find packages -name "package.json" -exec sed -i \
            -e 's/--watch --preserveWatchOutput//g' \
            {} \;

          for f in packages/ai/src/models.ts packages/agent/src/agent.ts packages/tui/src/utils.ts; do
            [ -f "$f" ] && echo '// @ts-nocheck' | cat - "$f" > tmp && mv tmp "$f"
          done

          changelogReplacement='`https://github.com/earendil-works/pi/blob/v${version}/packages/coding-agent/CHANGELOG.md`'
          for changelogUrl in \
            '"https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/CHANGELOG.md"' \
            '"https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/CHANGELOG.md"'
          do
            if grep -qF "$changelogUrl" packages/coding-agent/src/modes/interactive/interactive-mode.ts; then
              substituteInPlace packages/coding-agent/src/modes/interactive/interactive-mode.ts \
                --replace-fail "$changelogUrl" "$changelogReplacement"
            fi
          done

          cp ${../ai/models.generated.ts} packages/ai/src/models.generated.ts
          # Bolt includes a catalog: replace its data rather than retaining retired providers.
          rm -rf packages/ai/src/providers/data
          cp -R ${../ai/providers}/. packages/ai/src/providers/

          substituteInPlace packages/ai/package.json \
            --replace-fail 'npm run generate-models && ' '''

          cat > patch-package-json.js <<'BUN'
      const fs = require('fs');
      for (const file of ['package.json', 'packages/ai/package.json', 'packages/coding-agent/package.json']) {
        const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
          pkg.scripts[name] = script.replaceAll('npm run ', 'bun run ');
        }
        // Follow the root build order without producing its Node-only bundle.
        if (file === 'packages/coding-agent/package.json' && pkg.scripts['build:unbundled']) {
          pkg.scripts.build = pkg.scripts['build:unbundled'];
          pkg.bin.pi = 'dist/cli.js';
          pkg.exports['./rpc-entry'].import = './dist/rpc-entry.js';
        }
        fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
      }
      BUN
          bun patch-package-json.js
          rm patch-package-json.js
    '';

    buildPhase = ''
      runHook preBuild
      bun run build:offline
      runHook postBuild
    '';

    doCheck = true;
    checkPhase = ''
      runHook preCheck
      bun test packages/tui/test/tui-alt-screen.test.ts packages/tui/test/jump-to-last-user.test.ts
      runHook postCheck
    '';

    installPhase = ''
      runHook preInstall
      # Reuse the attested compiler settings and training profile, never the stock JS tree.
      recipe="pi-bolt-kit-${bolt.platform}"
      tar -xzf ${bolt.recipeKit} "$recipe/profile" "$recipe/kit.json"
      ${lib.getExe jq} -e --arg pi ${version} --arg bolt ${bolt.boltVersion} \
        '.pi == $pi and .piBolt == $bolt' "$recipe/kit.json" >/dev/null
      bun scripts/make-kit.mjs --bun ${lib.getExe bun} --pi "$PWD" \
        --agent "$PWD/packages/coding-agent" --record "$recipe/kit.json" \
        --profile "$recipe/profile" --platform ${bolt.platform} --version ${bolt.boltVersion} --out "$compileKit"
      ${builtins.readFile ./pack.sh}
      runHook postInstall
    '';

  };
in
callPackage ./runtime.nix {
  inherit workspacePackages version;
  pname = "pi-coding-agent-bun";
  runtime = bun;
  cli = "dist/cli.js";
}
