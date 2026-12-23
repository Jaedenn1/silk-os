import assert from "node:assert/strict";
import test from "node:test";
import { readBootstrapSections } from "../worker/silk-core.js";

test("bootstrap returns verified section data in the requested order", async () => {
  assert.deepEqual(await readBootstrapSections([
    ["history", async () => [{ id: 7 }]],
    ["projects", () => Promise.resolve([])],
  ]), [[{ id: 7 }], []]);
});

test("bootstrap fails with a named section and does not leak raw database details", async () => {
  const original = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      readBootstrapSections([
        ["history", async () => []],
        ["projects", async () => { throw new Error("internal database implementation detail"); }],
      ]),
      (error) => error.status === 503 &&
        error.message.includes("projects could not load") &&
        !error.message.includes("internal database implementation detail")
    );
  } finally {
    console.error = original;
  }
});
