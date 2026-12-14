{
  pkgs,
  self,
  src,
}:
let
  pi = self.packages.${pkgs.stdenv.hostPlatform.system}.coding-agent-bun;
in
pkgs.runCommand "pi-upstream-parity" { nativeBuildInputs = [ pkgs.bun ]; } ''
  export HOME="$TMPDIR"
  ln -s ${pi}/lib/node_modules node_modules
  # Exercise the shipped SDK, not a second source build. Adapt imports only;
  # fixtures, mock streams, randomized seeds and expectations come from the release.
  suite() {
    local package=$1 name=$2 dist=$3
    sed -E \
      -e 's/from "vitest"/from "bun:test"/g' \
      -e "s|from \"\.\./src/([^\"]+)\.ts\"|from \"./node_modules/@earendil-works/$dist/dist/\\1.js\"|g" \
      ${src}/packages/"$package"/test/"$name".test.ts > "$name.test.ts"
  }
  for name in message-components-upstream-surface bash-execution-width interactive-mode-assistant-diagnostics assistant-message-deltas assistant-message-plan; do
    suite coding-agent "$name" pi-coding-agent
  done
  suite agent agent-loop pi-agent-core
  for name in transform-messages-copilot-openai-to-anthropic transform-messages-cross-model-thinking openai-responses-tool-call-replay system-message-replay; do
    suite ai "$name" pi-ai
  done
  # The Codex catalog is deliberately absent. Run the identical Responses wire-format
  # assertions (including custom tools) with the supported OpenAI Responses model.
  substituteInPlace openai-responses-tool-call-replay.test.ts \
    --replace-fail 'getModel("openai-codex", "gpt-6.2-sol")' 'getModel("openai", "gpt-6.3-astra")' \
    --replace-fail 'new Set(["openai-codex"])' 'new Set(["openai"])'
  bun test ./*.test.ts
  touch "$out"
''
