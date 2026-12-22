// GET  /api/groups  -> { groups: [...] }   (everything this user can see)
// POST /api/groups  -> sync push: { groups: [...], deletedIds: [...] } -> { groups: [...] }
import { db, ensureSchema } from "./_lib/store.js";
import { getUser } from "./_lib/auth.js";
import { readJson, send, errorMessage } from "./_lib/http.js";
import { normDeletedIds, normGroups, normMembers } from "./_lib/validate.js";

const MAX_OWNED = 200;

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
      const body = await readJson(req, { maxBytes: 300000 });
      const groups = normGroups(body.groups);
      const deletedIds = normDeletedIds(body.deletedIds);

      // Only an owner may delete a group outright.
      if (deletedIds.length) {
        await sql`DELETE FROM groups WHERE id = ANY(${deletedIds}::text[]) AND owner_email = ${user}`;
      }

      // A ceiling on groups per owner, so repeated pushes with fresh ids can't grow an account forever.
      const [{ count: owned }] = await sql`SELECT count(*)::int AS count FROM groups WHERE owner_email = ${user}`;
      let room = Math.max(0, MAX_OWNED - owned);

      for (const g of groups) {
        const existing = await sql`SELECT owner_email, data FROM groups WHERE id = ${g.id}`;

        if (!existing.length) {
          // New group — the creator becomes the owner.
          if (room <= 0) continue;
          room -= 1;
          const data = { ...g, members: normMembers(g.members) };
          delete data.ownerEmail;
          delete data.isOwner;
          await sql`INSERT INTO groups (id, owner_email, data, updated_at)
                    VALUES (${g.id}, ${user}, ${JSON.stringify(data)}::jsonb, now())
                    ON CONFLICT (id) DO NOTHING`;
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
    return send(res, err.status || 500, { error: errorMessage(err) });
  }
}
