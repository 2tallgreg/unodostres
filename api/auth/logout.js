import { clearCookie } from "../_lib/auth.js";
import { send } from "../_lib/http.js";

export default async function handler(req, res) {
  res.setHeader("Set-Cookie", clearCookie());
  return send(res, 200, { ok: true });
}
