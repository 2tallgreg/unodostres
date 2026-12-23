import assert from "node:assert/strict";
import test from "node:test";

import { readJson } from "../api/_lib/http.js";

test("reads JSON bodies sent as JSON", async () => {
  const req = { headers: { "content-type": "application/json; charset=utf-8" }, body: { email: "a@b.co" } };
  assert.deepEqual(await readJson(req), { email: "a@b.co" });
});

test("refuses a cross-site form posting text/plain", async () => {
  const req = { headers: { "content-type": "text/plain" }, body: '{"email":"a@b.co","x":"="}' };
  await assert.rejects(readJson(req), (err) => err.status === 415);
});

test("refuses a JSON body that isn't an object with a 400, not a crash", async () => {
  for (const raw of ["null", "3", '"text"', "[]", "true"]) {
    const req = { headers: { "content-type": "application/json" }, body: raw };
    await assert.rejects(readJson(req), (err) => err.status === 400, raw);
  }
  // Streamed, as a function receives it when the body isn't pre-parsed.
  const listeners = {};
  const streamed = { headers: { "content-type": "application/json" }, on(type, f) { listeners[type] = f; } };
  const pending = readJson(streamed);
  listeners.data("null"); listeners.end();
  await assert.rejects(pending, (err) => err.status === 400);
  // An empty body still reads as {}, as before.
  assert.deepEqual(await readJson({ headers: { "content-type": "application/json" }, body: "" , on(t, f) { if (t === "end") f(); } }), {});
});
