import { clearCookie, getUser } from "../_lib/auth.js";
import { send } from "../_lib/http.js";
import { accountMatches, ACCOUNT_CHANGED, ACCOUNT_HEADER } from "../_lib/account-scope.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
  if (req.headers[ACCOUNT_HEADER] !== undefined) {
    const user = await getUser(req);
    if (user && !accountMatches(req, user)) return send(res, 409, ACCOUNT_CHANGED);
  }
  res.setHeader("Set-Cookie", clearCookie());
  return send(res, 200, { ok: true });
}
