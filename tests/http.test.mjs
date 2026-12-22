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
