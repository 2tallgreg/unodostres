// Tiny request/response helpers shared by the API handlers.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Reads the body as JSON. A body that parses to something other than an object (null, a number,
// a string, an array) is refused with a 400, so a handler can read fields off it without crashing.
export async function readJson(req, opts) {
  const body = await parseJson(req, opts);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Send a JSON object.");
  return body;
}

async function parseJson(req, { maxBytes = 250000 } = {}) {
  // Only the app's own JSON requests are read. A cross-site form can't send this content type,
  // so it can't log a browser in to someone else's account or push data on a user's behalf.
  const type = String((req.headers && req.headers["content-type"]) || "").toLowerCase();
  if (!type.startsWith("application/json")) throw new HttpError(415, "Send JSON.");
  if (req.body !== undefined && req.body !== null && req.body !== "") {
    const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    if (raw.length > maxBytes) throw new HttpError(413, "Request is too large.");
    try {
      return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    } catch {
      throw new HttpError(400, "Invalid JSON.");
    }
  }
  const raw = await new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > maxBytes) {
        reject(new HttpError(413, "Request is too large."));
        req.destroy();
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

// Turn an internal error into a safe, user-facing message.
export function errorMessage(err) {
  if (err && err.status) return err.message || "Request failed.";
  if (err && err.code === "NO_DB") return err.message;
  if (err && /AUTH_SECRET/.test(String(err.message))) {
    return "Server auth secret is not configured. Add an AUTH_SECRET environment variable in Vercel.";
  }
  return "Something went wrong on the server.";
}
