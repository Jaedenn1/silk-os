import assert from "node:assert/strict";
import test from "node:test";

import {
  llmDisabled,
  llmDisabledChatPayload,
  LLM_DISABLED_MESSAGE,
} from "../worker/silk-llm-gate.js";
import { callAI } from "../worker/silk-core.js";

// Milestone 1 (DR-003): the SILK_LLM_DISABLED kill switch. Server-side only;
// deterministic commands are unaffected (they never reach callAI).

test("kill switch reads only explicit truthy server values", () => {
  for (const value of ["true", "TRUE", "1", "yes", "on", " true "]) {
    assert.equal(llmDisabled({ SILK_LLM_DISABLED: value }), true, value);
  }
  for (const value of ["false", "0", "no", "off", "", undefined, null]) {
    assert.equal(llmDisabled({ SILK_LLM_DISABLED: value }), false, String(value));
  }
  assert.equal(llmDisabled({}), false);
  assert.equal(llmDisabled(undefined), false);
});

test("refusal payload is a plain-language chat reply naming the working commands", () => {
  const payload = llmDisabledChatPayload();
  assert.equal(payload.reply, LLM_DISABLED_MESSAGE);
  assert.match(payload.reply, /Intelligence is off/);
  assert.match(payload.reply, /good morning/);
  assert.equal(payload.provider, "silk");
  assert.equal(payload.action.type, "llm_disabled");
});

test("callAI refuses every provider while the kill switch is on", async () => {
  const env = { SILK_LLM_DISABLED: "true" };
  await assert.rejects(
    callAI(env, { model: { provider: "openai", id: "gpt-5-nano", tier: "micro" }, messages: [] }),
    /Intelligence is off/,
  );
  await assert.rejects(
    callAI(env, { model: { provider: "cloudflare", id: "@cf/qwen", tier: "routine" }, messages: [] }),
    /Intelligence is off/,
  );
});

test("callAI is not blocked by the kill switch when it is off", async () => {
  // With the flag off and no Workers AI binding, callAI fails for an
  // unrelated configuration reason — proving the guard is inert.
  await assert.rejects(
    callAI({}, { model: { provider: "cloudflare", id: "@cf/qwen", tier: "routine" }, messages: [] }),
    (error) => !/Intelligence is off/.test(error.message),
  );
});
