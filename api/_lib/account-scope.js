// Optional precondition for current clients. The signed-cookie identity remains
// authoritative; older clients that omit the header keep their existing behavior.
export const ACCOUNT_HEADER = "x-uno-account";

export function accountMatches(req, user) {
  const value = req.headers[ACCOUNT_HEADER];
  if (value === undefined) return true;
  if (typeof value !== "string") return false;
  try {
    return decodeURIComponent(value) === user;
  } catch {
    return false;
  }
}

export const ACCOUNT_CHANGED = {
  code: "account_changed",
  error: "The account changed. Reopen this tab before continuing.",
};
