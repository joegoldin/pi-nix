import type { Snapshot, Span } from "./snapshot";

interface Window {
  remaining: number;
  next: number;
  refill?: number;
}
interface Quota {
  weekly?: Window;
  short?: Window;
  metered: boolean;
  expires: number;
}
interface Bus {
  on(name: string, listener: (event: any) => void): () => void;
  emit(name: string, data: unknown): void;
}

const minute = 60_000;
const percent = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;

// Prefer the credit window: current accounts also send the legacy request counter.
export function parseQuota(raw: any, at: number): Quota | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Number.isFinite(at)) return;
  const plan = raw.planWeeklyLimit ?? raw.weeklyTokenLimit;
  const rolling = raw.rollingFiveHourLimit;
  const legacy = raw.subscription;
  let weekly: Window | undefined;
  let short: Window | undefined;
  if (plan) {
    if (!percent(plan.percentRemaining)) return;
    weekly = { remaining: plan.percentRemaining, next: Date.parse(plan.nextRegenAt),
      refill: percent(plan.nextRegenPercent) ? plan.nextRegenPercent : undefined };
  }
  if (rolling) {
    if (!Number.isFinite(rolling.max) || rolling.max <= 0 || !Number.isFinite(rolling.remaining)) return;
    short = { remaining: 100 * rolling.remaining / rolling.max, next: Date.parse(rolling.nextTickAt) };
  } else if (!weekly && legacy) {
    if (!Number.isFinite(legacy.limit) || legacy.limit <= 0 || !Number.isFinite(legacy.requests)) return;
    short = { remaining: 100 * (1 - legacy.requests / legacy.limit), next: Date.parse(legacy.renewsAt) };
  }
  // The provider returns {} or only tool quotas for API-only accounts.
  if (!weekly && !short && Object.keys(raw).some(key => !["search", "freeToolCalls"].includes(key))) return;
  const windows = [weekly, short].filter((w): w is Window => !!w);
  if (windows.some(w => !percent(w.remaining) || !Number.isFinite(w.next) || w.next <= at)) return;
  return { weekly, short, metered: !windows.length || windows.some(w => w.remaining === 0) || rolling?.limited === true,
    expires: Math.min(at + 2 * minute, ...windows.map(w => w.next)) };
}

export class SyntheticQuota {
  private current?: Quota;
  private requested = 0;
  private updated = 0;
  private pending?: Quota;
  private unsubscribe?: () => void;
  private configListener?: () => void;

  constructor(private bus: Bus | undefined, refresh: () => void) {
    // The provider can initialize after the footer. Its config event is emitted
    // once auth is ready, and when switching utility API endpoints.
    this.configListener = bus?.on("synthetic:config:updated", () => {
      this.reset();
      refresh();
    });
    this.unsubscribe = bus?.on("synthetic:quotas:updated", event => {
      if (!event || event.updatedAt < this.updated) return;
      const quota = parseQuota(event.quotas, event.updatedAt);
      if (!quota) return;
      // Some inference headers contain only tool limits. Only the authenticated
      // quotas endpoint can establish an API-only account.
      if (!quota.weekly && !quota.short && event.source !== "api") return;
      this.current = quota;
      this.updated = event.updatedAt;
      refresh();
    });
  }

  reset() {
    this.current = this.pending = undefined;
    this.requested = this.updated = 0;
  }

  dispose() { this.unsubscribe?.(); this.configListener?.(); }

  // Reuse the provider's authenticated /v2/quotas client and response-header store.
  // The footer already ticks every five seconds. Do not poll on other providers.
  read(now = Date.now()) {
    const fresh = this.current && now < this.current.expires ? this.current : undefined;
    if (now - this.requested >= 15_000 && (!fresh || now - this.updated >= minute)) {
      this.requested = now;
      this.bus?.emit("synthetic:quotas:request", {});
    }
    return fresh;
  }

  begin() { this.pending = this.read(); }

  finish(message: { stopReason?: string; model: string }, now = Date.now()) {
    const before = this.pending;
    this.pending = undefined;
    // The request that spends the last credits is not itself proof of overage.
    return !!before?.metered && before.expires > now && this.current?.metered === true &&
      this.current.expires > now &&
      !message.model.startsWith("infinite:") && message.stopReason !== "error" && message.stopReason !== "aborted";
  }
}

export function quotaFields(quota: Quota | undefined, cost: number) {
  const window = (w?: Window) => w && ({ used_percentage: 100 - w.remaining, resets_at: Math.floor(w.next / 1000) });
  const paid = quota?.metered && cost > 0;
  return {
    cost_usd: paid ? cost : undefined,
    subscription: quota && !paid && (quota.weekly || quota.short) ? true : undefined,
    rate_limits: quota && { seven_day: window(quota.weekly), five_hour: window(quota.short) },
  };
}

// A refill is not a full reset. Replace the fixed-window pace prediction in both layouts.
export function showRefills(snapshot: Snapshot, quota: Quota) {
  for (const [name, w] of [["usage7d", quota.weekly], ["usage5h", quota.short]] as const) {
    if (!w) continue;
    const minutes = Math.max(0, Math.ceil((w.next - snapshot.asOfMs) / minute));
    const time = minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60}m` : `${minutes}m`;
    const refill = w.refill ? `+${w.refill}% in ` : "↻ ";
    const label = name === "usage7d" ? "7d" : "5h";
    const text: Span = { kind: "text", intent: w.remaining < 10 ? "danger" : "text",
      text: `${w.remaining.toFixed(2)}% left` };
    const next: Span = { kind: "text", intent: "dim", text: ` (${refill}${time})` };
    const title: Span = { kind: "text", intent: "text", text: `${label} ` };
    const bar: Span = { kind: "bar", style: "line", cells: snapshot.config.barWidth, fill: w.remaining / 100 };
    snapshot.widgets[name] = { visible: true, spans: [title, bar, { kind: "text", text: " " }, text, next],
      compact: [title, text, next] };
  }
}
