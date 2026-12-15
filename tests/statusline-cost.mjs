import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, unlinkSync } from "node:fs";

const { default: install, sessionTotalsFromEntries: totals } = await import(process.argv[2]);
const plan = { provider: "openai", id: "one" };
const api = { provider: "synthetic", id: "one" };
const other = { ...api, id: "two" };
const change = model => ({ type: "model_change", provider: model.provider, modelId: model.id });
const receipt = (model, total) => ({ type: "message", message: {
  role: "assistant", provider: model.provider, model: model.id, usage: { cost: { total } },
} });
const history = [receipt(plan, 19.97), change(api), receipt(api, 0.04)];
assert.equal(totals(history, api).costUsd, 0.04);
assert.equal(totals([...history, change(api), receipt(api, 0.01)]).costUsd, 0.05);
assert.equal(totals([...history, change(other), change(api)]).costUsd, 0);
assert.equal(totals([...history, receipt(other, 0.02)]).costUsd, 0.02);
assert.equal(totals(history, other).costUsd, 0);

const handlers = new EventEmitter();
install(handlers);
const ctx = { model: plan, sessionManager: { getBranch: () => history.slice(0, 1) } };
async function emit(name, event, expected) {
  const path = "statusline-payload.json";
  handlers.emit(name, event, ctx);
  for (let i = 0; i < 200 && !existsSync(path); i++) await Bun.sleep(10);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).cost_usd, expected);
  unlinkSync(path);
}
await emit("session_start", {}, 19.97);
ctx.model = api;
await emit("model_select", { previousModel: plan, model: api }, undefined);
await emit("message_end", receipt(api, 0.04), 0.04);
await emit("message_end", receipt(api, 0.01), 0.05);
ctx.model = other;
await emit("model_select", { previousModel: api, model: other }, undefined);
handlers.emit("session_shutdown");
