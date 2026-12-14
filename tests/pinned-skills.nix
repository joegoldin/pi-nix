{ pkgs, self, ... }:
let
  pi = self.packages.${pkgs.stdenv.hostPlatform.system}.coding-agent-bun;
  pinned = pkgs.runCommand "pi-pinned-skills-fixture" { } ''
    mkdir -p "$out/skills/example"
    echo '{"pi":{"skills":["./skills"]}}' > "$out/package.json"
    printf '%s\n' --- 'name: example' 'description: Pinned copy.' --- Body > "$out/skills/example/SKILL.md"
  '';
in
pkgs.runCommand "pi-pinned-skills-test" { nativeBuildInputs = [ pkgs.bun ]; } ''
  export HOME="$TMPDIR/home"
  bun ${./pinned-skills.mjs} ${pi}/lib/node_modules ${pinned}
  touch "$out"
''
