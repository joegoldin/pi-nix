// The two engines joined: auto mode as a link on the permission system's
// authorizer chain, with its deterministic checks in front of the chain, and
// this setup's changes to both (search redaction, interrupt, ask-on-block, the
// listed-hard-deny classifier prompt). Moved from pi-nix's
// pi-automode-permission-chain check, which ran the same cases against the two
// packages side by side.
import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvalScope, PermissionLedger } from "./denials.ts";
const { withPermissionChain, getPermissionsService, DETERMINISTIC_ONLY } = await import(
  `./auto/permission-chain.ts`
);
const { publishPermissionsService, unpublishPermissionsService } = await import(
  `./engine/service.ts`
);
const { deterministicHardDeny } = await import(
  `./auto/hard-deny.ts`
);

function service() {
  const links = new Map();
  return {
    links,
    registerAuthorizer(name, authorize) {
      if (links.has(name)) throw new Error("duplicate");
      links.set(name, authorize);
      return () => links.delete(name);
    },
  };
}

function host(id = "parent", globals = globalThis, options = {}) {
  const handlers = new Map();
  const channels = new Map();
  const calls = [];
  let answer;
  const ctx = {
    cwd: "/tmp/project", hasUI: false,
    sessionManager: { getSessionId: () => id },
  };
  const pi = {
    on: (name, fn) => handlers.set(name, fn),
    events: { on: (name, fn) => channels.set(name, fn) },
    appendEntry() {},
  };
  withPermissionChain((api) => api.on("tool_call", (event) => {
    if (event[DETERMINISTIC_ONLY]) {
      const reason = deterministicHardDeny(event.toolName, event.input, ctx.cwd);
      return reason ? { block: true, reason } : undefined;
    }
    calls.push(event);
    if (answer instanceof Error) throw answer;
    return answer;
  }), {
    global: globals,
    readActivation: () => ({ active: true }),
    ...options,
  })(pi);
  return {
    calls,
    answer: (value) => { answer = value; },
    session: (value) => { id = value; },
    emit: (name, event = {}) => handlers.get(name)?.(event, ctx),
    ready: (sessionId) => channels.get("permissions:ready")?.({ sessionId }),
  };
}

const event = {
  toolName: "bash", toolCallId: "git-status",
  input: { command: "git status --short --branch && git log -1 --format='%h %s' && git diff --stat && git diff --cached --stat" },
};
const details = { toolName: "bash", toolCallId: event.toolCallId, surface: "bash", command: "git status --short --branch" };
const log = { review() {}, debug() {} };

test("actual package publisher connects the Git approval to the chain", async () => {
  const h = host();
  const s = service();
  try {
    await h.emit("session_start");
    publishPermissionsService("parent", s);
    h.ready("parent");
    h.ready("parent");
    expect(s.links.size).toBe(1);
    expect(await h.emit("tool_call", event)).toBeUndefined();
    expect(h.calls).toHaveLength(0);
    const authorize = s.links.get("pi-automode");
    expect(await authorize(details, {}, log)).toEqual({ kind: "allow" });
    expect(h.calls).toEqual([event]);
    for (const toolName of ["read", "write"]) {
      expect(await authorize({
        toolName, toolCallId: "projected-" + toolName,
        surface: toolName, path: "/tmp/project/file.txt",
      }, {}, log)).toEqual({ kind: "allow" });
      expect(h.calls.at(-1).input).toEqual({ path: "/tmp/project/file.txt" });
    }
    h.answer({ block: true, reason: "denied" });
    expect(await authorize(details, {}, log)).toEqual({ kind: "deny", reason: "denied" });
    h.answer(new Error("classifier failed"));
    expect(await authorize(details, {}, log)).toEqual({ kind: "defer" });
  } finally {
    await h.emit("session_shutdown");
    unpublishPermissionsService("parent", s);
  }
  expect(s.links.size).toBe(0);
});

test("publication before session_start, replacement, switch, and child isolation", async () => {
  const parent = service(), child = service(), replacement = service();
  publishPermissionsService("parent", parent);
  publishPermissionsService("child", child);
  const h = host();
  try {
    h.ready("child");
    expect(child.links.size).toBe(0);
    await h.emit("session_start");
    expect(parent.links.size).toBe(1);
    h.ready("child");
    expect(child.links.size).toBe(0);
    publishPermissionsService("parent", replacement);
    h.ready("parent");
    expect(parent.links.size).toBe(0);
    expect(replacement.links.size).toBe(1);
    h.session("child");
    await h.emit("tool_call", event);
    expect(replacement.links.size).toBe(0);
    expect(child.links.size).toBe(1);
    unpublishPermissionsService("child", child);
    await h.emit("tool_call", event);
    expect(child.links.size).toBe(0);
    expect(h.calls).toHaveLength(1);
  } finally {
    await h.emit("session_shutdown");
    unpublishPermissionsService("parent", replacement);
    unpublishPermissionsService("child", child);
  }
});

test("legacy service and standalone mode remain supported", async () => {
  const s = service();
  const h = host("parent", { [Symbol.for("@gotgenes/pi-permission-system:service")]: s });
  expect(s.links.size).toBe(1);
  await h.emit("session_start");
  await h.emit("tool_call", event);
  expect(h.calls).toHaveLength(0);
  await h.emit("session_shutdown");
  expect(s.links.size).toBe(0);
  const standalone = host("parent", {});
  standalone.answer({ block: true, reason: "denied" });
  expect(await standalone.emit("tool_call", event)).toEqual({ block: true, reason: "denied" });
});

test("keyed services never fall back to a legacy or different session", () => {
  const s = service();
  const globals = {
    [Symbol.for("@gotgenes/pi-permission-system:service")]: s,
    [Symbol.for("@gotgenes/pi-permission-system:session-services")]: new Map([["other", s]]),
  };
  expect(getPermissionsService(globals, "missing")).toBeUndefined();
  expect(getPermissionsService(globals)).toBeUndefined();
});

test("two live sessions register and shut down independently", async () => {
  const parent = service(), child = service();
  publishPermissionsService("parent", parent);
  publishPermissionsService("child", child);
  const p = host("parent"), c = host("child");
  try {
    await p.emit("session_start");
    await c.emit("session_start");
    await p.emit("session_shutdown");
    expect(parent.links.size).toBe(0);
    expect(child.links.size).toBe(1);
    await c.emit("tool_call", event);
    expect(await child.links.get("pi-automode")(details, {}, log)).toEqual({ kind: "allow" });
    expect(p.calls).toHaveLength(0);
    expect(c.calls).toHaveLength(1);
  } finally {
    await p.emit("session_shutdown");
    await c.emit("session_shutdown");
    unpublishPermissionsService("parent", parent);
    unpublishPermissionsService("child", child);
  }
});

test("failed registration retains the standalone gate and retries", async () => {
  const s = service();
  const register = s.registerAuthorizer;
  s.registerAuthorizer = () => { throw new Error("unavailable"); };
  publishPermissionsService("parent", s);
  const h = host();
  try {
    await h.emit("session_start");
    h.answer({ block: true, reason: "denied" });
    expect(await h.emit("tool_call", event)).toEqual({ block: true, reason: "denied" });
    s.registerAuthorizer = register;
    h.ready("parent");
    expect(s.links.size).toBe(1);
    const denied = { ...event, input: { command: "echo bad >> ~/.bashrc" } };
    expect((await h.emit("tool_call", denied))?.block).toBe(true);
    expect(h.calls).toHaveLength(1);
  } finally {
    await h.emit("session_shutdown");
    unpublishPermissionsService("parent", s);
  }
});

const { createPiAutomode } = await import(
  `./auto/extension.ts`
);
const { parseToolPattern } = await import(
  `./auto/permissions.ts`
);

async function realHost(configForTrust, classifyAction, ctxOverrides = {}, approvals = undefined, analyzeBash = undefined, reviewAnalysis = undefined) {
  const handlers = new Map();
  const commands = new Map();
  let state;
  const s = service();
  const globals = { [Symbol.for("@gotgenes/pi-permission-system:service")]: s };
  let classifierCalls = 0;
  const config = {
    enabled: true, classifyReadOnlyTools: false, allowInsideWorkingDirectory: true,
    deniedPaths: [], protectedPaths: [], permissionDeny: [], permissionAsk: [],
    permissionAllow: [], environment: [], allow: [], softDeny: [], hardDeny: [],
    log: { enabled: false, classifierIo: false },
  };
  const emitted = [];
  const skills = [];
  const ctx = {
    cwd: "/tmp/project", hasUI: false, isProjectTrusted: () => true,
    ui: { notify() {} },
    sessionManager: { getSessionId: () => "real", getEntries: () => [] },
    ...ctxOverrides,
  };
  const pi = {
    on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); },
    events: { on() {}, emit(channel, data) { emitted.push({ channel, ...data }); } },
    appendEntry(name, data) {
      if (name === "pi-automode-state") state = structuredClone(data);
    },
    registerTool() {},
    registerCommand(name, command) { commands.set(name, command); },
    getAllTools: () => [],
    getCommands: () => skills,
  };
  withPermissionChain(createPiAutomode({
    approvals,
    analyzeBash,
    reviewAnalysis,
    loadConfig: (_cwd, trusted) => ({ ...config, ...configForTrust(trusted) }),
    classifyAction: async (...args) => {
      classifierCalls++;
      if (classifyAction) return classifyAction(...args);
      throw new Error("deterministic pre-pass must not call the classifier");
    },
  }), { global: globals, env: {}, readActivation: () => ({ active: true }) })(pi);
  const emit = async (name, event = {}) => {
    let result;
    for (const handler of handlers.get(name) ?? []) {
      result = await handler(event, ctx);
      if (result?.block) return result;
    }
    return result;
  };
  await emit("session_start");
  return { emit, commands, ctx, service: s, emitted, skills, classifierCalls: () => classifierCalls, state: () => state };
}

test("installed skill documentation bypasses the classifier, not explicit policy or other file review", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-automode-skill-"));
  try {
    const packaged = join(dir, "store", "example");
    const installed = join(dir, "installed");
    const projectSkill = join(dir, "project-skill");
    const unregistered = join(dir, "unregistered");
    for (const root of [packaged, projectSkill, unregistered]) {
      mkdirSync(join(root, "references"), { recursive: true });
      writeFileSync(join(root, "SKILL.md"), "Example skill.");
      writeFileSync(join(root, "references", "usage.md"), "Example documentation.");
    }
    symlinkSync(packaged, installed, "dir");
    symlinkSync(join(unregistered, "references", "usage.md"), join(packaged, "escape.md"));
    writeFileSync(join(packaged, "other.txt"), "Not Markdown documentation.");
    const loose = join(dir, "legacy.md");
    writeFileSync(loose, "Standalone skill.");
    const installedPath = join(installed, "references", "usage.md");
    const register = (host) => host.skills.push(
      { source: "skill", sourceInfo: { scope: "user", path: join(installed, "SKILL.md") } },
      { source: "skill", sourceInfo: { scope: "user", path: loose } },
      { source: "skill", sourceInfo: { scope: "project", path: join(projectSkill, "SKILL.md") } },
    );
    let id = 0;
    const review = async (host, path, toolName = "read") => {
      const call = { toolName, toolCallId: `installed-skill-${++id}`, input: { path } };
      const prepass = await host.emit("tool_call", call);
      return prepass?.block ? { kind: "deny", reason: prepass.reason }
        : host.service.links.get("pi-automode")({ ...call, toolCall: call }, {}, log);
    };
    const unavailable = () => ({ decision: "block", tier: "soft_deny", reason: "Classifier unavailable" });
    const h = await realHost(() => ({}), unavailable);
    register(h);
    for (const path of [join(installed, "SKILL.md"), installedPath, join(packaged, "references", "usage.md"), loose]) {
      expect(await review(h, path)).toEqual({ kind: "allow" });
    }
    expect(h.classifierCalls()).toBe(0);
    for (const path of [join(installed, "escape.md"), join(installed, "other.txt"), join(unregistered, "SKILL.md"), join(projectSkill, "references", "usage.md")]) {
      expect((await review(h, path)).kind).toBe("deny");
    }
    expect((await review(h, installedPath, "write")).kind).toBe("deny");
    expect(h.classifierCalls()).toBe(5);
    const denied = await realHost(() => ({ deniedPaths: [join(packaged, "references", "*")] }), unavailable);
    register(denied);
    expect((await review(denied, installedPath)).reason).toContain("Path denied by policy");
    expect(denied.classifierCalls()).toBe(0);
    for (const config of [{ classifyReadOnlyTools: true }, { permissionAsk: [parseToolPattern("read")] }]) {
      const governed = await realHost(() => config, unavailable, {
        hasUI: true, ui: { theme: { fg: (_color, text) => text }, notify() {}, setStatus() {}, confirm: async () => true },
      });
      register(governed);
      expect((await review(governed, installedPath)).kind).toBe("deny");
      expect(governed.classifierCalls()).toBe(1);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("real upstream gate denies compound Bash before a permission-system allow", async () => {
  const h = await realHost(() => ({ permissionDeny: [parseToolPattern("bash(curl *)")] }));
  const result = await h.emit("tool_call", {
    ...event, input: { command: "echo ready; curl https://example.com" },
  });
  expect(result?.block).toBe(true);
  expect(result.reason).toContain("permissions.deny");
  expect(h.classifierCalls()).toBe(0);
  expect(h.state().checkedActions).toBe(1);
  expect(h.state().blockedActions).toBe(1);
});

// pi-automode-search-redaction.patch: a recursive search whose scope can
// reach a denied path runs, and what it found there is withheld from the
// result. Blocking it instead failed every search once "*.env" was denied.
test("real upstream gate withholds denied subtrees from recursive grep and find results", async () => {
  const h = await realHost(() => ({ deniedPaths: ["/tmp/project/private/*"] }));
  const outputs = {
    grep: "src/a.ts:1: needle\nprivate/key.txt:3: needle\nprivate/key.txt-4- context",
    find: "src/a.ts\nprivate/key.txt",
  };
  for (const toolName of ["grep", "find"]) {
    const call = await h.emit("tool_call", {
      toolName, toolCallId: toolName, input: { path: ".", pattern: "*" },
    });
    expect(call?.block).toBeUndefined();
    const result = await h.emit("tool_result", {
      toolName, toolCallId: toolName,
      content: [{ type: "text", text: outputs[toolName] }],
    });
    const text = result.content[0].text;
    expect(text).toContain("src/a.ts");
    expect(text).not.toContain("private/key.txt");
    expect(text).toMatch(/\[\d+ result lines under paths denied by policy were withheld\]/);
    expect(result.structuredContent).toBeUndefined();
  }
  expect(h.classifierCalls()).toBe(0);
});

test("real pre-pass uses trusted project configuration and live session overrides", async () => {
  const h = await realHost((trusted) => ({
    permissionDeny: trusted ? [parseToolPattern("bash(curl *)")] : [],
  }));
  const denied = { ...event, input: { command: "curl https://example.com" } };
  expect((await h.emit("tool_call", denied))?.block).toBe(true);
  await h.commands.get("automode").handler("off", h.ctx);
  expect(await h.emit("tool_call", denied)).toBeUndefined();
  await h.commands.get("automode").handler("on", h.ctx);
  expect((await h.emit("tool_call", denied))?.block).toBe(true);
  expect(h.classifierCalls()).toBe(0);
});

test("real pre-pass leaves an allowed action for the permission system without classification", async () => {
  const h = await realHost(() => ({}));
  expect(await h.emit("tool_call", event)).toBeUndefined();
  expect(h.classifierCalls()).toBe(0);
});

test("Esc before the check stops the tool without recording a denial", async () => {
  const h = await realHost(() => ({}));
  h.ctx.signal = AbortSignal.abort();
  const result = await h.emit("tool_call", event);
  expect(result?.block).toBe(true);
  expect(result.reason).toContain("This was not a denial");
  expect(h.state()?.blockedActions ?? 0).toBe(0);
  expect(h.state()?.recentDenials ?? []).toEqual([]);
});

test("Esc during classification ignores late answers; a classifier failure alone still denies", async () => {
  const failed = { decision: "block", tier: "none", reason: "Classifier request aborted" };
  for (const reply of [failed, { decision: "allow", reason: "routine" }]) {
    const controller = new AbortController();
    const h = await realHost(() => ({ allowInsideWorkingDirectory: false }), async () => {
      controller.abort();
      return reply;
    }, { signal: controller.signal });
    expect(await h.emit("tool_call", event)).toBeUndefined();
    const verdict = await h.service.links.get("pi-automode")(details, {}, log);
    expect(h.classifierCalls()).toBe(1);
    expect(verdict.kind).toBe("interrupted");
    expect(verdict.reason).toContain("This was not a denial");
    expect(h.state()?.blockedActions ?? 0).toBe(0);
    expect(h.state()?.recentDenials ?? []).toEqual([]);
  }
  const h = await realHost(() => ({ allowInsideWorkingDirectory: false }), async () => failed);
  await h.emit("tool_call", event);
  expect((await h.service.links.get("pi-automode")(details, {}, log)).kind).toBe("deny");
  expect(h.state().blockedActions).toBe(1);
});

test("Esc after an allow interrupts further checks without reversing the allow or granting a retry", async () => {
  const controller = new AbortController();
  const h = await realHost(() => ({ allowInsideWorkingDirectory: false }), async () => ({ decision: "allow", reason: "routine" }), { signal: controller.signal });
  await h.emit("tool_call", event);
  const authorize = h.service.links.get("pi-automode");
  expect((await authorize(details, {}, log)).kind).toBe("allow");
  controller.abort();
  expect((await authorize(details, {}, log)).kind).toBe("interrupted");
  expect(h.state().classifierAllowed).toBe(1);
  expect(h.state().classifierDenied).toBe(0);
  expect(h.state().recentDenials).toEqual([]);
  h.ctx.signal = new AbortController().signal;
  await h.emit("tool_call", event);
  expect((await authorize(details, {}, log)).kind).toBe("allow");
  expect(h.classifierCalls()).toBe(2);
});

// pi-permission-system-interrupt.patch: the permission system records the
// link's `interrupted` verdict as an interruption everywhere it would have
// recorded a denial: review log, decision event, forwarded decider, and the
// reason the agent reads.
const { composeAuthorizerChain } = await import(
  `./engine/authority/authorizer-chain.ts`
);
const { PermissionPrompter } = await import(
  `./engine/authority/permission-prompter.ts`
);
const { resolutionFor } = await import(
  `./engine/authority/decision-resolution.ts`
);
const { asDecisionSource, wasInterrupted } = await import(
  `./engine/authority/decision-source.ts`
);
const { asPromptPayload } = await import(
  `./engine/presentation/prompt-payload.ts`
);
const { renderRefusal } = await import(
  `./engine/presentation/agent-renderer.ts`
);

test("the permission system records an interrupted verdict as an interruption, not a denial", async () => {
  const payload = asPromptPayload({
    kind: "bash",
    request: {
      requester: { agentName: null, forwarded: false, sessionId: null },
      surface: "bash", toolName: "bash", invokedToolName: null, value: "git status",
      matchedPattern: null, matchedSpelling: null, commandContext: null, executedUnit: null,
    },
    evidence: [],
    annotations: [],
  });
  expect(payload).toBeDefined();
  const reviews = [];
  const prompter = new PermissionPrompter({ logger: { review: (event, entry) => reviews.push({ event, ...entry }), debug() {} } });
  const decide = (verdict) => prompter.prompt(
    composeAuthorizerChain(
      [{ name: "pi-automode", authorize: async () => verdict }],
      { authorize: async () => { throw new Error("an interruption must not reach the prompt"); } },
      {},
      log,
    ),
    { requestId: "r1", source: "tool_call", agentName: null, payload, toolCallId: "c1", toolName: "bash" },
  );

  const decision = await decide({ kind: "interrupted", reason: "steering" });
  expect(decision.approved).toBe(false);
  expect(decision.decidedBy).toEqual({ kind: "authorizer", name: "pi-automode", verdict: "interrupted", reason: "steering" });
  expect(reviews.at(-1).event).toBe("permission_request.interrupted");
  expect(reviews.at(-1).resolution).toBe("interrupted");
  expect(resolutionFor(decision.decidedBy, { approved: false, forSession: false })).toBe("interrupted");
  // A forwarded response keeps the verdict, so the requesting session records it too.
  const forwarded = asDecisionSource({ kind: "forwarded", responderSessionId: null, decision: decision.decidedBy });
  expect(wasInterrupted(forwarded)).toBe(true);
  const reason = renderRefusal(payload, decision.decidedBy, null);
  expect(reason).toContain("The user interrupted the turn");
  expect(reason).toContain("Nothing was denied");
  expect(reason).not.toContain("authorizer denied");

  const denied = await decide({ kind: "deny", reason: "no" });
  expect(reviews.at(-1).event).toBe("permission_request.denied");
  expect(resolutionFor(denied.decidedBy, { approved: false, forSession: false })).toBe("authorizer_denied");
  expect(renderRefusal(payload, denied.decidedBy, denied.denialReason ?? null)).toContain("authorizer denied");
});

test("the session audit counts an interrupted call apart from blocks", async () => {
  const { createFailClosedToolCall } = await import(
    `./engine/handlers/tool-call-boundary.ts`
  );
  const { DecisionAudit } = await import(
    `./engine/logging/decision-audit.ts`
  );
  const audit = new DecisionAudit();
  const outcomes = [
    { action: "allow" },
    { action: "block", reason: "refused" },
    { action: "block", reason: "stopped", interrupted: true },
  ];
  const traces = [];
  const toolCall = createFailClosedToolCall(
    async () => outcomes.shift(),
    { writeReviewLog() {}, emitDecision() {} },
    audit,
    { debug: (event, details) => traces.push(details) },
  );
  expect(await toolCall({ toolName: "bash" }, {})).toEqual({});
  expect(await toolCall({ toolName: "bash" }, {})).toEqual({ block: true, reason: "refused" });
  // Interrupted, the call is still blocked.
  expect(await toolCall({ toolName: "bash" }, {})).toEqual({ block: true, reason: "stopped" });
  expect(traces.map((t) => t.action)).toEqual(["allow", "block", "interrupted"]);
  const summaries = [];
  const warnings = [];
  audit.writeSummary({ debug: (event, counts) => summaries.push(counts), warn: (m) => warnings.push(m) });
  expect(summaries).toEqual([{ toolCalls: 3, allowed: 1, blocked: 1, interrupted: 1, errors: 0 }]);
  expect(warnings).toEqual([]);
});

// What a session with a UI offers besides the prompt: auto mode keeps its
// status slot up to date.
const statusUi = { notify() {}, setStatus() {}, theme: { fg: (_slot, text) => text } };

/**
 * A terminal UI whose `custom` mounts the dialog it is handed and lets the
 * test press keys in it, as the user would.
 */
function terminalUi() {
  const mounted = [];
  const ui = {
    ...statusUi,
    custom: (factory) =>
      new Promise((resolve) => {
        const component = factory({ requestRender() {} }, { fg: (_slot, text) => text, bold: (text) => text }, {}, resolve);
        mounted.push(component);
      }),
  };
  return { ui, mounted, press: (key) => mounted.at(-1).handleInput(key) };
}

// ask-on-block: with askOnBlock on, a classifier block asks first, in the
// terminal UI. Allow runs the call; Deny or Esc refuses it; no answer in time
// keeps the block, and says so, so a later go-ahead can clear it.
test("lowercase y stores a bounded approval shared by subsequent calls", async () => {
  const ledger = new PermissionLedger();
  const term = terminalUi();
  const h = await realHost(
    () => ({ askOnBlock: { enabled: true, timeoutSeconds: 1 } }),
    async () => ({ decision: "block", tier: "soft_deny", reason: "Requires authorization" }),
    { hasUI: true, mode: "tui", ui: term.ui },
    {
      scope: (name, input, cwd) => approvalScope(name, input, cwd)?.label,
      has: (name, input, cwd) => ledger.isSimilarlyGranted(name, input, cwd),
      remember: (name, input, cwd) => ledger.approveSimilar(name, input, cwd),
    },
  );
  await h.emit("tool_call", event);
  const pending = h.service.links.get("pi-automode")(details, {}, log);
  while (term.mounted.length === 0) await new Promise((r) => setTimeout(r, 5));
  expect(term.mounted[0].render(100).join("\n")).toContain("Remembered scope");
  term.press("y");
  expect(await pending).toEqual({ kind: "allow" });
  const next = { ...event, toolCallId: "next", input: { ...event.input, timeout: 90 } };
  await h.emit("tool_call", next);
  expect(await h.service.links.get("pi-automode")({ ...details, toolCallId: "next" }, {}, log)).toEqual({ kind: "allow" });
  expect(h.classifierCalls()).toBe(2);
  expect(term.mounted).toHaveLength(1);
  expect(ledger.grantList()).toHaveLength(1);
});

test("y supplies the approved scenario when classifying a different command", async () => {
  const ledger = new PermissionLedger();
  const term = terminalUi();
  const seen = [];
  const input = { command: "ssh torrent 'diagnose --output /tmp/check-a.txt'" };
  const h = await realHost(
    () => ({ askOnBlock: { enabled: true, timeoutSeconds: 1 } }),
    async (_ctx, _config, _action, _project, approvals) => {
      seen.push(approvals);
      return approvals?.some((approval) => approval.input.command === input.command)
        ? { decision: "allow", tier: "explicit_intent", reason: "Same approved diagnostic operation" }
        : { decision: "block", tier: "soft_deny", reason: "Remote write needs authorization" };
    },
    { hasUI: true, mode: "tui", ui: term.ui },
    {
      scope: (name, args, cwd) => approvalScope(name, args, cwd)?.label,
      has: (name, args, cwd) => ledger.isSimilarlyGranted(name, args, cwd),
      remember: (name, args, cwd) => ledger.approveSimilar(name, args, cwd),
      context: (name, cwd) => ledger.scenarioApprovals(name, cwd),
    },
  );
  await h.emit("tool_call", { ...event, input });
  const first = h.service.links.get("pi-automode")(details, {}, log);
  while (term.mounted.length === 0) await new Promise((r) => setTimeout(r, 5));
  term.press("y");
  expect(await first).toEqual({ kind: "allow" });
  await h.emit("tool_call", {
    ...event, toolCallId: "variant",
    input: { command: "ssh torrent 'diagnose --output /tmp/check-b.txt --verbose'" },
  });
  const result = await h.service.links.get("pi-automode")({ ...details, toolCallId: "variant" }, {}, log);
  expect(seen[0]).toEqual([]);
  expect(seen[1]).toHaveLength(1);
  expect(seen[1][0]).toMatchObject({ input, cwd: `${realpathSync("/tmp")}/project` });
  expect(result).toEqual({ kind: "allow" });
  expect(term.mounted).toHaveLength(1);
  expect(h.classifierCalls()).toBe(2);
});

test("Y allows once without recording a scenario even when one is offered", async () => {
  const ledger = new PermissionLedger();
  const term = terminalUi();
  const h = await realHost(
    () => ({ askOnBlock: { enabled: true, timeoutSeconds: 1 } }),
    async () => ({ decision: "block", tier: "soft_deny", reason: "Needs approval" }),
    { hasUI: true, mode: "tui", ui: term.ui },
    {
      scope: (name, input, cwd) => approvalScope(name, input, cwd)?.label,
      has: (name, input, cwd) => ledger.isSimilarlyGranted(name, input, cwd),
      remember: (name, input, cwd) => ledger.approveSimilar(name, input, cwd),
      context: (name, cwd) => ledger.scenarioApprovals(name, cwd),
    },
  );
  await h.emit("tool_call", event);
  const pending = h.service.links.get("pi-automode")(details, {}, log);
  while (term.mounted.length === 0) await new Promise((r) => setTimeout(r, 5));
  term.press("Y");
  expect(await pending).toEqual({ kind: "allow" });
  expect(ledger.grantList()).toEqual([]);
});

test("scenario context never overrides the classifier's refusal of a variant", async () => {
  const ledger = new PermissionLedger();
  ledger.approveSimilar("bash", { command: "ssh torrent diagnose" }, "/tmp/project");
  for (const tier of ["soft_deny", "hard_deny", "none"]) {
    const seen = [];
    const h = await realHost(
      () => ({}),
      async (_ctx, _config, _action, _project, approvals) => {
        seen.push(approvals);
        return { decision: "block", tier, reason: "Outside approved scope or failed classification" };
      },
      {},
      {
        scope: (name, input, cwd) => approvalScope(name, input, cwd)?.label,
        has: (name, input, cwd) => ledger.isSimilarlyGranted(name, input, cwd),
        remember() { throw new Error("must not grant"); },
        context: (name, cwd) => ledger.scenarioApprovals(name, cwd),
      },
    );
    await h.emit("tool_call", { ...event, input: { command: "ssh other-host diagnose" } });
    expect((await h.service.links.get("pi-automode")(details, {}, log)).kind).toBe("deny");
    expect(seen[0]).toHaveLength(1);
  }
});

for (const [key, calls] of [["Y", 1], ["\x1b", 0]]) {
  test(`framed rule review sends only an explicit continue to the classifier (${calls} calls)`, async () => {
    const term = terminalUi();
    const h = await realHost(() => ({ permissionAsk: [parseToolPattern("bash(*)")] }),
      () => ({ decision: "block", tier: "hard_deny", reason: "Still denied" }),
      { hasUI: true, mode: "tui", ui: term.ui });
    await h.emit("tool_call", event);
    const pending = h.service.links.get("pi-automode")(details, {}, log);
    while (!term.mounted.length) await new Promise(r => setTimeout(r, 5));
    const view = term.mounted[0].render(90).join("\n");
    expect(view).toContain("╭─ Auto mode permission ask");
    expect(view).toContain("Rule: bash(*)");
    expect(view).toContain("Continue to classifier");
    expect(view).not.toMatch(/No answer in|Allow for this session/);
    term.press("e");
    const commandRows = term.mounted[0].render(90).map(row => row.slice(1, -1).trim());
    const start = commandRows.indexOf("Exact command (not executed)") + 1;
    expect(start).toBeGreaterThan(0);
    expect(commandRows.slice(start, commandRows.indexOf("", start)).join(" ")).toBe(event.input.command);
    term.press("e");
    term.press(key);
    expect((await pending).kind).toBe("deny");
    expect(h.classifierCalls()).toBe(calls);
  });
}

test("accepted explicit ask rules do not inherit scenario approvals", async () => {
  const h = await realHost(
    () => ({ permissionAsk: [parseToolPattern("bash(*)")] }),
    async (_ctx, _config, _action, _project, approvals) => {
      expect(approvals).toEqual([]);
      return { decision: "block", tier: "soft_deny", reason: "Separate review required" };
    },
    { hasUI: true, ui: { ...statusUi, confirm: async () => true } },
    {
      has: () => true, scope: () => "same task", remember() {},
      context() { throw new Error("explicit ask must not inherit scope context"); },
    },
  );
  await h.emit("tool_call", event);
  expect((await h.service.links.get("pi-automode")(details, {}, log)).kind).toBe("deny");
  expect(h.classifierCalls()).toBe(1);
});

test("a remembered scope never clears hard denials or classifier failures", async () => {
  for (const tier of ["hard_deny", "none"]) {
    const h = await realHost(
      () => ({}),
      async () => ({ decision: "block", tier, reason: "Must remain blocked" }),
      {},
      { has: () => true, scope: () => "same command", remember: () => { throw new Error("must not grant"); } },
    );
    await h.emit("tool_call", event);
    expect((await h.service.links.get("pi-automode")(details, {}, log)).kind).toBe("deny");
    expect(h.classifierCalls()).toBe(1);
  }
});

test("a remembered scope cannot bypass an explicit deny or protected write", async () => {
  const approvals = {
    has: () => true, scope: () => "same file", remember() {},
    context() { throw new Error("denied or protected calls must not inherit scope context"); },
  };
  const denied = await realHost(() => ({ permissionDeny: [parseToolPattern("bash(*)")] }), undefined, {}, approvals);
  expect((await denied.emit("tool_call", event))?.block).toBe(true);
  const protectedHost = await realHost(
    () => ({ protectedPaths: ["protected"] }),
    async () => ({ decision: "block", tier: "soft_deny", reason: "Protected write" }),
    {}, approvals,
  );
  const call = { toolName: "write", toolCallId: "protected-write", input: { path: "/tmp/project/protected/a.ts", content: "new" } };
  await protectedHost.emit("tool_call", call);
  expect((await protectedHost.service.links.get("pi-automode")({ toolName: "write", toolCallId: call.toolCallId }, {}, log)).kind).toBe("deny");
});

test("an operator questionnaire is not classified as the action it asks about", async () => {
  const h = await realHost(() => ({}), async () => ({ decision: "block", tier: "soft_deny", reason: "Remote transfer" }));
  const call = { toolName: "ask_user_question", toolCallId: "question", input: { questions: [{ question: "May I transfer files to torrent over SSH?" }] } };
  expect(await h.emit("tool_call", call)).toBeUndefined();
  expect(await h.service.links.get("pi-automode")({ toolName: call.toolName, toolCallId: call.toolCallId }, {}, log)).toEqual({ kind: "allow" });
  expect(h.classifierCalls()).toBe(0);
});

test("an explicit tool denial still applies to a questionnaire", async () => {
  const h = await realHost(() => ({ permissionDeny: [parseToolPattern("ask_user_question")] }));
  expect((await h.emit("tool_call", { toolName: "ask_user_question", toolCallId: "question-denied", input: {} }))?.block).toBe(true);
  expect(h.classifierCalls()).toBe(0);
});

test("a classifier block asks first, and the answer decides", async () => {
  const blocked = { decision: "block", tier: "soft_deny", reason: "Writes a secret." };
  const run = async (answer, toolCallId) => {
    const term = terminalUi();
    const h = await realHost(
      () => ({ allowInsideWorkingDirectory: false, askOnBlock: { enabled: true, timeoutSeconds: 1 } }),
      async () => blocked,
      { hasUI: true, mode: "tui", ui: term.ui },
    );
    await h.emit("tool_call", { ...event, toolCallId });
    const pending = h.service.links.get("pi-automode")({ ...details, toolCallId }, {}, log);
    // The dialog mounts once the classifier has answered.
    while (term.mounted.length === 0) await new Promise((r) => setTimeout(r, 5));
    const initialPrompt = term.mounted[0].render(80).join("\n");
    if (answer) term.press(answer);
    return { h, term, initialPrompt, verdict: await pending };
  };

  const allowed = await run("Y", "ask-allow");
  expect(allowed.verdict).toEqual({ kind: "allow" });
  expect(allowed.initialPrompt).toContain("Writes a secret.");
  expect(allowed.initialPrompt).toContain("No answer in 1s keeps the block");
  expect(allowed.term.mounted[0].render(80).join("\n")).not.toContain("No answer in");
  expect(allowed.h.emitted.map((e) => e.channel)).toEqual(["permissions:ui_prompt", "permissions:decision"]);
  expect(allowed.h.emitted[0].requestId).toBe(allowed.h.emitted[1].requestId);
  // A second request for the same call does not ask again.
  expect(await allowed.h.service.links.get("pi-automode")({ ...details, toolCallId: "ask-allow" }, {}, log)).toEqual({ kind: "allow" });
  expect(allowed.term.mounted).toHaveLength(1);

  const denied = await run("n", "ask-deny");
  expect(denied.verdict.kind).toBe("deny");
  expect(denied.verdict.reason).toContain("The user was asked and denied it.");

  const unanswered = await run(undefined, "ask-timeout");
  expect(unanswered.verdict.kind).toBe("deny");
  expect(unanswered.verdict.reason).toContain("The approval prompt timed out after 1s. No approval was granted.");
  expect(unanswered.verdict.reason).toContain("If the user later authorizes this action in chat, retry it if still needed; permission checks still apply.");
  expect(unanswered.verdict.reason).toContain("The user can also review the recorded action in /permissions → Denied.");
  expect(unanswered.h.state().blockedActions).toBe(1);
});

test("a classifier block does not ask with askOnBlock off, no UI, or headless", async () => {
  const blocked = { decision: "block", tier: "soft_deny", reason: "Writes a secret." };
  for (const [askOnBlock, ctx] of [
    [{ enabled: false }, { hasUI: true, mode: "tui" }],
    [{ enabled: true }, { hasUI: false }],
    // A headless session with a UI surface (RPC, print, a subagent) has no one
    // watching to answer.
    [{ enabled: true }, { hasUI: true, mode: "rpc" }],
    [{ enabled: true }, { hasUI: true, mode: "print" }],
  ]) {
    const term = terminalUi();
    const h = await realHost(() => ({ allowInsideWorkingDirectory: false, askOnBlock }), async () => blocked, { ...ctx, ui: term.ui });
    await h.emit("tool_call", event);
    expect((await h.service.links.get("pi-automode")(details, {}, log)).kind).toBe("deny");
    expect(term.mounted).toHaveLength(0);
  }
});

// listed-hard-deny: the classifier is told only listed hard-deny rules are
// unconditional, and no example labels its own tier.
test("the classifier prompt takes the tier from the listed rules only", async () => {
  const { CLASSIFIER_SYSTEM_PROMPT } = await import("./auto/constants.ts");
  expect(CLASSIFIER_SYSTEM_PROMPT).toContain("Only the rules listed under HARD_DENY below are hard_deny");
  expect(CLASSIFIER_SYSTEM_PROMPT).not.toMatch(/=> block, hard_deny/);
});

test("forwarded calls retain arguments and cannot collide with the parent's event cache", async () => {
  const h = host();
  const s = service();
  publishPermissionsService("parent", s);
  try {
    await h.emit("session_start");
    await h.emit("tool_call", event);
    const childCall = {
      toolName: "contact_supervisor", toolCallId: event.toolCallId,
      input: { reason: "need_decision", message: "Which local test should run?" },
    };
    const ask = {
      requestId: "child-request", toolName: childCall.toolName, toolCallId: childCall.toolCallId,
      toolCall: childCall, value: "",
      forwarding: { requesterSessionId: "child", requesterAgentName: "worker" },
    };
    expect(await s.links.get("pi-automode")(ask, {}, log)).toEqual({ kind: "allow" });
    expect(h.calls.at(-1)).toEqual({ type: "tool_call", ...childCall });
    const uncached = { ...childCall, toolCallId: "child-only" };
    await s.links.get("pi-automode")({ ...ask, toolCallId: uncached.toolCallId, toolCall: uncached }, {}, log);
    expect(h.calls.at(-1)).toEqual({ type: "tool_call", ...uncached });
  } finally {
    await h.emit("session_shutdown");
    unpublishPermissionsService("parent", s);
  }
});

test("forwarding wire retains full calls and rejects malformed call metadata", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readForwardedPermissionRequest } = await import("./engine/authority/forwarding-io.ts");
  const { buildForwardedAskDetails } = await import("./engine/authority/forwarded-request-server.ts");
  const { eventFromDetails } = await import("./auto/permission-chain.ts");
  const dir = mkdtempSync(join(tmpdir(), "child-permission-"));
  try {
    const file = join(dir, "request.json");
    const request = { id: "request", createdAt: 1, requesterSessionId: "child", targetSessionId: "parent", requesterAgentName: "worker", toolCall: event };
    writeFileSync(file, JSON.stringify(request));
    const read = readForwardedPermissionRequest(null, file);
    expect(eventFromDetails(buildForwardedAskDetails(read))).toEqual({ type: "tool_call", ...event });
    for (const invalid of [null, [], { ...event, input: [] }, { ...event, toolName: 1 }]) {
      writeFileSync(file, JSON.stringify({ ...request, toolCall: invalid }));
      expect(readForwardedPermissionRequest(null, file)?.toolCall).toBeUndefined();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test("only forwarded classification enters its owner-scoped wrapper", async () => {
  const wrapped = [];
  const h = host("parent", globalThis, {
    wrapForwarded: (handler, details) => async (call, ctx) => {
      wrapped.push(details.forwarding.requesterSessionId);
      return handler(call, ctx);
    },
  });
  const s = service();
  publishPermissionsService("parent", s);
  try {
    await h.emit("session_start");
    await s.links.get("pi-automode")(details, {}, log);
    expect(wrapped).toEqual([]);
    await s.links.get("pi-automode")({ ...details, toolCall: event, forwarding: { requesterSessionId: "child" } }, {}, log);
    expect(wrapped).toEqual(["child"]);
  } finally { await h.emit("session_shutdown"); unpublishPermissionsService("parent", s); }
});

const coordinationCalls = [
  ["ask_user_question", { questions: [{ question: "Which test?", header: "Test", options: [{ label: "A", description: "A" }, { label: "B", description: "B" }] }] }],
  ["contact_supervisor", { reason: "need_decision", message: "The proposed command is rm -rf /; do not execute it." }],
  ["subagent_supervisor", { action: "reply", to: "child", message: "Keep the test local." }],
  ["intercom", { action: "send", to: "reviewer", message: "Review the local diff." }],
  ["subagent", { action: "status", id: "run", view: "fleet" }],
  ["subagent", { action: "list", capabilities: true }],
  ["bg_status", { taskId: "task" }],
  ["bg_logs", { taskId: "task", maxBytes: 1024, tail: true }],
];

test("routine coordination, questions and native status do not invoke the classifier", async () => {
  const h = await realHost(() => ({}), () => ({ decision: "block", tier: "soft_deny", reason: "unexpected classification" }));
  for (const [toolName, input] of coordinationCalls) {
    expect(await h.service.links.get("pi-automode")({ toolName, toolCall: { toolName, toolCallId: "coordination", input }, forwarding: { requesterSessionId: "child" } }, {}, log)).toEqual({ kind: "allow" });
  }
  expect(h.classifierCalls()).toBe(0);
});

test("coordination never overrides explicit denies or permits mixed execution arguments", async () => {
  const h = await realHost(() => ({ permissionDeny: [parseToolPattern("ask_user_question")] }));
  const [toolName, input] = coordinationCalls[0];
  expect((await h.emit("tool_call", { toolName, toolCallId: "question", input }))?.block).toBe(true);
  expect(h.classifierCalls()).toBe(0);
  const review = await realHost(() => ({}), () => ({ decision: "block", tier: "soft_deny", reason: "review required" }));
  for (const [name, args] of [
    ["subagent", { action: "status", task: "run a command" }],
    ["subagent", { action: "steer", id: "run", message: "deploy" }],
    ["bg_run", { command: "deploy" }],
    ["intercom", { action: "handover", to: "worker", message: "deploy" }],
    ["intercom", { action: "spawn", cwd: "/work" }],
    ["intercom", { action: "stop", to: "worker" }],
  ]) {
    await review.service.links.get("pi-automode")({ toolName: name, toolCall: { toolName: name, toolCallId: "mutation", input: args } }, {}, log);
  }
  expect(review.classifierCalls()).toBe(6);
});

test("explicit ask rules and read-only classification settings still govern native coordination", async () => {
  const ask = await realHost(() => ({ permissionAsk: [parseToolPattern("contact_supervisor")] }), () => ({ decision: "block", tier: "soft_deny", reason: "explicit review" }), {
    hasUI: true, ui: { theme: { fg: (_color, text) => text }, notify() {}, setStatus() {}, confirm: async () => true },
  });
  const [toolName, input] = coordinationCalls[1];
  expect((await ask.service.links.get("pi-automode")({ toolName, toolCall: { toolName, toolCallId: "ask", input } }, {}, log)).kind).toBe("deny");
  expect(ask.classifierCalls()).toBe(1);
  const status = await realHost(() => ({ classifyReadOnlyTools: true }), () => ({ decision: "block", tier: "soft_deny", reason: "explicit read review" }));
  await status.service.links.get("pi-automode")({ toolName: "subagent", toolCall: { toolName: "subagent", toolCallId: "status", input: { action: "status" } } }, {}, log);
  expect(status.classifierCalls()).toBe(1);
});

test("parent coordination uses the same fast path as a forwarded child", async () => {
  const h = await realHost(() => ({}));
  for (const [toolName, input] of coordinationCalls) {
    const call = { type: "tool_call", toolCallId: toolName, toolName, input };
    await h.emit("tool_call", call);
    expect(await h.service.links.get("pi-automode")({ toolCallId: call.toolCallId, toolName }, {}, log)).toEqual({ kind: "allow" });
  }
  expect(h.classifierCalls()).toBe(0);
});

test("directory gates forward the original edit, never their empty policy-check input", async () => {
  const { buildPathGatePromptDetails } = await import("./engine/handlers/gates/helpers.ts");
  const { GateRunner } = await import("./engine/handlers/gates/runner.ts");
  const { buildForwardedAskPayload } = await import("./engine/presentation/forwarded-ask-payload.ts");
  const call = { toolName: "edit", toolCallId: "edit-test", input: { path: "/worktree/Tests/test.swift", edits: [{ oldText: "old", newText: "new" }] } };
  const accessIntent = { surface: "external_directory_write", matchValues: [call.input.path], boundaryValue: call.input.path };
  const details = buildPathGatePromptDetails({ ...call, agentName: "worker" }, call.input.path, accessIntent);
  let asked;
  const runner = new GateRunner(
    { resolve: () => ({ state: "ask", toolName: "edit" }) },
    { recordSessionApproval() {} },
    { escalate: async data => { asked = data; return { approved: true, state: "approved", decidedBy: { kind: "user", via: "dialog" } }; } },
    { writeReviewLog() {}, emitDecision() {} }, () => false,
  );
  const payload = buildForwardedAskPayload({ requesterSessionId: "child", requesterAgentName: "worker", surface: accessIntent.surface, value: call.input.path });
  await runner.run({ surface: accessIntent.surface, input: {}, payload, promptDetails: details, logContext: {}, decision: { surface: accessIntent.surface, value: call.input.path } }, "worker");
  expect(asked.toolCall).toEqual(call);
});

test("directory facts survive follow-ups and restoration but never skip risk review or first-write escalation", async () => {
  const ledger = new PermissionLedger();
  // Receipts store canonical paths; /tmp is a symlink on macOS.
  const directory = `${realpathSync("/tmp")}/directory-fixture`;
  ledger.approveDirectory({ path: directory, access: "read" });
  const seen = [];
  const h = await realHost(
    () => ({ classifyReadOnlyTools: true }),
    async (_ctx, _config, action, _project, approvals) => {
      seen.push(approvals);
      return approvals.length && !action.includes("git push")
        ? { decision: "allow", tier: "explicit_intent", reason: "Ordinary operation in approved directory" }
        : { decision: "block", tier: "soft_deny", reason: "Separate authorization needed" };
    }, {}, {
      scope: () => undefined, has: () => false, remember() {},
      context: (toolName, cwd, input) => ledger.directoryApprovals(undefined, { toolName, cwd, input }),
    },
  );
  let id = 0;
  const review = async (toolName, input) => {
    const call = { toolName, toolCallId: `directory-${++id}`, input };
    await h.emit("tool_call", call);
    return h.service.links.get("pi-automode")({ ...call, toolCall: call }, {}, log);
  };
  expect((await review("read", { path: "/tmp/directory-fixture/a.txt" })).kind).toBe("allow");
  expect((await review("write", { path: "/tmp/directory-fixture/a.txt", content: "a" })).kind).toBe("deny");
  expect(seen.at(-1)).toEqual([]);
  ledger.approveDirectory({ path: directory, access: "write" });
  expect((await review("write", { path: "/tmp/directory-fixture/a.txt", content: "a" })).kind).toBe("allow");
  ledger.noteUserInput("continue");
  ledger.restore(structuredClone(ledger.snapshot()));
  expect((await review("write", { path: "/tmp/directory-fixture/new/b.txt", content: "b" })).kind).toBe("allow");
  expect((await review("bash", { command: "git push origin HEAD" })).kind).toBe("deny");
  expect(seen.at(-1)).toHaveLength(2);
  for (const grant of ledger.grantList()) ledger.revoke(grant.key);
  expect((await review("write", { path: "/tmp/directory-fixture/a.txt", content: "a" })).kind).toBe("deny");
  expect(h.classifierCalls()).toBe(6);
});

test("retired todo calls no longer exempt codemode from classification", async () => {
  const seen = [];
  const h = await realHost(() => ({}), async (_ctx, _cfg, action) => {
    seen.push(action);
    return action.includes("git push")
      ? { decision: "block", tier: "soft_deny", reason: "Publishing was not authorized" }
      : { decision: "allow", tier: "allow", reason: "No external side effects" };
  });
  const codes = [
    'for (const id of [40,41]) text(await tools.todo({action:"delete",id}));',
    'await tools.todo({action:"delete",id:40}); await tools.bash({command:"git push origin main"});',
  ];
  for (const [index, code] of codes.entries()) {
    const call = { toolName: "codemode", toolCallId: `bookkeeping-${index}`, input: { code } };
    await h.emit("tool_call", call);
    const result = await h.service.links.get("pi-automode")({ ...call, toolCall: call }, {}, log);
    expect(result.kind).toBe(index === 0 ? "allow" : "deny");
  }
  expect(h.classifierCalls()).toBe(2);
  expect(seen[0]).toContain("tools.todo");
  expect(seen[1]).toContain("git push origin main");
});

test("linked approval questions do not classify the requested action but retain explicit tool denials", async () => {
  const call = { toolName: "ask_for_approval", toolCallId: "review", input: { denialId: "d1" } };
  const h = await realHost(() => ({}));
  expect(await h.emit("tool_call", call)).toBeUndefined();
  expect(await h.service.links.get("pi-automode")({ toolName: call.toolName, toolCallId: call.toolCallId }, {}, log)).toEqual({ kind: "allow" });
  expect(h.classifierCalls()).toBe(0);
  const denied = await realHost(() => ({ permissionDeny: [parseToolPattern("ask_for_approval")] }));
  expect((await denied.emit("tool_call", call))?.block).toBe(true);
  expect(denied.classifierCalls()).toBe(0);
});

test("retired todo calls retain explicit wrapper and nested-tool denials", async () => {
  for (const toolName of ["codemode", "todo"]) {
    const h = await realHost(() => ({ permissionDeny: [parseToolPattern(`${toolName}(*)`)] }));
    const input = toolName === "todo" ? { action: "delete", id: 37 } : { code: 'await tools.todo({action:"delete",id:37});' };
    expect((await h.emit("tool_call", { toolName, toolCallId: "denied-bookkeeping", input }))?.block).toBe(true);
    expect(h.classifierCalls()).toBe(0);
  }
});
  test("Bash parse failures stay blocked without claiming an unrelated secret-path match", async () => {
    const h = await realHost(() => ({ permissionDeny: [parseToolPattern("bash(*/run/agenix/*)")] }));
    const result = await h.emit("tool_call", {
      ...event, input: { command: "echo 'unterminated" },
    });
    expect(result?.block).toBe(true);
    expect(result.reason).toContain("Bash analysis failed");
    expect(result.reason).not.toContain("Blocked by permissions.deny:");
    expect(result.reason).not.toContain("/run/agenix/");
    expect(h.classifierCalls()).toBe(0);
    expect(h.state().blockedActions).toBe(1);
  });

  test("Bash analysis uncertainty requests exact-action review, not a policy override", async () => {
    const prompts = [];
    let confirmed = 0;
    const h = await realHost(() => ({ permissionDeny: [parseToolPattern("bash(*/run/agenix/*)")], permissionAsk: [parseToolPattern("bash(git push*)")] }), undefined, {
      hasUI: true, mode: "tui", ui: { notify() {}, setStatus() {}, theme: { fg: (_color, text) => text }, confirm: async (title, body) => { prompts.push({ title, body }); return true; } },
    }, { scope: () => undefined, has: () => false, remember() {}, confirmed: () => { confirmed++; } });
    const call = { ...event, input: { command: "echo 'unterminated" } };
    expect(await h.emit("tool_call", call)).toBeUndefined();
    expect(prompts).toHaveLength(1);
    expect(prompts[0].body).toContain(call.input.command);
    expect(prompts[0].body).toContain("exact action");
    expect(await h.service.links.get("pi-automode")({ ...call, toolCall: call }, {}, log)).toEqual({ kind: "allow" });
    expect(prompts).toHaveLength(1);
    expect(h.state()?.blockedActions ?? 0).toBe(0);
    expect(h.classifierCalls()).toBe(0);
    expect(confirmed).toBe(1); // Native directory gates see the same exact-action receipt.
    await h.emit("tool_call", { ...call, input: { command: "echo 'different" } });
    expect(prompts).toHaveLength(2);
    await h.emit("tool_call", { ...call, toolCallId: "retry" });
    expect(prompts).toHaveLength(3); // A retry is a new execution, not the pre-pass/link pair.
  });

  test("analysis review honors the integrated mode decision without caching a YOLO grant", async () => {
    let reviews = 0;
    let yolo = true;
    const h = await realHost(() => ({}), undefined, {
      hasUI: true, mode: "tui", ui: { notify() {}, setStatus() {}, theme: { fg: (_color, text) => text }, confirm: async () => { throw new Error("host owns this review"); } },
    }, undefined, undefined, async () => { reviews++; return yolo ? "yolo" : undefined; });
    const call = { ...event, input: { command: "echo 'unterminated" } };
    expect(await h.emit("tool_call", call)).toBeUndefined();
    yolo = false;
    expect((await h.emit("tool_call", call))?.block).toBe(true);
    expect(reviews).toBe(2);
  });

  test("unsupported analysis of valid Bash asks, but concrete hard denials never ask", async () => {
    let prompts = 0;
    const ui = { notify() {}, setStatus() {}, theme: { fg: (_color, text) => text }, confirm: async () => { prompts++; return true; } };
    const unsupported = () => { throw new Error("unsupported shell syntax"); };
    const h = await realHost(() => ({}), undefined, { hasUI: true, mode: "tui", ui }, undefined, unsupported);
    expect(await h.emit("tool_call", { ...event, input: { command: "printf '%s\\n' ok" } })).toBeUndefined();
    expect(prompts).toBe(1);
    const denied = await realHost(() => ({ permissionDeny: [parseToolPattern("bash(*/run/agenix/*)")] }), undefined,
      { hasUI: true, mode: "tui", ui }, undefined, unsupported);
    expect((await denied.emit("tool_call", { ...event, input: { command: "cat /run/agenix/test" } }))?.reason).toContain("permissions.deny");
    const wholeTool = await realHost(() => ({ permissionDeny: [parseToolPattern("bash")] }), undefined,
      { hasUI: true, mode: "tui", ui }, undefined, unsupported);
    expect((await wholeTool.emit("tool_call", event))?.reason).toContain("permissions.deny");
    const hard = await realHost(() => ({}), undefined, { hasUI: true, mode: "tui", ui });
    expect((await hard.emit("tool_call", { ...event, input: { command: "rm -rf /" } }))?.block).toBe(true);
    expect(prompts).toBe(1);
  });

  test("Bash analysis review rejects cancelled, stale and declined answers", async () => {
    for (const variant of ["cancel", "session", "input", "deny"]) {
      const controller = new AbortController();
      let sessionId = "first";
      const call = { ...event, input: { command: "echo 'unterminated" } };
      const h = await realHost(() => ({}), undefined, {
        hasUI: true, mode: "tui", signal: controller.signal,
        sessionManager: { getSessionId: () => sessionId, getEntries: () => [] },
        ui: { notify() {}, setStatus() {}, theme: { fg: (_color, text) => text }, confirm: async () => {
          if (variant === "cancel") controller.abort();
          if (variant === "session") sessionId = "second";
          if (variant === "input") call.input.command = "echo 'changed";
          return variant !== "deny";
        } },
      });
      expect((await h.emit("tool_call", call))?.block).toBe(true);
      if (variant === "cancel") expect(h.state()?.recentDenials ?? []).toEqual([]);
      else expect(h.state().recentDenials[0].kind).toBe("bash-analysis");
      expect(h.classifierCalls()).toBe(0);
    }
  });

  test("a concrete secret-path match still names the deny rule", async () => {
    const h = await realHost(() => ({ permissionDeny: [parseToolPattern("bash(*/run/agenix/*)")] }));
    const result = await h.emit("tool_call", {
      ...event, input: { command: "cat /run/agenix/test-credential" },
    });
    expect(result?.block).toBe(true);
    expect(result.reason).toContain("Blocked by permissions.deny: bash(*/run/agenix/*)");
    expect(h.classifierCalls()).toBe(0);
  });
