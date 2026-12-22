import bcrypt from "bcryptjs";
import { db, ensureSchema } from "../_lib/store.js";
import { makeToken, sessionCookie } from "../_lib/auth.js";
import { readJson, send, errorMessage } from "../_lib/http.js";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
  try {
    await ensureSchema();
    const { email, password } = await readJson(req, { maxBytes: 10000 });
    const e = String(email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(e)) return send(res, 400, { error: "Enter a valid email address." });
    if (!password || String(password).length < 8)
      return send(res, 400, { error: "Password must be at least 8 characters." });

    const sql = db();
    const hash = await bcrypt.hash(String(password), 10);
    // One statement, so two signups for the same email at once get a clear 409, not a 500.
    const created = await sql`INSERT INTO users (email, password_hash) VALUES (${e}, ${hash})
                              ON CONFLICT (email) DO NOTHING RETURNING email`;
    if (!created.length)
      return send(res, 409, { error: "An account with that email already exists — try logging in." });

    res.setHeader("Set-Cookie", sessionCookie(await makeToken(e)));
    return send(res, 200, { email: e });
  } catch (err) {
    return send(res, err.status || 500, { error: errorMessage(err) });
  }
}
