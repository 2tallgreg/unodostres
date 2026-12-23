// GET  /api/groups  -> { groups: [...] }   (everything this user can see)
// POST /api/groups  -> sync push: { groups: [...], deletedIds: [...] } -> { groups: [...], conflicts: [...] }
//
// Each group carries `version`, the server copy it was edited from. An update applies only if the
// stored group is still at that version; otherwise its id comes back in `conflicts` and the client
// merges its edits into the newer copy and pushes again, so two people editing one group at once
// never overwrite each other. A push without `merge: true` (an older cached app) updates as before.
import { db, ensureSchema } from "./_lib/store.js";
import { getUser } from "./_lib/auth.js";
import { accountMatches, ACCOUNT_CHANGED } from "./_lib/account-scope.js";
import { readJson, send, errorMessage } from "./_lib/http.js";
import { keepSitOuts, normDeletedIds, normGroups, normMembers, normVersions } from "./_lib/validate.js";

const MAX_OWNED = 200;

// Groups owned by the user OR shared with their email (members is a JSON array).
async function listFor(sql, user) {
  const rows = await sql`
    SELECT data, owner_email, updated_at::text AS version FROM groups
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
    version: r.version,
  }));
}

export default async function handler(req, res) {
  try {
    const user = await getUser(req);
    if (!user) return send(res, 401, { error: "Not signed in" });
    if (!accountMatches(req, user)) return send(res, 409, ACCOUNT_CHANGED);
    await ensureSchema();
    const sql = db();

    if (req.method === "GET") {
      return send(res, 200, { groups: await listFor(sql, user) });
    }

    if (req.method === "POST") {
      const body = await readJson(req, { maxBytes: 1000000 });
      const groups = normGroups(body.groups);
      const deletedIds = normDeletedIds(body.deletedIds);
      // Only an app that knows how to merge asks for version checks; a tab still running the older
      // app would otherwise have its conflicting saves skipped without noticing.
      const versions = body.merge === true ? normVersions(body.groups) : new Map();
      // Only an app that knows about sitting out sends null scores on purpose; see keepSitOuts.
      const knowsSitOut = body.sitOut === true;
      const conflicts = [];

      // Only an owner may delete a group outright. A member "deleting" a shared group is leaving it:
      // they come off its member list, so it stops coming back to their devices.
      if (deletedIds.length) {
        await sql`DELETE FROM groups WHERE id = ANY(${deletedIds}::text[]) AND owner_email = ${user}`;
        await sql`UPDATE groups
                  SET data = jsonb_set(data, '{members}', (
                        SELECT coalesce(jsonb_agg(m), '[]'::jsonb)
                        FROM jsonb_array_elements(coalesce(data->'members', '[]'::jsonb)) AS m
                        WHERE m <> to_jsonb(${user}::text))),
                      updated_at = now()
                  WHERE id = ANY(${deletedIds}::text[]) AND owner_email <> ${user}
                    AND coalesce(data->'members', '[]'::jsonb) @> jsonb_build_array(${user}::text)`;
      }

      // A ceiling on groups per owner, so repeated pushes with fresh ids can't grow an account forever.
      const [{ count: owned }] = await sql`SELECT count(*)::int AS count FROM groups WHERE owner_email = ${user}`;
      let room = Math.max(0, MAX_OWNED - owned);

      // One read for every pushed group, rather than one per group.
      const ids = groups.map((g) => g.id);
      const current = new Map(
        (ids.length
          ? await sql`SELECT id, owner_email, data, updated_at::text AS version FROM groups WHERE id = ANY(${ids}::text[])`
          : []
        ).map((row) => [row.id, row])
      );

      for (const g of groups) {
        const row = current.get(g.id);
        const existing = row ? [row] : [];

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
        const data = { ...(knowsSitOut ? g : keepSitOuts(g, stored)) };
        delete data.ownerEmail;
        delete data.isOwner;
        data.members = isOwner ? normMembers(g.members) : normMembers(stored.members);
        const json = JSON.stringify(data);
        const base = versions.get(g.id);
        if (base && base !== existing[0].version) {
          conflicts.push(g.id); // someone saved this group since this device last saw it
          continue;
        }
        // Unchanged groups are left alone, so their version only moves when their content does.
        const updated = base
          ? await sql`UPDATE groups SET data = ${json}::jsonb, updated_at = now()
                      WHERE id = ${g.id} AND updated_at = ${base}::timestamptz
                        AND data IS DISTINCT FROM ${json}::jsonb
                      RETURNING id`
          : await sql`UPDATE groups SET data = ${json}::jsonb, updated_at = now()
                      WHERE id = ${g.id} AND data IS DISTINCT FROM ${json}::jsonb
                      RETURNING id`;
        if (base && !updated.length) {
          // Nothing written: either the content was already the same, or another save landed
          // between the read above and this write.
          const [now] = await sql`SELECT updated_at::text AS version FROM groups WHERE id = ${g.id}`;
          if (now && now.version !== base) conflicts.push(g.id);
        }
      }

      return send(res, 200, { groups: await listFor(sql, user), conflicts });
    }

    return send(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return send(res, err.status || 500, { error: errorMessage(err) });
  }
}
