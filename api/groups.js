// GET  /api/groups  -> { groups: [...] }   (everything this user can see)
// POST /api/groups  -> sync push: { groups: [...], deletedIds: [...] } -> { groups: [...] }
import { db, ensureSchema } from "./_lib/store.js";
import { getUser } from "./_lib/auth.js";
import { readJson, send, errorMessage } from "./_lib/http.js";

// Groups owned by the user OR shared with their email (members is a JSON array).
async function listFor(sql, user) {
  const rows = await sql`
    SELECT data, owner_email FROM groups
    WHERE owner_email = ${user}
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements_text(coalesce(data->'members', '[]'::jsonb)) AS m
         WHERE m = ${user}
       )`;
  return rows.map((r) => ({
    ...r.data,
    members: Array.isArray(r.data.members) ? r.data.members : [],
    ownerEmail: r.owner_email,
    isOwner: r.owner_email === user,
  }));
}

function normMembers(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((s) => String(s).trim().toLowerCase()).filter(Boolean))];
}

export default async function handler(req, res) {
  try {
    const user = await getUser(req);
    if (!user) return send(res, 401, { error: "Not signed in" });
    await ensureSchema();
    const sql = db();

    if (req.method === "GET") {
      return send(res, 200, { groups: await listFor(sql, user) });
    }

    if (req.method === "POST") {
      const { groups = [], deletedIds = [] } = await readJson(req);

      // Only an owner may delete a group outright.
      if (Array.isArray(deletedIds) && deletedIds.length) {
        await sql`DELETE FROM groups WHERE id = ANY(${deletedIds}::text[]) AND owner_email = ${user}`;
      }

      for (const g of Array.isArray(groups) ? groups : []) {
        if (!g || !g.id) continue;
        const existing = await sql`SELECT owner_email, data FROM groups WHERE id = ${g.id}`;

        if (!existing.length) {
          // New group — the creator becomes the owner.
          const data = { ...g, members: normMembers(g.members) };
          delete data.ownerEmail;
          delete data.isOwner;
          await sql`INSERT INTO groups (id, owner_email, data, updated_at)
                    VALUES (${g.id}, ${user}, ${JSON.stringify(data)}::jsonb, now())`;
          continue;
        }

        const owner = existing[0].owner_email;
        const stored = existing[0].data || {};
        const isOwner = owner === user;
        const isMember = normMembers(stored.members).includes(user);
        if (!isOwner && !isMember) continue; // no access — never hijack an id

        // Owners control sharing/roster; members may edit games but not the member list.
        const data = { ...g };
        delete data.ownerEmail;
        delete data.isOwner;
        data.members = isOwner ? normMembers(g.members) : normMembers(stored.members);
        await sql`UPDATE groups SET data = ${JSON.stringify(data)}::jsonb, updated_at = now()
                  WHERE id = ${g.id}`;
      }

      return send(res, 200, { groups: await listFor(sql, user) });
    }

    return send(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return send(res, 500, { error: errorMessage(err) });
  }
}
