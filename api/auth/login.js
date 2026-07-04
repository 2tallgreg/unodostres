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
    if (!EMAIL_RE.test(e) || !password) return send(res, 401, { error: "Wrong email or password." });

    const sql = db();
    const rows = await sql`SELECT email, password_hash FROM users WHERE email = ${e}`;
    const ok = rows.length && (await bcrypt.compare(String(password || ""), rows[0].password_hash));
    if (!ok) return send(res, 401, { error: "Wrong email or password." });

    res.setHeader("Set-Cookie", sessionCookie(await makeToken(e)));
    return send(res, 200, { email: e });
  } catch (err) {
    return send(res, err.status || 500, { error: errorMessage(err) });
  }
}
