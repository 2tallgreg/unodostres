// Tiny request/response helpers shared by the API handlers.

export async function readJson(req) {
  if (req.body !== undefined && req.body !== null && req.body !== "") {
    return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  }
  const raw = await new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
  return raw ? JSON.parse(raw) : {};
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

// Turn an internal error into a safe, user-facing message.
export function errorMessage(err) {
  if (err && err.code === "NO_DB") return err.message;
  if (err && /AUTH_SECRET/.test(String(err.message))) {
    return "Server auth secret is not configured. Add an AUTH_SECRET environment variable in Vercel.";
  }
  return "Something went wrong on the server.";
}
