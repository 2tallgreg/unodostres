/* Uno Tracker — perpetual score keeping for people & groups.
   Pure vanilla JS, no dependencies. Data lives in localStorage. */

(function () {
  "use strict";

  const STORE_KEY = "unotracker.v1";
  const UNO_COLORS = ["#e1543f", "#e8b13a", "#6aa55a", "#3f93a6"];

  /* ---------------- State ---------------- */

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function defaultState() {
    // Seed with the carry-over from the Notes app: Jill & Greg.
    const jill = { id: uid(), name: "Jill" };
    const greg = { id: uid(), name: "Greg" };
    return {
      version: 1,
      groups: [
        {
          id: uid(),
          name: "Greg & Jill",
          target: 500,
          players: [jill, greg],
          games: [
            {
              id: uid(),
              date: todayISO(),
              note: "Carried over from Notes",
              scores: { [jill.id]: 1519, [greg.id]: 1305 },
            },
          ],
        },
      ],
    };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) {
        const seeded = defaultState();
        save(seeded);
        return seeded;
      }
      const parsed = JSON.parse(raw);
      // light migration / safety
      if (!parsed.groups) parsed.groups = [];
      return parsed;
    } catch (e) {
      console.error("Failed to load state", e);
      return { version: 1, groups: [] };
    }
  }

  function save(s) {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  }

  let state = load();

  /* ---------------- Helpers ---------------- */

  function todayISO() {
    const d = new Date();
    const off = d.getTimezoneOffset();
    return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
  }

  function fmtDate(iso) {
    const d = new Date(iso + "T00:00:00");
    if (isNaN(d)) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function fmtNum(n) {
    return (n || 0).toLocaleString();
  }

  function getGroup(id) {
    return state.groups.find((g) => g.id === id) || null;
  }

  function colorFor(id) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return UNO_COLORS[h % UNO_COLORS.length];
  }

  function initials(name) {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  // Cumulative totals + win counts for a group.
  function standings(group) {
    const rows = group.players.map((p) => ({
      id: p.id,
      name: p.name,
      total: 0,
      wins: 0,
    }));
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

    for (const game of group.games) {
      let min = Infinity;
      for (const p of group.players) {
        const v = Number(game.scores[p.id] || 0);
        if (byId[p.id]) byId[p.id].total += v;
        if (v < min) min = v;
      }
      // Uno scoring: the round winner goes out with 0 — the LOWEST score wins.
      if (min < Infinity) {
        for (const p of group.players) {
          if (Number(game.scores[p.id] || 0) === min && byId[p.id]) {
            byId[p.id].wins += 1;
          }
        }
      }
    }
    // Lowest cumulative total is in the lead.
    rows.sort((a, b) => a.total - b.total);
    return rows;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  /* ---------------- Router ---------------- */

  function route() {
    const hash = location.hash || "#/";
    const m = hash.match(/^#\/g\/(.+)$/);
    if (m) return { view: "group", id: decodeURIComponent(m[1]) };
    return { view: "home" };
  }

  function go(hash) {
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  window.addEventListener("hashchange", render);

  /* ---------------- Rendering ---------------- */

  const app = document.getElementById("app");

  function render() {
    const r = route();
    if (r.view === "group") {
      const g = getGroup(r.id);
      if (!g) {
        go("#/");
        return;
      }
      renderGroup(g);
    } else {
      renderHome();
    }
    window.scrollTo(0, 0);
  }

  function renderHome() {
    const groups = state.groups;
    let body = "";

    if (groups.length === 0) {
      body = `
        <div class="empty">
          <div class="big">🃏</div>
          <div>No groups yet.</div>
          <div class="hint">Create a group of players to start tracking.</div>
        </div>`;
    } else {
      body =
        `<div class="section-label">Your groups</div>` +
        groups
          .map((g) => {
            const st = standings(g);
            const leader = st[0];
            const games = g.games.length;
            const sub =
              g.players.map((p) => escapeHtml(p.name)).join(", ");
            const leadTxt = g.games.length
              ? `${escapeHtml(leader.name)} leads · ${fmtNum(leader.total)}`
              : "No games yet";
            return `
              <div class="group-row" data-go="#/g/${encodeURIComponent(g.id)}">
                <div class="group-badge" style="background:${colorFor(g.id)}">${escapeHtml(
              initials(g.name)
            )}</div>
                <div class="meta">
                  <div class="name">${escapeHtml(g.name)}</div>
                  <div class="sub">${games} game${games === 1 ? "" : "s"} · ${leadTxt}</div>
                </div>
                <div class="chev">›</div>
              </div>`;
          })
          .join("");
    }

    app.innerHTML = `
      <div class="brand-header">
        <div>
          <h1 class="brand"><span class="uno">Uno</span> <span class="dos">Dos</span> <span class="tres">Tres</span></h1>
          <div class="tagline">Perpetual game-night glory</div>
        </div>
        <button class="icon-btn" data-action="menu-home" aria-label="Menu">⋯</button>
      </div>
      ${body}
      <button class="fab" data-action="new-group">＋ New group</button>
    `;
  }

  function renderGroup(g) {
    const st = standings(g);
    const totalGames = g.games.length;

    const lb = st
      .map((row, i) => {
        const leader = i === 0 && totalGames > 0;
        return `
          <div class="lb-row ${leader ? "leader" : ""}">
            <div class="lb-rank">${i + 1}</div>
            <div class="lb-name">${escapeHtml(row.name)} ${
          leader ? '<span class="crown">👑</span>' : ""
        }<div class="lb-wins">${row.wins} game${row.wins === 1 ? "" : "s"} won</div></div>
            <div class="lb-score">${fmtNum(row.total)}</div>
          </div>`;
      })
      .join("");

    // Target progress
    let targetBlock = "";
    if (g.target && g.target > 0 && st.length && totalGames > 0) {
      const winner = st[0]; // lowest total = currently winning
      const closest = st[st.length - 1]; // highest total = closest to ending the game
      const pct = Math.min(100, Math.round((closest.total / g.target) * 100));
      const reached = closest.total >= g.target;
      targetBlock = `
        <div class="target-bar"><div class="target-fill" style="width:${pct}%"></div></div>
        <div class="target-note ${reached ? "win" : ""}">${
        reached
          ? `🏁 ${escapeHtml(closest.name)} hit ${fmtNum(g.target)} — ${escapeHtml(
              winner.name
            )} wins with the lowest score!`
          : `Game ends at ${fmtNum(g.target)} · ${escapeHtml(closest.name)} is ${fmtNum(
              g.target - closest.total
            )} away`
      }</div>`;
    }

    // History (newest first)
    const games = [...g.games].reverse();
    let history;
    if (games.length === 0) {
      history = `<div class="empty"><div class="big">🎲</div><div>No games recorded.</div><div class="hint">Tap “Add game” to log a round.</div></div>`;
    } else {
      history = games
        .map((game) => {
          let min = Infinity;
          for (const p of g.players)
            min = Math.min(min, Number(game.scores[p.id] || 0));
          const parts = g.players
            .map((p) => {
              const v = Number(game.scores[p.id] || 0);
              const win = v === min;
              return `<span class="${win ? "winner" : ""}">${escapeHtml(
                p.name
              )} <span class="pts">${fmtNum(v)}</span></span>`;
            })
            .join('<span class="sep">·</span>');
          return `
            <div class="game-row" data-edit-game="${game.id}">
              <div class="game-date">${fmtDate(game.date)}</div>
              <div class="game-scores">${parts}</div>
              <div class="game-chev">›</div>
            </div>`;
        })
        .join("");
    }

    app.innerHTML = `
      <div class="topbar">
        <button class="icon-btn" data-go="#/" aria-label="Back">‹</button>
        <h1 class="title">${escapeHtml(g.name)}</h1>
        <button class="icon-btn" data-action="menu-group" data-id="${g.id}" aria-label="Group menu">⋯</button>
      </div>

      <div class="card pad-0">
        ${lb}
        ${targetBlock}
      </div>

      <div class="row-between">
        <div class="section-label" style="margin-top:22px">History · ${totalGames} game${
      totalGames === 1 ? "" : "s"
    }</div>
      </div>
      <div class="card pad-0">${history}</div>

      <button class="fab" data-action="add-game" data-id="${g.id}">＋ Add game</button>
    `;
  }

  /* ---------------- Modal / sheet ---------------- */

  const modalRoot = document.getElementById("modal-root");

  function openSheet(innerHTML, onMount) {
    modalRoot.innerHTML = `
      <div class="sheet-backdrop" data-close-sheet>
        <div class="sheet" role="dialog" aria-modal="true">
          <div class="grab"></div>
          ${innerHTML}
        </div>
      </div>`;
    if (onMount) onMount(modalRoot.querySelector(".sheet"));
  }

  function closeSheet() {
    modalRoot.innerHTML = "";
  }

  function toast(msg) {
    const t = document.createElement("div");
    t.className = "toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 1900);
  }

  /* ---------------- Sheets: New / Edit group ---------------- */

  function newGroupSheet() {
    let players = [];
    const render = (sheet) => {
      const chips = players
        .map(
          (p, i) =>
            `<span class="player-chip">${escapeHtml(
              p
            )}<span class="x" data-rm="${i}">✕</span></span>`
        )
        .join("");
      sheet.querySelector("[data-players]").innerHTML =
        chips || `<span class="hint">Add at least 2 players.</span>`;
      sheet.querySelector("[data-create]").disabled = players.length < 2;
    };

    openSheet(
      `
      <h2>New group</h2>
      <div class="field">
        <label>Group name</label>
        <input type="text" data-name placeholder="e.g. Greg & Jill" />
      </div>
      <div class="field">
        <label>Players</label>
        <div data-players style="margin-bottom:8px"></div>
        <div class="add-player-inline">
          <input type="text" data-player placeholder="Player name" />
          <button class="btn" data-add-player>Add</button>
        </div>
      </div>
      <div class="field">
        <label>Game-over score (optional)</label>
        <input type="number" data-target placeholder="e.g. 500 — leave blank for endless" inputmode="numeric" />
        <div class="hint">When anyone reaches this, the game ends and the lowest total wins. Leave blank to keep a perpetual tally.</div>
      </div>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-create disabled>Create</button>
      </div>
    `,
      (sheet) => {
        const playerInput = sheet.querySelector("[data-player]");
        const addPlayer = () => {
          const v = playerInput.value.trim();
          if (!v) return;
          players.push(v);
          playerInput.value = "";
          playerInput.focus();
          render(sheet);
        };
        sheet.querySelector("[data-add-player]").addEventListener("click", addPlayer);
        playerInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); addPlayer(); }
        });
        sheet.querySelector("[data-players]").addEventListener("click", (e) => {
          const rm = e.target.closest("[data-rm]");
          if (rm) { players.splice(Number(rm.dataset.rm), 1); render(sheet); }
        });
        sheet.querySelector("[data-create]").addEventListener("click", () => {
          const name = sheet.querySelector("[data-name]").value.trim() || players.join(" & ");
          const targetRaw = sheet.querySelector("[data-target]").value.trim();
          const target = targetRaw ? Math.max(0, parseInt(targetRaw, 10)) : null;
          const group = {
            id: uid(),
            name,
            target: target || null,
            players: players.map((n) => ({ id: uid(), name: n })),
            games: [],
          };
          state.groups.push(group);
          save(state);
          closeSheet();
          go("#/g/" + encodeURIComponent(group.id));
        });
        render(sheet);
        sheet.querySelector("[data-name]").focus();
      }
    );
  }

  /* ---------------- Sheets: Add / Edit game ---------------- */

  function gameSheet(group, existing) {
    const isEdit = !!existing;
    const scores = {};
    group.players.forEach((p) => {
      scores[p.id] = existing ? existing.scores[p.id] ?? "" : "";
    });
    const date = existing ? existing.date : todayISO();

    const rows = group.players
      .map(
        (p) => `
        <div class="score-input-row">
          <div class="pname">${escapeHtml(p.name)}</div>
          <input type="number" inputmode="numeric" data-score="${p.id}"
                 value="${existing && existing.scores[p.id] != null ? existing.scores[p.id] : ""}"
                 placeholder="0" />
        </div>`
      )
      .join("");

    openSheet(
      `
      <h2>${isEdit ? "Edit game" : "Add game"}</h2>
      <div class="field">
        <label>Date</label>
        <input type="date" data-date value="${date}" />
      </div>
      <div class="field">
        <label>Points this game</label>
        <div class="card pad-0" style="margin:0">${rows}</div>
        <div class="hint">The round winner goes out with <strong>0</strong>; everyone else adds up the cards left in their hand. Lowest total wins.</div>
      </div>
      <div class="actions">
        ${
          isEdit
            ? `<button class="btn danger" data-delete-game>Delete</button>`
            : `<button class="btn ghost" data-close-sheet>Cancel</button>`
        }
        <button class="btn primary" data-save-game>${isEdit ? "Save" : "Add game"}</button>
      </div>
    `,
      (sheet) => {
        sheet.querySelector("[data-save-game]").addEventListener("click", () => {
          const newScores = {};
          sheet.querySelectorAll("[data-score]").forEach((inp) => {
            const v = inp.value.trim();
            newScores[inp.dataset.score] = v === "" ? 0 : parseInt(v, 10) || 0;
          });
          const newDate = sheet.querySelector("[data-date]").value || todayISO();
          if (isEdit) {
            existing.scores = newScores;
            existing.date = newDate;
          } else {
            group.games.push({ id: uid(), date: newDate, scores: newScores });
          }
          group.games.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
          save(state);
          closeSheet();
          render();
          toast(isEdit ? "Game updated" : "Game added");
        });
        const del = sheet.querySelector("[data-delete-game]");
        if (del) {
          del.addEventListener("click", () => {
            confirmSheet("Delete this game?", "It will be removed from the totals.", () => {
              group.games = group.games.filter((x) => x.id !== existing.id);
              save(state);
              closeSheet();
              render();
              toast("Game deleted");
            });
          });
        }
        const firstInput = sheet.querySelector("[data-score]");
        if (firstInput && !isEdit) firstInput.focus();
      }
    );
  }

  /* ---------------- Sheets: Group menu / edit ---------------- */

  function groupMenuSheet(group) {
    openSheet(
      `
      <h2>${escapeHtml(group.name)}</h2>
      <div class="menu-item" data-mi="edit"><span class="mi-icon">✏️</span> Edit name &amp; players</div>
      <div class="menu-item" data-mi="target"><span class="mi-icon">🎯</span> Game-over score ${
        group.target ? "· " + fmtNum(group.target) : "· off"
      }</div>
      <div class="menu-item" data-mi="export"><span class="mi-icon">⬇️</span> Export backup (JSON)</div>
      <div class="menu-item danger" data-mi="delete"><span class="mi-icon">🗑️</span> Delete group</div>
    `,
      (sheet) => {
        sheet.querySelectorAll("[data-mi]").forEach((el) => {
          el.addEventListener("click", () => {
            const mi = el.dataset.mi;
            if (mi === "edit") editGroupSheet(group);
            else if (mi === "target") targetSheet(group);
            else if (mi === "export") { exportData(); closeSheet(); }
            else if (mi === "delete") {
              confirmSheet(
                `Delete “${group.name}”?`,
                "All its games and scores will be permanently removed.",
                () => {
                  state.groups = state.groups.filter((x) => x.id !== group.id);
                  save(state);
                  closeSheet();
                  go("#/");
                  toast("Group deleted");
                }
              );
            }
          });
        });
      }
    );
  }

  function targetSheet(group) {
    openSheet(
      `
      <h2>Game-over score</h2>
      <div class="field">
        <label>Game ends at</label>
        <input type="number" data-target inputmode="numeric" value="${
          group.target || ""
        }" placeholder="e.g. 500" />
        <div class="hint">When anyone reaches this, the lowest total wins. Leave blank for an endless tally.</div>
      </div>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-save>Save</button>
      </div>
    `,
      (sheet) => {
        sheet.querySelector("[data-save]").addEventListener("click", () => {
          const raw = sheet.querySelector("[data-target]").value.trim();
          group.target = raw ? Math.max(0, parseInt(raw, 10)) || null : null;
          save(state);
          closeSheet();
          render();
          toast("Target updated");
        });
      }
    );
  }

  function editGroupSheet(group) {
    // Work on a draft copy of players so cancel is clean.
    let players = group.players.map((p) => ({ ...p }));

    const renderPlayers = (sheet) => {
      const chips = players
        .map(
          (p, i) =>
            `<span class="player-chip">${escapeHtml(p.name)}<span class="x" data-rm="${i}">✕</span></span>`
        )
        .join("");
      sheet.querySelector("[data-players]").innerHTML = chips;
      sheet.querySelector("[data-save]").disabled = players.length < 2;
    };

    openSheet(
      `
      <h2>Edit group</h2>
      <div class="field">
        <label>Group name</label>
        <input type="text" data-name value="${escapeHtml(group.name)}" />
      </div>
      <div class="field">
        <label>Players</label>
        <div data-players style="margin-bottom:8px"></div>
        <div class="add-player-inline">
          <input type="text" data-player placeholder="Add player" />
          <button class="btn" data-add-player>Add</button>
        </div>
        <div class="hint">Removing a player keeps past games but drops them from the roster.</div>
      </div>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-save>Save</button>
      </div>
    `,
      (sheet) => {
        const playerInput = sheet.querySelector("[data-player]");
        const addPlayer = () => {
          const v = playerInput.value.trim();
          if (!v) return;
          players.push({ id: uid(), name: v });
          playerInput.value = "";
          playerInput.focus();
          renderPlayers(sheet);
        };
        sheet.querySelector("[data-add-player]").addEventListener("click", addPlayer);
        playerInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); addPlayer(); }
        });
        sheet.querySelector("[data-players]").addEventListener("click", (e) => {
          const rm = e.target.closest("[data-rm]");
          if (rm) { players.splice(Number(rm.dataset.rm), 1); renderPlayers(sheet); }
        });
        sheet.querySelector("[data-save]").addEventListener("click", () => {
          group.name = sheet.querySelector("[data-name]").value.trim() || group.name;
          group.players = players;
          save(state);
          closeSheet();
          render();
          toast("Group updated");
        });
        renderPlayers(sheet);
      }
    );
  }

  /* ---------------- Confirm sheet ---------------- */

  function confirmSheet(title, body, onConfirm) {
    openSheet(
      `
      <h2>${escapeHtml(title)}</h2>
      <p style="color:var(--muted);margin:0 0 4px">${escapeHtml(body)}</p>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn" style="background:var(--danger);color:#fff" data-confirm>Delete</button>
      </div>
    `,
      (sheet) => {
        sheet.querySelector("[data-confirm]").addEventListener("click", onConfirm);
      }
    );
  }

  /* ---------------- Home menu (export / import) ---------------- */

  function homeMenuSheet() {
    openSheet(
      `
      <h2>Data &amp; backup</h2>
      <div class="menu-item" data-mi="export"><span class="mi-icon">⬇️</span> Export backup (JSON)</div>
      <div class="menu-item" data-mi="import"><span class="mi-icon">⬆️</span> Import backup</div>
      <p class="hint" style="margin-top:16px">Scores are stored only on this device/browser. Export regularly to keep a backup, or to move data to another phone.</p>
    `,
      (sheet) => {
        sheet.querySelector('[data-mi="export"]').addEventListener("click", () => {
          exportData();
          closeSheet();
        });
        sheet.querySelector('[data-mi="import"]').addEventListener("click", () => {
          closeSheet();
          importData();
        });
      }
    );
  }

  function exportData() {
    const blob = new Blob([JSON.stringify(state, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `uno-tracker-backup-${todayISO()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast("Backup exported");
  }

  function importData() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.addEventListener("change", () => {
      const file = input.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result);
          if (!data || !Array.isArray(data.groups)) throw new Error("bad file");
          confirmReplace(data);
        } catch (e) {
          toast("Could not read that file");
        }
      };
      reader.readAsText(file);
    });
    input.click();
  }

  function confirmReplace(data) {
    openSheet(
      `
      <h2>Import backup?</h2>
      <p style="color:var(--muted);margin:0 0 4px">This replaces all current data with the backup (${
        data.groups.length
      } group${data.groups.length === 1 ? "" : "s"}).</p>
      <div class="actions">
        <button class="btn ghost" data-close-sheet>Cancel</button>
        <button class="btn primary" data-confirm>Import</button>
      </div>
    `,
      (sheet) => {
        sheet.querySelector("[data-confirm]").addEventListener("click", () => {
          state = data;
          save(state);
          closeSheet();
          go("#/");
          toast("Backup imported");
        });
      }
    );
  }

  /* ---------------- Global event delegation ---------------- */

  document.addEventListener("click", (e) => {
    // Sheet close (backdrop or cancel buttons)
    if (e.target.matches("[data-close-sheet]") || e.target.closest(".sheet-backdrop") === e.target) {
      closeSheet();
      return;
    }

    const goEl = e.target.closest("[data-go]");
    if (goEl) { go(goEl.dataset.go); return; }

    const editGame = e.target.closest("[data-edit-game]");
    if (editGame) {
      const r = route();
      const g = getGroup(r.id);
      if (g) {
        const game = g.games.find((x) => x.id === editGame.dataset.editGame);
        if (game) gameSheet(g, game);
      }
      return;
    }

    const actionEl = e.target.closest("[data-action]");
    if (actionEl) {
      const a = actionEl.dataset.action;
      if (a === "new-group") newGroupSheet();
      else if (a === "menu-home") homeMenuSheet();
      else if (a === "add-game") {
        const g = getGroup(actionEl.dataset.id);
        if (g) gameSheet(g, null);
      } else if (a === "menu-group") {
        const g = getGroup(actionEl.dataset.id);
        if (g) groupMenuSheet(g);
      }
      return;
    }
  });

  /* ---------------- Service worker ---------------- */

  if ("serviceWorker" in navigator) {
    // Whether a worker was already controlling this page when it loaded.
    // Used to avoid a needless reload on the very first install.
    const hadController = !!navigator.serviceWorker.controller;
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || refreshing) return;
      refreshing = true;
      window.location.reload();
    });
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    });
  }

  /* ---------------- Boot ---------------- */

  render();

  // Dismiss the branded launch splash once the UI is up.
  const splash = document.getElementById("splash");
  if (splash) {
    const hide = () => {
      splash.classList.add("hide");
      setTimeout(() => splash.remove(), 500);
    };
    setTimeout(hide, 750);
  }
})();
