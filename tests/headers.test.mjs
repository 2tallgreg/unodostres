import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
const shell = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("all routes receive a least-privilege PWA security policy", () => {
  const rule = config.headers.find((entry) => entry.source === "/(.*)");
  const headers = Object.fromEntries(rule.headers.map(({ key, value }) => [key, value]));
  const csp = Object.fromEntries(headers["Content-Security-Policy"].split(/;\s*/).map((segment) => {
    const [name, ...values] = segment.split(" ");
    return [name, values];
  }));
  assert.deepEqual(csp["script-src"], ["'self'"]);
  assert.deepEqual(csp["connect-src"], ["'self'"]);
  assert.deepEqual(csp["worker-src"], ["'self'"]);
  assert.deepEqual(csp["frame-ancestors"], ["'none'"]);
  assert.deepEqual(csp["object-src"], ["'none'"]);
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.match(shell, /<script\s+src="app\.js"><\/script>/);
  assert.doesNotMatch(shell, /<script\s*>|\son[a-z]+\s*=/i);
  assert.ok(csp["style-src"].includes("https://fonts.googleapis.com"));
  assert.ok(csp["font-src"].includes("https://fonts.gstatic.com"));
});

test("security policy preserves service worker update and manifest MIME behavior", () => {
  const sw = config.headers.find((entry) => entry.source === "/sw.js").headers;
  const manifest = config.headers.find((entry) => entry.source === "/manifest.webmanifest").headers;
  assert.ok(sw.some((header) => header.key === "Cache-Control" && /must-revalidate/.test(header.value)));
  assert.ok(sw.some((header) => header.key === "Service-Worker-Allowed" && header.value === "/"));
  assert.ok(manifest.some((header) => header.key === "Content-Type" && /^application\/manifest\+json/.test(header.value)));
});
