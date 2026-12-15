import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { stripVTControlCharacters } from "node:util";
const root = process.argv[2];
const { default: install, sessionTotalsFromEntries } = await import(`${root}/statusline.ts`);
const { SyntheticQuota, parseQuota, quotaFields } = await import(`${root}/src/synthetic-quota.ts`);
const now = Date.now();
const next = new Date(now + 143 * 60000).toISOString();
const plan = percentRemaining => ({ planWeeklyLimit: { percentRemaining, nextRegenAt: next, nextRegenPercent: 2 },
  subscription: { limit: 135, requests: 135, renewsAt: next } });
assert.equal(parseQuota(plan(95.37), now).metered, false);
assert.equal(parseQuota({ subscription: { limit: 135, requests: 135, renewsAt: next } }, now).metered, true);
assert.equal(parseQuota({ weeklyTokenLimit: { percentRemaining: 50, nextRegenAt: next },
  rollingFiveHourLimit: { max: 10, remaining: 0, limited: true, nextTickAt: next } }, now).metered, true);
assert.equal(parseQuota({}, now).metered, true);
for (const raw of [null, [], { error: true }, plan(101), plan(NaN), { planWeeklyLimit: {} }]) assert.equal(parseQuota(raw, now), undefined);
assert.equal(quotaFields(undefined, 19.97).cost_usd, undefined);

const emitter = new EventEmitter();
const events = { on(name, fn) { emitter.on(name, fn); return () => emitter.off(name, fn); },
  emit(name, value) { emitter.emit(name, value); } };
let requests = 0;
emitter.on("synthetic:quotas:request", () => requests++);
const update = quotas => events.emit("synthetic:quotas:updated", { quotas, updatedAt: Date.now(), source: "api" });
const cache = new SyntheticQuota(events, () => {});
cache.read(now); cache.read(now + 5000);
assert.equal(requests, 1);
update({ planWeeklyLimit: { percentRemaining: 0, nextRegenAt: new Date(now + 30000).toISOString() } });
cache.begin();
assert.equal(cache.finish({ model: "test", stopReason: "stop" }, now + 31000), false);
assert.equal(cache.read(now + 31000), undefined);
assert.equal(requests, 2);
cache.dispose();

// Exercise the real extension, Go binary, and native footer renderer together.
const handlers = new EventEmitter();
handlers.events = events;
install(handlers);
let footer;
const theme = { fg: (_, text) => text, bold: text => text, getColorMode: () => "256color", getFgAnsi: () => "" };
const model = { provider: "synthetic", id: "hf:Amazon-FMR/Ergo" };
const ctx = { model, mode: "tui", hasUI: true, cwd: process.cwd(), sessionManager: { getBranch: () => [] },
  modelRegistry: { isUsingOAuth: () => false }, ui: { setWidget() {}, setStatus() {}, setFooter(factory) {
    if (!factory) { footer?.dispose(); return; }
    footer = factory({ requestRender() {} }, theme, { getExtensionStatuses: () => new Map([["synthetic-usage", "duplicate"]]), onBranchChange: () => () => {} });
  } } };
const render = () => stripVTControlCharacters(footer.render(220).join("\n"));
async function waitFor(pattern) {
  for (let i = 0; i < 300 && !pattern.test(render()); i++) await Bun.sleep(10);
  assert.match(render(), pattern);
  assert.doesNotMatch(render(), /duplicate|⇣|⇡/);
}
const emit = (name, data = {}) => handlers.listeners(name).map(fn => fn(data, ctx)).find(result => result?.message);
const receipt = (total, stopReason = "stop") => emit("message_end", { message: {
  role: "assistant", provider: model.provider, model: model.id, stopReason, usage: { cost: { total } },
} });
emit("session_start");
assert.equal(requests, 3);
events.emit("synthetic:config:updated", {});
for (let i = 0; i < 300 && requests < 4; i++) await Bun.sleep(10);
assert.equal(requests, 4);
update(plan(95.37));
await waitFor(/95\.37% left \(\+2% in 2h23m\)/);
assert.doesNotMatch(render(), /\$/);
events.emit("synthetic:quotas:updated", { quotas: {}, source: "header", updatedAt: Date.now() });
emit("before_provider_request");
update(plan(0));
assert.equal(receipt(19.97), undefined);
await waitFor(/0\.00% left/);
assert.doesNotMatch(render(), /\$/);
emit("before_provider_request");
assert.equal(receipt(1, "error"), undefined);
emit("before_provider_request");
const paid = receipt(0.04);
assert.equal(paid.message.syntheticMetered, true);
await waitFor(/\$0\.04/);
const history = [ { type: "message", message: { ...paid.message, syntheticMetered: undefined } }, { type: "message", ...paid } ];
assert.equal(sessionTotalsFromEntries(history, model).costUsd, 0.04);
update(plan(2));
await waitFor(/2\.00% left/);
assert.doesNotMatch(render(), /\$/);
ctx.model = { provider: "openai", id: "native" };
emit("model_select", { previousModel: model, model: ctx.model });
for (let i = 0; i < 300 && render().includes("% left"); i++) await Bun.sleep(10);
assert.doesNotMatch(render(), /% left/);
emit("session_shutdown");
assert.equal(emitter.listenerCount("synthetic:quotas:updated"), 0);
assert.equal(emitter.listenerCount("synthetic:config:updated"), 0);
