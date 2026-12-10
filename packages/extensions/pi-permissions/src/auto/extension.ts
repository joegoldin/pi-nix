import { AUTHORITY_CANCELLED } from "../engine/authority/pending-authority.ts";
import { coordinationKind } from "./coordination.ts";
import { canonicalJson } from "../ui/call-label.ts";
import type { ApprovalReview } from "../denials.ts";
import type { RemotePermissionReview } from "../remote-review.ts";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ExtensionAPI,
  ExtensionContext,
  SlashCommandInfo,
} from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import {
  classifierReasoningForConfig,
  defaultClassifyAction,
  serializeClassifierAction,
} from "./classifier.ts";
import { analyzeBash, MAX_BASH_SOURCE_LENGTH, type BashAnalysis } from "./bash.ts";
import {
  AUTO_MODE_GUIDANCE,
  DEFAULT_ALLOW,
  DEFAULT_ENVIRONMENT,
  DEFAULT_HARD_DENY,
  DEFAULT_PROTECTED_PATHS,
  DEFAULT_SOFT_DENY,
  PATH_BEARING_TOOLS,
  PI_GLOBAL_SETTINGS,
  READ_ONLY_TOOLS,
} from "./constants.ts";
import {
  type GlobalConfigPreparation,
  loadEffectiveConfigWithDiagnostics,
  prepareGlobalConfig,
  writeGlobalClassifierModel,
} from "./config.ts";
import { DETERMINISTIC_ONLY, INTERRUPTED } from "./permission-chain.ts";
import { askBeforeBlock as askUserBeforeBlock } from "../ui/block-prompt.ts";
import { deterministicHardDeny } from "./hard-deny.ts";
import {
  createLogger,
  newDecisionId,
  resolveLogPath,
  type Logger,
} from "./log.ts";
import { formatModelSpec, parseModelSpec } from "./model.ts";
import { promptForClassifierModel } from "./model-selector.ts";
import {
  matchesAllowedToolPatterns,
  matchesDeniedPath,
  matchesToolPattern,
  matchingBashCommandText,
  recursiveSearchMayReachDeniedPath,
} from "./permissions.ts";
import {
  extractInputPath,
  isInside,
  isProtectedPath,
  resolvePathForPolicy,
  resolveToolInputPath,
} from "./paths.ts";
import {
  actionSummary,
  formatDenials,
  pushDenial,
  restoreState,
  statusLine,
  statusText,
} from "./state.ts";
import { loadedContextFromSystemPromptOptions } from "./transcript.ts";
import type {
  AutoModeState,
  ClassifierReasoningLog,
  ClassifyAction,
  ClassifyResult,
  ConfigLoadResult,
  DecisionKind,
  DenialRecord,
  EffectiveConfig,
  VerifiedApproval,
} from "./types.ts";
import { safeJson, truncateMiddle } from "./utils.ts";

const INSPECT_TOOL = "automode_inspect";
const INSPECTION_ACTIONS = ["status", "config", "defaults", "denials"] as const;
type InspectionAction = (typeof INSPECTION_ACTIONS)[number];

function matchedCommandSummary(command: string | undefined): string | undefined {
  return command ? truncateMiddle(command, 500) : undefined;
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

const EXTENSION_PATH = canonicalPath(fileURLToPath(import.meta.url));
// pi-permissions: upstream's entry is ../auto-mode.ts beside this directory.
// Here the auto-mode entry is index.ts inside it, and pi loads the package's
// own entry one level up, which registers this extension's tools.
const EXTENSION_ENTRY_PATHS = new Set([
  canonicalPath(resolve(dirname(EXTENSION_PATH), "index.ts")),
  canonicalPath(resolve(dirname(EXTENSION_PATH), "../index.ts")),
]);

export function modelVisibleConfigDiagnostics(
  diagnostics: string[],
): string[] {
  return diagnostics.map((diagnostic) =>
    diagnostic.replace(
      /invalid JSON \([\s\S]*\)$/,
      "invalid JSON (parser details omitted from model-visible output)",
    )
  );
}

function projectIsTrusted(
  ctx: { isProjectTrusted?: () => boolean },
): boolean {
  return typeof ctx.isProjectTrusted === "function"
    ? ctx.isProjectTrusted()
    : false;
}

export type PiAutomodeOptions = {
  /** Explicitly registered native transport; absent leaves RPC approval unavailable. */
  remoteReview?: Pick<RemotePermissionReview, "available" | "ask">;
  /** Integrated host cancels pending analysis review when mode/session changes. */
  reviewAnalysis?: (ctx: ExtensionContext, ask: (signal?: AbortSignal) => Promise<boolean>) => Promise<"user" | "yolo" | undefined>;
  /** Trusted block provenance for a later native approval request; never model-supplied. */
  onDenied?: (review: ApprovalReview) => void;
  /** Shared session ledger, owned by pi-permissions rather than this classifier. */
  approvals?: {
    prepare?(ctx: ExtensionContext, config: EffectiveConfig, toolName: string, input: Record<string, unknown>, loadedContext: string, reason: string): Promise<{ scope: string; futureScope?: string; remember(future: boolean): boolean } | undefined>;
    context?(toolName: string, cwd: string, input: Record<string, unknown>): readonly VerifiedApproval[];
    confirmed?(): void;
    scope(toolName: string, input: unknown, cwd: string): string | undefined;
    has(toolName: string, input: unknown, cwd: string): boolean;
    remember(toolName: string, input: unknown, cwd: string): void;
  };
  /** Override config loading in tests. Runtime code uses Pi-owned disk settings. */
  loadConfig?: (cwd: string, projectTrusted: boolean) => EffectiveConfig;
  /** Override classifier calls in tests so unit tests never need a real LLM/API key. */
  classifyAction?: ClassifyAction;
  /** Override classifier-model persistence in tests. Runtime code writes the active global config. */
  saveClassifierModel?: (classifierModel: string) => void;
  /** Override global config migration and path selection in tests. */
  prepareGlobalConfig?: () => GlobalConfigPreparation;
  /** Override the application-owned observability log root in tests. */
  logRoot?: string;
  /** Override the observability log clock in tests. */
  now?: () => Date;
  /** Override Bash analysis in tests. Runtime code uses unbash. */
  analyzeBash?: typeof analyzeBash;
  /**
   * pi-permissions: handed this extension's controls once it is set up, so the
   * /permissions menu can show and change what /permissions auto does.
   */
  onControls?: (controls: AutoModeControls) => void;
};

/** What the /permissions menu reads and drives (pi-permissions). */
export type AutoModeSnapshot = {
  enabled: boolean;
  /** Set for this session, over the configured value. */
  enabledOverride?: boolean;
  classifierModel?: string;
  askOnBlock?: { enabled: boolean; timeoutSeconds: number };
  checkedActions: number;
  blockedActions: number;
  classifierAllowed: number;
  classifierDenied: number;
  logEnabled: boolean;
  logFile: string;
  diagnostics: string[];
};

export type AutoModeControls = {
  snapshot(ctx: ExtensionContext): AutoModeSnapshot;
  /** Runs a /permissions auto subcommand: "on", "off", "reload", "reset", "model". */
  run(args: string, ctx: ExtensionContext): Promise<void>;
};

function isInstalledSkillRead(path: string, skills: SlashCommandInfo[]): boolean {
  try {
    const target = realpathSync(path);
    if (extname(target).toLowerCase() !== ".md" || !statSync(target).isFile()) return false;
    return skills.some(command => {
      if (command.source !== "skill" || command.sourceInfo.scope === "project") return false;
      const location = command.sourceInfo.path;
      try {
        const skill = realpathSync(location);
        if (target === skill) return true;
        // A legacy standalone skill grants only its own file. Resolve the
        // directory separately so a linked SKILL.md cannot grant its target's siblings.
        if (basename(location) !== "SKILL.md") return false;
        const root = realpathSync(dirname(location));
        return isInside(skill, root) && isInside(target, root);
      } catch { return false; }
    });
  } catch { return false; }
}

type LogCtx = {
  deterministicOnly?: boolean;
  logger: Logger;
  decisionId: string;
  classifierModel?: string;
  reasoning: ClassifierReasoningLog;
};

/** Append ccusage-compatible usage and optional classifier I/O entries. */
function logClassifierIo(decision: ClassifyResult, log: LogCtx): void {
  if (decision.reasoning) log.reasoning = decision.reasoning;
  if (decision.io) log.reasoning = decision.io.reasoning;
  if (!log.logger.enabled || !decision.io) return;

  for (const attempt of decision.io.attempts) {
    const response = attempt.response;
    if (!response) continue;
    log.logger.append({
      type: "message",
      timestamp: new Date(response.timestamp).toISOString(),
      message: {
        role: "assistant",
        model: response.model,
        usage: response.usage,
      },
    });
  }

  if (!log.logger.classifierIo) return;
  log.logger.append({
    type: "classifier",
    ts: new Date().toISOString(),
    decisionId: log.decisionId,
    model: decision.io.model,
    reasoning: decision.io.reasoning,
    prompt: decision.io.prompt,
    attempts: decision.io.attempts,
    durationMs: decision.io.durationMs,
    parsed: {
      decision: decision.decision,
      tier: decision.tier,
      reason: decision.reason,
    },
  });
}

/** Create a Pi extension instance. Default export uses production dependencies. */
export function createPiAutomode(options: PiAutomodeOptions = {}) {
  const classify = options.classifyAction ?? defaultClassifyAction;
  const now = options.now ?? (() => new Date());

  return function piAutomode(pi: ExtensionAPI) {
    const globalConfig = options.prepareGlobalConfig?.() ??
      (options.loadConfig
        ? { status: "current" as const, activePath: PI_GLOBAL_SETTINGS[0] }
        : prepareGlobalConfig());
    const loadConfigWithDiagnostics = (
      cwd: string,
      projectTrusted: boolean,
    ): ConfigLoadResult => {
      const result = options.loadConfig
        ? {
          config: options.loadConfig(cwd, projectTrusted),
          diagnostics: [],
        }
        : loadEffectiveConfigWithDiagnostics(
          cwd,
          projectTrusted,
          globalConfig.activePath,
        );
      return globalConfig.diagnostic
        ? {
          ...result,
          diagnostics: [...result.diagnostics, globalConfig.diagnostic],
        }
        : result;
    };
    const persistClassifierModel = options.saveClassifierModel ??
      ((classifierModel: string) =>
        writeGlobalClassifierModel(classifierModel, globalConfig.activePath));
    const saveClassifierModel = globalConfig.writeBlockedReason
      ? (_classifierModel: string) => {
        throw new Error(globalConfig.writeBlockedReason);
      }
      : persistClassifierModel;
    let loadResult = loadConfigWithDiagnostics(process.cwd(), false);
    let config: EffectiveConfig = loadResult.config;
    let configDiagnostics: string[] = loadResult.diagnostics;
    let state: AutoModeState = {
      checkedActions: 0,
      blockedActions: 0,
      classifierAllowed: 0,
      classifierDenied: 0,
      recentDenials: [],
    };
    let loadedContext = "";
    let globalConfigNoticeShown = false;

    function effectiveConfig(): EffectiveConfig {
      return {
        ...config,
        enabled: state.enabledOverride ?? config.enabled,
      };
    }

    function ownsInspectionTool(): boolean {
      const tool = pi.getAllTools().find(({ name }) => name === INSPECT_TOOL);
      if (!tool) return false;
      const sourcePath = canonicalPath(tool.sourceInfo.path);
      return sourcePath === EXTENSION_PATH || EXTENSION_ENTRY_PATHS.has(sourcePath);
    }

    function persist(): void {
      pi.appendEntry("pi-automode-state", state);
    }

    function updateUi(ctx: ExtensionContext): void {
      if (!ctx.hasUI) return;
      const cfg = effectiveConfig();
      const text = statusLine(cfg, state);
      ctx.ui.setStatus(
        "pi-automode",
        cfg.enabled
          ? ctx.ui.theme.fg("accent", text)
          : ctx.ui.theme.fg("dim", text),
      );
    }

    function inspectAutomode(
      action: InspectionAction,
      ctx: ExtensionContext,
    ): unknown {
      const cfg = effectiveConfig();
      if (action === "status") {
        const status = [
          `enabled: ${cfg.enabled ? "yes" : "no"}`,
          `classifier: ${cfg.classifierModel ?? "current session model"}`,
          `classifier reasoning: ${cfg.classifierReasoningLevel ?? "server default"}`,
          `checked actions: ${state.checkedActions}`,
          `blocked actions: ${state.blockedActions}`,
          `classifier allowed: ${state.classifierAllowed}`,
          `classifier denied: ${state.classifierDenied}`,
          `permissions.deny rules: ${cfg.permissionDeny.length}`,
          `permissions.ask rules: ${cfg.permissionAsk.length}`,
          `permissions.allow rules: ${cfg.permissionAllow.length}`,
          `environment entries: ${cfg.environment.length}`,
          `allow entries: ${cfg.allow.length}`,
          `soft_deny entries: ${cfg.softDeny.length}`,
          `hard_deny entries: ${cfg.hardDeny.length}`,
          `last decision: ${state.lastDecision ?? "none"}`,
          "last reason: omitted from model-visible inspection",
        ].join("\n");
        return {
          status,
          state: {
            enabledOverride: state.enabledOverride,
            lastDecision: state.lastDecision,
            checkedActions: state.checkedActions,
            blockedActions: state.blockedActions,
            classifierAllowed: state.classifierAllowed,
            classifierDenied: state.classifierDenied,
          },
        };
      }
      if (action === "config") {
        return {
          config: cfg,
          logFile: resolveLogPath(
            ctx.sessionManager.getSessionFile?.(),
            ctx.sessionManager.getSessionDir?.() ?? "",
            ctx.sessionManager.getSessionId?.() ?? "unknown",
            ctx.cwd,
            options.logRoot,
            now(),
          ),
          diagnostics: modelVisibleConfigDiagnostics(configDiagnostics),
        };
      }
      if (action === "defaults") {
        return {
          environment: DEFAULT_ENVIRONMENT,
          allow: DEFAULT_ALLOW,
          protectedPaths: DEFAULT_PROTECTED_PATHS,
          soft_deny: DEFAULT_SOFT_DENY,
          hard_deny: DEFAULT_HARD_DENY,
        };
      }
      const denials = state.recentDenials.slice().reverse().map((denial) => ({
        timestamp: denial.timestamp,
        kind: denial.kind,
        toolName: denial.toolName,
      }));
      return {
        summary: denials.length === 0
          ? "No recent auto-mode denials."
          : `${denials.length} recent auto-mode denial(s). Reasons and action payloads are omitted.`,
        denials,
      };
    }

    function blockedToolReason(reason: string): string {
      return `[pi-automode] Action blocked; the tool did not run. ${reason} Do not claim success, rely on effects from this call, or attempt an equivalent workaround. Report the block to the user before continuing with dependent work. Independent work can continue.`;
    }

    function block(
      ctx: ExtensionContext,
      denial: DenialRecord,
      logCtx: LogCtx,
      review: ApprovalReview = { eligible: false, response: "unasked" },
    ): { block: true; reason: string } {
      options.onDenied?.(review);
      if (logCtx.deterministicOnly) state.checkedActions += 1;
      state.blockedActions += 1;
      state.lastDecision = "block";
      state.lastReason = denial.reason;
      pushDenial(state, denial);
      persist();
      updateUi(ctx);
      if (logCtx.logger.enabled) {
        logCtx.logger.append({
          type: "decision",
          ts: new Date().toISOString(),
          decisionId: logCtx.decisionId,
          sessionId: ctx.sessionManager.getSessionId?.(),
          cwd: ctx.cwd,
          tool: denial.toolName,
          summary: denial.action,
          kind: denial.kind,
          outcome: "block",
          reason: denial.reason,
          classifierModel: logCtx.classifierModel,
          reasoning: logCtx.reasoning,
        });
      }
      if (ctx.hasUI) {
        ctx.ui.notify(
          `Auto mode blocked ${denial.toolName}: ${denial.reason}`,
          "warning",
        );
      }
      return {
        block: true,
        reason: blockedToolReason(denial.reason),
      };
    }

    // Esc with messages queued interrupts the turn to send them: the user
    // stepping in with guidance, not a verdict on the action. pi-custom marks
    // that abort on globalThis while it settles; a plain Esc is a cancel and
    // keeps upstream's handling. Interrupted, the tool still does not run, but
    // nothing is counted, listed or announced as a denial, and the reason says
    // what happened rather than that the action was refused.
    function steering(ctx: ExtensionContext): boolean {
      return Boolean(ctx.signal?.aborted) &&
        (ctx.signal?.reason === AUTHORITY_CANCELLED ||
          (globalThis as Record<symbol, unknown>)[Symbol.for("pi-custom.steering")] === true);
    }

    // Calls the user allowed at a block's prompt, by tool call id. One call can
    // raise several permission requests; the first answer covers the rest.
    const userApproved = new Set<string>();
    // A receipt covers only this native call's exact input in this session.
    // The deterministic pre-pass and authorizer link may inspect it separately.
    const analysisReviews = new Map<string, string>();
    let analysisGeneration = 0;
    const clearAnalysisReviews = () => { analysisGeneration++; analysisReviews.clear(); };
    pi.on("session_start", clearAnalysisReviews);
    pi.on("session_shutdown", clearAnalysisReviews);
    pi.on("input", clearAnalysisReviews);
    pi.on("tool_result", event => {
      // A completed call cannot lend its receipt to a replay of that call id.
      for (const key of analysisReviews.keys()) {
        if (JSON.parse(key)[2] === event.toolCallId) analysisReviews.delete(key);
      }
    });

    // Ask before a classifier block stands (askOnBlock, pi-nix patch). Only a
    // classifier block asks: a permissions.deny or denied path is a line the
    // operator drew in config. The prompt counts down; with no answer in time
    // the block stands, so an unattended run carries on as it would have, and
    // the reason says no one answered, so a later go-ahead from the user can
    // clear it. Raised on the permission prompt channel so a notifier sees it.
    // pi-permissions: the prompt is ../ui/block-prompt.ts, drawn as this
    // setup's other dialogs are. RPC needs an explicitly registered live review
    // transport; ordinary headless sessions still block without asking.
    async function askBeforeBlock(
      ctx: ExtensionContext,
      cfg: EffectiveConfig,
      toolName: string,
      input: unknown,
      reason: string,
      logCtx: LogCtx,
      scope?: string,
      futureScope?: string,
    ): Promise<"allow-session" | "allow-future" | "allow" | "deny" | "timeout" | undefined> {
      const ask = cfg.askOnBlock;
      if (!ask?.enabled || !ctx.hasUI || (ctx.mode !== "tui" && (ctx.mode !== "rpc" || !options.remoteReview?.available(ctx))) || logCtx.deterministicOnly || ctx.signal?.aborted) return undefined;
      const requestId = `pi-automode-${logCtx.decisionId}`;
      emitPermissionEvent("permissions:ui_prompt", { requestId, toolName, surface: toolName });
      const question = { toolName, input, reason, timeoutSeconds: ask.timeoutSeconds, scope, futureScope };
      const answer = ctx.mode === "rpc" ? await options.remoteReview?.ask(ctx, question) : await askUserBeforeBlock(ctx, question);
      emitPermissionEvent("permissions:decision", {
        requestId,
        surface: toolName,
        result: answer === "allow" || answer === "allow-session" || answer === "allow-future" ? "allow" : "deny",
        resolution: steering(ctx) ? "interrupted" : answer === "allow" || answer === "allow-session" || answer === "allow-future" ? "user_approved" : answer === "deny" ? "user_denied" : "confirmation_unavailable",
      });
      return answer;
    }

    function emitPermissionEvent(channel: string, data: Record<string, unknown>): void {
      const events = (pi as { events?: { emit?: unknown } }).events;
      if (typeof events?.emit !== "function") return;
      try {
        (events.emit as (channel: string, data: unknown) => void)(channel, data);
      } catch {
        // A notification must never break a tool call.
      }
    }

    function interrupted(
      ctx: ExtensionContext,
      kind: DecisionKind,
      toolName: string,
      summary: string,
      logCtx: LogCtx,
    ): { block: true; reason: string; [INTERRUPTED]: true } {
      if (logCtx.logger.enabled) {
        logCtx.logger.append({
          type: "decision",
          ts: new Date().toISOString(),
          decisionId: logCtx.decisionId,
          sessionId: ctx.sessionManager.getSessionId?.(),
          cwd: ctx.cwd,
          tool: toolName,
          summary,
          kind,
          outcome: "interrupted",
          reason: "Interrupted by the user",
          classifierModel: logCtx.classifierModel,
          reasoning: logCtx.reasoning,
        });
      }
      return {
        block: true,
        reason:
          ctx.signal?.reason === AUTHORITY_CANCELLED
            ? "[pi-automode] The user interrupted the turn's pending permission review by changing mode or session. This was not a denial; the owning permission gate decides whether the action can run."
            : "[pi-automode] The user interrupted the turn to give guidance before auto mode decided, so the tool did not run. This was not a denial: the action was neither approved nor refused. Follow what the user says next.",
        [INTERRUPTED]: true,
      };
    }

    function allow(
      ctx: ExtensionContext,
      kind: DecisionKind,
      reason: string,
      toolName: string,
      summary: string,
      logCtx: LogCtx,
    ): undefined {
      state.lastDecision = "allow";
      state.lastReason = reason;
      persist();
      updateUi(ctx);
      if (logCtx.logger.enabled) {
        logCtx.logger.append({
          type: "decision",
          ts: new Date().toISOString(),
          decisionId: logCtx.decisionId,
          sessionId: ctx.sessionManager.getSessionId?.(),
          cwd: ctx.cwd,
          tool: toolName,
          summary,
          kind,
          outcome: "allow",
          reason,
          classifierModel: logCtx.classifierModel,
          reasoning: logCtx.reasoning,
        });
      }
      return undefined;
    }

    pi.on("session_start", (_event, ctx) => {
      loadResult = loadConfigWithDiagnostics(
        ctx.cwd,
        projectIsTrusted(ctx),
      );
      config = loadResult.config;
      configDiagnostics = loadResult.diagnostics;
      state = restoreState(ctx);
      if (
        ctx.hasUI &&
        globalConfig.notification &&
        !globalConfigNoticeShown
      ) {
        ctx.ui.notify(
          globalConfig.notification,
          globalConfig.status === "migrated" ? "info" : "warning",
        );
        globalConfigNoticeShown = true;
      }
      updateUi(ctx);
    });

    pi.on("before_agent_start", (event) => {
      const cfg = effectiveConfig();
      if (!cfg.enabled) return undefined;
      loadedContext = loadedContextFromSystemPromptOptions(
        event.systemPromptOptions,
      );
      return { systemPrompt: `${event.systemPrompt}\n\n${AUTO_MODE_GUIDANCE}` };
    });

    // Recursive searches whose scope can reach a denied path still run; what
    // they found under denied paths is withheld from the result instead.
    // Blocking the call outright made every search fail as soon as a denied
    // pattern could match anywhere, which "*.env" always can. toolCallId ->
    // the search root the result's relative paths are under.
    const searchRedactions = new Map<string, string>();

    pi.on("tool_result", (event) => {
      const root = searchRedactions.get(event.toolCallId);
      if (root === undefined) return undefined;
      searchRedactions.delete(event.toolCallId);
      const denied = effectiveConfig().deniedPaths;
      let withheld = 0;
      const pathOf = (line: string): string | undefined => {
        if (event.toolName === "grep") {
          // "path:N: text" for a match, "path-N- text" for context.
          return /^(.+?)(?::\d+: |-\d+- )/.exec(line)?.[1];
        }
        // find: one path per line; notices are bracketed.
        const path = line.trim();
        return path && !path.startsWith("[") ? path : undefined;
      };
      const keep = (line: string): boolean => {
        const rel = pathOf(line);
        if (rel === undefined) return true;
        const abs = resolve(root, rel);
        const hit =
          matchesDeniedPath(abs, denied) ||
          matchesDeniedPath(resolvePathForPolicy(abs) ?? abs, denied);
        if (hit) withheld++;
        return !hit;
      };
      const content = event.content.map((part) =>
        part.type === "text"
          ? { ...part, text: part.text.split("\n").filter(keep).join("\n") }
          : part,
      );
      if (withheld === 0) return undefined;
      const last = content.findLastIndex((part) => part.type === "text");
      if (last >= 0) {
        const part = content[last] as { type: "text"; text: string };
        content[last] = {
          ...part,
          text: `${part.text}\n\n[${withheld} result lines under paths denied by policy were withheld]`,
        };
      }
      // Replacing content alone would drop structuredContent, which still
      // carries the withheld lines for programmatic callers.
      return { content, structuredContent: undefined };
    });

    pi.on("tool_call", async (event, ctx) => {
      // Enforcement order:
      // 1. permission deny/ask rules,
      // 2. deterministic hard-deny checks that never consult the model,
      // 3. extension-owned read-only inspection tool,
      // 4. deterministic path denials,
      // 5. accepted ask rules force classifier review and skip all allow tiers,
      // 6. installed skill, inside-CWD, permissions.allow, and read-only allow tiers,
      // 7. classifier for every remaining action, fail-closed on setup/parse errors.
      const cfg = effectiveConfig();
      if (!cfg.enabled) return undefined;
      const deterministicOnly = Boolean(
        (event as unknown as Record<symbol, unknown>)[DETERMINISTIC_ONLY],
      );

      const input = event.input as Record<string, unknown>;
      const summary = actionSummary(event.toolName, input);
      const logCtx: LogCtx = {
        deterministicOnly,
        logger: createLogger({
          enabled: cfg.log.enabled,
          classifierIo: cfg.log.classifierIo,
          sessionFile: ctx.sessionManager.getSessionFile?.(),
          sessionDir: ctx.sessionManager.getSessionDir?.() ?? "",
          sessionCwd: ctx.cwd,
          sessionId: ctx.sessionManager.getSessionId?.() ?? "unknown",
          logRoot: options.logRoot,
          now: now(),
        }),
        decisionId: newDecisionId(),
        classifierModel: cfg.classifierModel,
        reasoning: classifierReasoningForConfig(cfg.classifierReasoningLevel),
      };

      if (steering(ctx)) {
        return interrupted(ctx, "setup", event.toolName, summary, logCtx);
      }
      if (ctx.signal?.aborted) {
        if (!deterministicOnly) state.checkedActions += 1;
        return block(ctx, {
          timestamp: Date.now(),
          toolName: event.toolName,
          reason: "Cancelled",
          action: summary,
          kind: "setup",
        }, logCtx);
      }

      const isOwnedInspection = event.toolName === INSPECT_TOOL &&
        ownsInspectionTool();
      let bashAnalysis: BashAnalysis | undefined;
      if (event.toolName === "bash") {
        const source = typeof input.command === "string" ? input.command : "";
        try {
          bashAnalysis = (options.analyzeBash ?? analyzeBash)(source);
        } catch (error) {
          bashAnalysis = {
            source,
            commands: [],
            redirects: [],
            redirectTargets: [],
            structure: [],
            allowStructureSafe: false,
            errors: [{
              message: `Bash analysis failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            }],
          };
        }
      }
      if (!isOwnedInspection && !deterministicOnly) state.checkedActions += 1;

      const analysisFailed = !!bashAnalysis?.errors.length;
      // Keep matching concrete source/commands even when analysis is incomplete.
      // An unproven match is handled by exact-action review below, not a hard deny.
      const concreteAnalysis = analysisFailed ? { ...bashAnalysis!, errors: [] } : bashAnalysis;
      for (const pattern of cfg.permissionDeny) {
        if (
          matchesToolPattern(
            pattern,
            event.toolName,
            input,
            ctx.cwd,
            "match",
            concreteAnalysis,
          )
        ) {
          const matchedCommand = matchedCommandSummary(
            matchingBashCommandText(pattern, bashAnalysis),
          );
          if (isOwnedInspection && !deterministicOnly) state.checkedActions += 1;
          return block(ctx, {
            timestamp: Date.now(),
            toolName: event.toolName,
            reason: `Blocked by permissions.deny: ${pattern.raw}${
                matchedCommand ? `; matched command: ${matchedCommand}` : ""
              }`,
            action: summary,
            kind: "permissions.deny",
          }, logCtx);
        }
      }

      let askRequiresClassifier = false;
      // Failed analysis cannot establish a scoped ask match either. The exact
      // review below supplies the decision without asking again in the link.
      for (const pattern of deterministicOnly || analysisFailed ? [] : cfg.permissionAsk) {
        if (
          !matchesToolPattern(
            pattern,
            event.toolName,
            input,
            ctx.cwd,
            "match",
            bashAnalysis,
          )
        ) {
          continue;
        }
        if (!ctx.hasUI) {
          const matchedCommand = matchedCommandSummary(
            matchingBashCommandText(pattern, bashAnalysis),
          );
          if (isOwnedInspection && !deterministicOnly) state.checkedActions += 1;
          return block(ctx, {
            timestamp: Date.now(),
            toolName: event.toolName,
            reason:
              `Matched permissions.ask (${pattern.raw})${
                matchedCommand ? ` for command: ${matchedCommand}` : ""
              } but no UI is available`,
            action: summary,
            kind: "permissions.ask",
          }, logCtx);
        }
        const allowed = await ctx.ui.confirm(
          "Auto mode permission ask",
          `Rule: ${pattern.raw}\n\nAction:\n${summary}\n\nAllow this action to continue to auto-mode classification?`,
          { signal: ctx.signal },
        );
        if (!allowed && steering(ctx)) {
          return interrupted(ctx, "permissions.ask", event.toolName, summary, logCtx);
        }
        if (!allowed) {
          const matchedCommand = matchedCommandSummary(
            matchingBashCommandText(pattern, bashAnalysis),
          );
          if (isOwnedInspection && !deterministicOnly) state.checkedActions += 1;
          return block(ctx, {
            timestamp: Date.now(),
            toolName: event.toolName,
            reason: `Declined permissions.ask: ${pattern.raw}${
              matchedCommand ? `; matched command: ${matchedCommand}` : ""
            }`,
            action: summary,
            kind: "permissions.ask",
          }, logCtx);
        }
        askRequiresClassifier = true;
      }

      const deterministicReason = deterministicHardDeny(
        event.toolName,
        input,
        ctx.cwd,
        concreteAnalysis,
      );
      if (deterministicReason) {
        if (isOwnedInspection && !deterministicOnly) state.checkedActions += 1;
        return block(ctx, {
          timestamp: Date.now(),
          toolName: event.toolName,
          reason: deterministicReason,
          action: summary,
          kind: "deterministic-hard-deny",
        }, logCtx);
      }

      if (analysisFailed) {
        // A command too large for analysis is also too large to review intact.
        if (bashAnalysis!.source.length > MAX_BASH_SOURCE_LENGTH) return block(ctx, {
          timestamp: Date.now(), toolName: event.toolName,
          reason: `Bash input length ${bashAnalysis!.source.length} exceeds ${MAX_BASH_SOURCE_LENGTH}; cannot safely display an exact-action review.`,
          action: summary, kind: "bash-analysis",
        }, logCtx);
        const sessionId = ctx.sessionManager.getSessionId();
        const generation = analysisGeneration;
        const receiptKey = canonicalJson([sessionId, ctx.cwd, event.toolCallId]);
        const exactAction = canonicalJson([event.toolName, input]);
        if (event.toolCallId && analysisReviews.get(receiptKey) === exactAction) {
          if (!deterministicOnly) options.approvals?.confirmed?.();
          return deterministicOnly ? undefined : allow(ctx, "user", "Exact action approved after Bash analysis failed", event.toolName, summary, logCtx);
        }
        const reason = "Bash analysis failed; no policy violation was established. Explicit review of the exact action is required.";
        let approved: "user" | "yolo" | undefined;
        let declined = false;
        if (ctx.hasUI && ctx.mode === "tui" && !ctx.signal?.aborted) {
          try {
            const ask = async (signal = ctx.signal) => {
              const answer = await ctx.ui.confirm("Review Bash analysis failure", `${reason}\n\n${exactAction}\n\nAllow only this exact action? Hard restrictions still apply.`, { signal });
              declined = !answer && !signal?.aborted;
              return answer;
            };
            approved = options.reviewAnalysis
              ? await options.reviewAnalysis(ctx, ask)
              : await ask() ? "user" : undefined;
          } catch { /* An unavailable or cancelled dialog grants nothing. */ }
        }
        if (steering(ctx)) return interrupted(ctx, "bash-analysis", event.toolName, summary, logCtx);
        if (approved && generation === analysisGeneration && !ctx.signal?.aborted && ctx.sessionManager.getSessionId() === sessionId &&
            canonicalJson([event.toolName, input]) === exactAction &&
            canonicalJson([sessionId, ctx.cwd, event.toolCallId]) === receiptKey) {
          if (event.toolCallId && approved === "user") analysisReviews.set(receiptKey, exactAction);
          if (!deterministicOnly && approved === "user") options.approvals?.confirmed?.();
          return deterministicOnly ? undefined : allow(ctx, approved, approved === "yolo" ? "Allowed by YOLO after Bash analysis failed" : "Exact action approved after Bash analysis failed", event.toolName, summary, logCtx);
        }
        return block(ctx, { timestamp: Date.now(), toolName: event.toolName, reason: declined ? `${reason} The user declined this exact action.` : reason, action: summary, kind: "bash-analysis" }, logCtx, { eligible: false, response: declined ? "denied" : "unasked" });
      }

      if (isOwnedInspection && !askRequiresClassifier) return undefined;
      if (isOwnedInspection && !deterministicOnly) state.checkedActions += 1;

      const coordination = coordinationKind(event.toolName, input);
      if (!deterministicOnly && !askRequiresClassifier && coordination &&
          (coordination === "coordination" || !cfg.classifyReadOnlyTools)) {
        return allow(ctx, coordination, `Native ${coordination} tool: ${event.toolName}`, event.toolName, summary, logCtx);
      }

      // Deterministic path gate for file tools.
      //
      // `deniedPaths` always applies: a matching path is hard-denied before any
      // classifier or fast path, so secrets and system dirs never reach the
      // model. `allowInsideWorkingDirectory` adds a deterministic silent-allow
      // tier for file tools whose resolved path is inside the working
      // directory, and routes outside-CWD file access to the classifier
      // (bypassing the read-only fast path so reads outside the tree are
      // reviewed too).
      //
      // The gate is skipped entirely when both features are off, so the
      // default configuration costs no extra filesystem calls.
      let readOnlyFastPath =
        !askRequiresClassifier &&
        !cfg.classifyReadOnlyTools &&
        READ_ONLY_TOOLS.has(event.toolName);
      if (
        (cfg.deniedPaths.length > 0 || cfg.allowInsideWorkingDirectory) &&
        PATH_BEARING_TOOLS.has(event.toolName)
      ) {
        const inputPath = extractInputPath(event.toolName, input);
        if (inputPath !== undefined) {
          const resolved =
            resolveToolInputPath(event.toolName, ctx.cwd, inputPath) ??
            inputPath;
          const policyPath = resolvePathForPolicy(resolved) ?? resolved;
          const denied =
            cfg.deniedPaths.length > 0 &&
            (matchesDeniedPath(resolved, cfg.deniedPaths) ||
              matchesDeniedPath(policyPath, cfg.deniedPaths));
          if (denied) {
            return block(ctx, {
              timestamp: Date.now(),
              toolName: event.toolName,
              reason: `Path denied by policy: ${policyPath}`,
              action: summary,
              kind: "deterministic-path-deny",
            }, logCtx);
          }
          let recursiveSearch =
            event.toolName === "grep" || event.toolName === "find";
          if (recursiveSearch) {
            try {
              recursiveSearch = statSync(policyPath).isDirectory();
            } catch {
              // A missing search root will fail in the tool. Treat it as a
              // directory here so a denied scope cannot fail open in a race.
            }
          }
          const deniedSearchScope =
            recursiveSearch &&
            cfg.deniedPaths.length > 0 &&
            (recursiveSearchMayReachDeniedPath(resolved, cfg.deniedPaths) ||
              recursiveSearchMayReachDeniedPath(
                policyPath,
                cfg.deniedPaths,
              ));
          if (deniedSearchScope) {
            // Searching is not reading a denied file; showing one is. The
            // tool_result handler withholds denied paths from the output.
            searchRedactions.set(event.toolCallId, policyPath);
          }
          if (deterministicOnly) return undefined;
          if (event.toolName === "read" && !askRequiresClassifier && !cfg.classifyReadOnlyTools &&
              isInstalledSkillRead(resolved, pi.getCommands?.() ?? [])) {
            return allow(ctx, "installed-skill-read", "Read documentation from an installed skill", event.toolName, summary, logCtx);
          }
          if (cfg.allowInsideWorkingDirectory) {
            const policyCwd = resolvePathForPolicy(ctx.cwd) ?? ctx.cwd;
            if (isInside(policyPath, policyCwd)) {
              // Protected in-tree writes and accepted ask rules must still
              // reach the classifier. They cannot use the inside-CWD tier.
              const protectedWrite =
                (event.toolName === "write" || event.toolName === "edit") &&
                isProtectedPath(policyPath, policyCwd, cfg.protectedPaths);
              if (!askRequiresClassifier && !protectedWrite) {
                return allow(
                  ctx,
                  "inside-working-directory",
                  `Path inside working directory: ${policyPath}`,
                  event.toolName,
                  summary,
                  logCtx,
                );
              }
            }
            // Outside the working directory, protected writes, and accepted
            // ask rules must not use the read-only fast path.
            readOnlyFastPath = false;
          }
        }
      }

      if (deterministicOnly) return undefined;

      // Deterministic allow tier. It runs after every deterministic denial.
      // Accepted ask rules skip this tier and always reach the classifier.
      if (!askRequiresClassifier) {
        if (
          matchesAllowedToolPatterns(
            cfg.permissionAllow,
            event.toolName,
            input,
            ctx.cwd,
            bashAnalysis,
          )
        ) {
          // A protected-path write/edit is never covered by permissions.allow;
          // it stays on the classifier path (same rule as the inside-CWD tier).
          let protectedWrite = false;
          if (event.toolName === "write" || event.toolName === "edit") {
            const inputPath = extractInputPath(event.toolName, input);
            const resolved = inputPath === undefined
              ? undefined
              : resolveToolInputPath(event.toolName, ctx.cwd, inputPath) ??
                inputPath;
            if (
              resolved !== undefined &&
              isProtectedPath(resolved, ctx.cwd, cfg.protectedPaths)
            ) {
              protectedWrite = true;
            }
          }
          if (!protectedWrite) {
            return allow(
              ctx,
              "permissions.allow",
              "Allowed by permissions.allow",
              event.toolName,
              summary,
              logCtx,
            );
          }
        }
      }

      if (readOnlyFastPath) {
        return allow(
          ctx,
          "read-only",
          `Read-only built-in tool: ${event.toolName}`,
          event.toolName,
          summary,
          logCtx,
        );
      }

      // Asking the operator is not executing the operation described in the
      // question. Deterministic denials above still apply to the tool itself.
      if (event.toolName === "ask_user_question" || event.toolName === "ask_for_approval") {
        return allow(ctx, "user", "Local operator questionnaire; no action is executed", event.toolName, summary, logCtx);
      }

      // Reusable scopes do not override explicit ask rules or protected writes.
      let canReuseApproval = !askRequiresClassifier;
      if (event.toolName === "write" || event.toolName === "edit") {
        const path = extractInputPath(event.toolName, input);
        const resolved = path === undefined ? undefined : resolveToolInputPath(event.toolName, ctx.cwd, path);
        if (resolved === undefined || isProtectedPath(resolved, ctx.cwd, cfg.protectedPaths)) canReuseApproval = false;
      }
      const scopedApproval = canReuseApproval && options.approvals?.has(event.toolName, input, ctx.cwd);

      if (event.toolCallId && userApproved.has(event.toolCallId)) {
        if (!ctx.signal?.aborted) options.approvals?.confirmed?.();
        return allow(ctx, "user", "Allowed by the user at the prompt", event.toolName, summary, logCtx);
      }

      const decision = await classify(
        ctx,
        cfg,
        serializeClassifierAction(event.toolName, input),
        loadedContext,
        canReuseApproval ? options.approvals?.context?.(event.toolName, ctx.cwd, input) ?? [] : [],
      );
      logClassifierIo(decision, logCtx);
      if (steering(ctx)) return interrupted(ctx, "classifier", event.toolName, summary, logCtx);
      if (decision.decision === "allow") {
        state.classifierAllowed += 1;
        return allow(
          ctx,
          "classifier",
          decision.reason,
          event.toolName,
          summary,
          logCtx,
        );
      }

      // Remembered scope resolves soft denials, not hard rules or classifier
      // failures. Recheck risk because file contents and environments can change.
      if (scopedApproval && decision.tier === "soft_deny" && !ctx.signal?.aborted) {
        return allow(ctx, "user", "Allowed by the operator's displayed session scope", event.toolName, summary, logCtx);
      }

      // An aborted classifier request fails closed as a block; when the abort
      // was an interruption to send queued messages, it is that instead.
      if (steering(ctx)) {
        return interrupted(ctx, "classifier", event.toolName, summary, logCtx);
      }
      const sessionAtAsk = ctx.sessionManager?.getSessionId?.();
      const prepared = canReuseApproval && decision.tier === "soft_deny" && cfg.askOnBlock?.enabled && ctx.hasUI && (ctx.mode === "tui" || (ctx.mode === "rpc" && options.remoteReview?.available(ctx)))
        ? await options.approvals?.prepare?.(ctx, cfg, event.toolName, input, loadedContext, decision.reason)
        : undefined;
      if (steering(ctx)) return interrupted(ctx, "classifier", event.toolName, summary, logCtx);
      if (sessionAtAsk !== ctx.sessionManager?.getSessionId?.() || (prepared && ctx.signal?.aborted)) {
        return block(ctx, { timestamp: Date.now(), toolName: event.toolName, reason: "The session changed or the approval proposal was cancelled. No approval question was opened.", action: summary, kind: "classifier" }, logCtx);
      }
      const scope = prepared?.scope ?? (canReuseApproval && decision.tier === "soft_deny"
        ? options.approvals?.scope(event.toolName, input, ctx.cwd)
        : undefined);
      const answer = decision.tier === "hard_deny" || (ctx.mode === "rpc" && decision.tier !== "soft_deny") ? undefined
        : await askBeforeBlock(ctx, cfg, event.toolName, input, decision.reason, logCtx, scope, prepared?.futureScope);
      if (steering(ctx)) {
        return interrupted(ctx, "classifier", event.toolName, summary, logCtx);
      }
      const currentSession = sessionAtAsk === ctx.sessionManager?.getSessionId?.() && !ctx.signal?.aborted;
      if (currentSession && (answer === "allow" || answer === "allow-session" || (answer === "allow-future" && prepared?.futureScope))) {
        if (answer !== "allow" && scope) {
          if (prepared) {
            if (!prepared.remember(answer === "allow-future")) return block(ctx, { timestamp: Date.now(), toolName: event.toolName, reason: "The displayed permission scope could not be saved. The action remains blocked; review /permissions.", action: summary, kind: "classifier" }, logCtx);
          } else options.approvals?.remember(event.toolName, input, ctx.cwd);
        }
        if (event.toolCallId) userApproved.add(event.toolCallId);
        options.approvals?.confirmed?.();
        return allow(ctx, "user", "Allowed by the user at the prompt", event.toolName, summary, logCtx);
      }
      state.classifierDenied += 1;
      return block(ctx, {
        timestamp: Date.now(),
        toolName: event.toolName,
        reason: answer === "deny"
          ? `${decision.reason} The user was asked and denied it.`
          : answer === "timeout"
            ? `${decision.reason} The approval prompt timed out after ${cfg.askOnBlock.timeoutSeconds}s. No approval was granted. If the user later authorizes this action in chat, retry it if still needed; permission checks still apply.${ctx.mode === "tui" ? " The user can also review the recorded action in /permissions → Denied." : ""}`
            : decision.reason,
        action: summary,
        kind: "classifier",
      }, logCtx, { eligible: !!scope, response: answer === "deny" ? "denied" : answer === "timeout" ? "timeout" : "unasked" });
    });

    pi.registerTool({
      name: INSPECT_TOOL,
      label: "Inspect Auto Mode",
      description:
        "Inspect the active pi-automode status, effective config, built-in defaults, or recent denial metadata. This tool is read-only and cannot enable, disable, reload, reset, or reconfigure auto mode. Its output is sent to the current model; denial reasons and action payloads are omitted.",
      promptSnippet:
        "Inspect active pi-automode state and diagnostic information without changing it",
      parameters: Type.Object({
        action: StringEnum(INSPECTION_ACTIONS, {
          description: "The read-only auto-mode view to return",
        }),
      }),
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
        if (signal?.aborted) throw new Error("Auto-mode inspection cancelled");
        // Pi 1.5's StringEnum schema does not narrow inside a typebox object.
        const action = params.action;
        if (!INSPECTION_ACTIONS.includes(action as InspectionAction)) throw new Error(`Unknown auto-mode inspection: ${String(action)}`);
        const result = inspectAutomode(action as InspectionAction, ctx);
        return {
          content: [{ type: "text", text: safeJson(result, 16000) }],
          details: result,
        };
      },
    });

    async function handleAutomodeCommand(
      args: string,
      ctx: ExtensionContext,
    ): Promise<void> {
      const [command = "status", ...rest] = args
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const remainder = rest.join(" ").trim();

      if (command === "status") {
        ctx.ui.notify(statusText(effectiveConfig(), state), "info");
        return;
      }
      if (command === "on") {
        state.enabledOverride = true;
        persist();
        updateUi(ctx);
        ctx.ui.notify("pi-automode enabled for this session", "info");
        return;
      }
      if (command === "off") {
        state.enabledOverride = false;
        persist();
        updateUi(ctx);
        ctx.ui.notify("pi-automode disabled for this session", "warning");
        return;
      }
      if (command === "reload") {
        loadResult = loadConfigWithDiagnostics(
          ctx.cwd,
          projectIsTrusted(ctx),
        );
        config = loadResult.config;
        configDiagnostics = loadResult.diagnostics;
        persist();
        updateUi(ctx);
        ctx.ui.notify(
          "pi-automode config reloaded",
          configDiagnostics.length > 0 ? "warning" : "info",
        );
        return;
      }
      if (command === "reset") {
        state = {
          checkedActions: 0,
          blockedActions: 0,
          classifierAllowed: 0,
          classifierDenied: 0,
          recentDenials: [],
          enabledOverride: state.enabledOverride,
        };
        persist();
        updateUi(ctx);
        ctx.ui.notify("pi-automode counters reset", "info");
        return;
      }
      if (command === "defaults") {
        ctx.ui.notify(
          safeJson(
            {
              environment: DEFAULT_ENVIRONMENT,
              allow: DEFAULT_ALLOW,
              protectedPaths: DEFAULT_PROTECTED_PATHS,
              soft_deny: DEFAULT_SOFT_DENY,
              hard_deny: DEFAULT_HARD_DENY,
            },
            12000,
          ),
          "info",
        );
        return;
      }
      if (command === "config") {
        const logFile = resolveLogPath(
          ctx.sessionManager.getSessionFile?.(),
          ctx.sessionManager.getSessionDir?.() ?? "",
          ctx.sessionManager.getSessionId?.() ?? "unknown",
          ctx.cwd,
          options.logRoot,
          now(),
        );
        ctx.ui.notify(
          safeJson(
            {
              config: effectiveConfig(),
              logFile,
              diagnostics: configDiagnostics,
            },
            16000,
          ),
          configDiagnostics.length > 0 ? "warning" : "info",
        );
        return;
      }
      if (command === "denials") {
        ctx.ui.notify(
          formatDenials(state),
          state.recentDenials.length > 0 ? "warning" : "info",
        );
        return;
      }
      if (command === "model") {
        const selected = remainder || await promptForClassifierModel(
          ctx,
          effectiveConfig().classifierModel,
        );
        if (!selected) {
          ctx.ui.notify("Classifier model unchanged", "info");
          return;
        }
        const parsed = parseModelSpec(selected);
        const model = parsed
          ? ctx.modelRegistry.find(parsed.provider, parsed.id)
          : undefined;
        if (!model) {
          ctx.ui.notify(`Model not found: ${selected}`, "error");
          return;
        }
        const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
        if (!auth.ok) {
          ctx.ui.notify(auth.error, "error");
          return;
        }
        const modelSpec = formatModelSpec(model);
        try {
          saveClassifierModel(modelSpec);
        } catch (error) {
          ctx.ui.notify(
            `Failed to save classifier model: ${
              error instanceof Error ? error.message : String(error)
            }`,
            "error",
          );
          return;
        }
        loadResult = loadConfigWithDiagnostics(
          ctx.cwd,
          projectIsTrusted(ctx),
        );
        config = loadResult.config;
        configDiagnostics = loadResult.diagnostics;
        persist();
        updateUi(ctx);
        const active = effectiveConfig().classifierModel ??
          "current session model";
        ctx.ui.notify(
          active === modelSpec
            ? `pi-automode classifier saved globally: ${modelSpec}`
            : `pi-automode classifier saved globally: ${modelSpec}; current config uses ${active}`,
          "info",
        );
        return;
      }

      ctx.ui.notify(
        "Usage: /permissions auto [status|on|off|reload|reset|defaults|config|denials|model [provider/id]]",
        "error",
      );
    }

    options.onControls?.({
      snapshot: (ctx) => {
        const cfg = effectiveConfig();
        return {
          enabled: cfg.enabled,
          enabledOverride: state.enabledOverride,
          classifierModel: cfg.classifierModel,
          askOnBlock: cfg.askOnBlock,
          checkedActions: state.checkedActions,
          blockedActions: state.blockedActions,
          classifierAllowed: state.classifierAllowed,
          classifierDenied: state.classifierDenied,
          logEnabled: cfg.log.enabled,
          logFile: resolveLogPath(
            ctx.sessionManager.getSessionFile?.(),
            ctx.sessionManager.getSessionDir?.() ?? "",
            ctx.sessionManager.getSessionId?.() ?? "unknown",
            ctx.cwd,
            options.logRoot,
            now(),
          ),
          diagnostics: configDiagnostics,
        };
      },
      run: handleAutomodeCommand,
    });

    pi.registerCommand("automode", {
      description:
        "Control pi-automode: status, on, off, reload, reset, defaults, config, denials, model",
      handler: handleAutomodeCommand,
    });

    pi.registerCommand("auto-mode", {
      description: "Alias for /permissions auto",
      handler: handleAutomodeCommand,
    });
  };
}
