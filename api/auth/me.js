import { getUser } from "../_lib/auth.js";
import { send, errorMessage } from "../_lib/http.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed" });
  try {
    const email = await getUser(req);
    if (!email) return send(res, 401, { error: "Not signed in" });
    return send(res, 200, { email });
  } catch (err) {
    return send(res, err.status || 500, { error: errorMessage(err) });
  }
}
