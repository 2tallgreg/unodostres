import { getUser } from "../_lib/auth.js";
import { send, errorMessage } from "../_lib/http.js";

export default async function handler(req, res) {
  try {
    const email = await getUser(req);
    if (!email) return send(res, 401, { error: "Not signed in" });
    return send(res, 200, { email });
  } catch (err) {
    return send(res, 500, { error: errorMessage(err) });
  }
}
