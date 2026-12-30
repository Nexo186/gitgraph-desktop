"use strict";
/* GitGraph frontend: commit-graph layout, status/staging, side-by-side diff.
   Pure helpers (layoutCommits, parseDiff) are exported for node-based tests. */

const LANE_W = 18, ROW_H = 30;
const LANE_COLORS = ["#6cb6ff", "#7ee2a0", "#ff9aa8", "#ffd97a", "#c792ea", "#7ad9d9", "#f78c6c"];
const laneColor = (i) => LANE_COLORS[i % LANE_COLORS.length];

/** Assign each commit a lane and record incoming/outgoing lane edges per row. */
function layoutCommits(commits) {
  let lanes = []; // expected hash per lane, or null
  const rows = [];
  let maxLanes = 0;
  for (const c of commits) {
    const lanesIn = lanes.slice();
    const incoming = [];
    lanes.forEach((h, i) => { if (h === c.hash) incoming.push(i); });
    let lane;
    if (incoming.length === 0) {
      lane = lanes.indexOf(null);
      if (lane < 0) { lane = lanes.length; lanes.push(c.hash); } else lanes[lane] = c.hash;
    } else {
      lane = incoming[0];
      for (const extra of incoming.slice(1)) lanes[extra] = null;
    }
    const parentLanes = [];
    c.parents.forEach((p, pi) => {
      if (pi === 0) {
        const ex = lanes.indexOf(p);
        if (ex >= 0 && ex !== lane) { // parent already expected elsewhere: merge into that lane
          lanes[lane] = null; parentLanes.push(ex);
        } else {
          lanes[lane] = p; parentLanes.push(lane);
        }
      } else {
        let pl = lanes.indexOf(p);
        if (pl < 0) {
          pl = lanes.indexOf(null);
          if (pl < 0) { pl = lanes.length; lanes.push(p); } else lanes[pl] = p;
        }
        parentLanes.push(pl);
      }
    });
    if (c.parents.length === 0) lanes[lane] = null;
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    maxLanes = Math.max(maxLanes, lanesIn.length, lanes.length, lane + 1);
    rows.push({ hash: c.hash, lane, incoming, parentLanes, lanesIn, lanesOut: lanes.slice() });
  }
  return { rows, maxLanes };
}

/** Parse unified diff text into preamble + hunks. */
function parseDiff(text) {
  const preamble = [], hunks = [];
  let cur = null;
  const raw = text.split("\n");
  if (raw.length && raw[raw.length - 1] === "") raw.pop(); // split artifact, not a diff line
  for (const line of raw) {
    if (line.startsWith("@@")) {
      cur = { header: line, lines: [] };
      hunks.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    } else {
      preamble.push(line);
    }
  }
  return { preamble, hunks };
}

/** Rebuild a standalone patch for one hunk (for git apply --cached). */
function hunkPatch(parsed, hunk) {
  return [...parsed.preamble, hunk.header, ...hunk.lines].join("\n") + "\n";
}

/**
 * Build a patch staging only the selected +/- lines of a hunk (indices into
 * hunk.lines). Unselected deletions become context, unselected additions are
 * dropped, and the header counts/starts are recomputed for the index side.
 */
function selectedLinesPatch(parsed, hunk, selected) {
  const m = hunk.header.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)/);
  const oldStart = m ? +m[1] : 1;
  const out = [];
  let oldCount = 0, newCount = 0, prevEmitted = false;
  hunk.lines.forEach((line, i) => {
    if (line.startsWith("\\")) { // "\ No newline at end of file" marker
      if (prevEmitted) out.push(line);
      return;
    }
    if (line.startsWith("-")) {
      oldCount++;
      if (selected.has(i)) { out.push(line); prevEmitted = true; }
      else { out.push(" " + line.slice(1)); newCount++; prevEmitted = true; }
    } else if (line.startsWith("+")) {
      if (selected.has(i)) { out.push(line); newCount++; prevEmitted = true; }
      else prevEmitted = false;
    } else { // context (blank context lines arrive as "" or " ")
      out.push(line ? line : " "); oldCount++; newCount++; prevEmitted = true;
    }
  });
  const newStart = newCount === 0 ? Math.max(oldStart - 1, 0) : oldStart === 0 ? 1 : oldStart;
  const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${m ? m[5] : ""}`;
  return [...parsed.preamble, header, ...out].join("\n") + "\n";
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { layoutCommits, parseDiff, hunkPatch, selectedLinesPatch };
}

/* ---------------- Tauri wiring (skipped under node) ---------------- */
if (typeof window !== "undefined") {
  const invoke = window.__TAURI__?.core?.invoke;
  const $ = (id) => document.getElementById(id);
  let repo = null, entries = [], selected = null; // selected: {path, staged}
  let currentPatches = [], currentParsed = null;

  if (!invoke) $("fallbackNote").classList.remove("hidden");

  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
    setTimeout(() => t.classList.add("hidden"), 6000);
  }
  async function call(cmd, args) {
    try { return await invoke(cmd, args); }
    catch (e) { toast(String(e)); throw e; }
  }
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function recents() { try { return JSON.parse(localStorage.getItem("gitgraph.recent") || "[]"); } catch { return []; } }
  function renderRecents() {
    $("recents").innerHTML = recents().map((p) =>
      `<button data-p="${esc(p)}">${esc(p.split(/[\\/]/).filter(Boolean).pop())}</button>`).join("");
    document.querySelectorAll("#recents button").forEach((b) =>
      b.onclick = () => { $("repoPath").value = b.dataset.p; openRepo(b.dataset.p); });
  }

  async function openRepo(path) {
    const info = await call("open_repo", { path });
    repo = info.path;
    const r = recents().filter((p) => p !== repo);
    r.unshift(repo);
    localStorage.setItem("gitgraph.recent", JSON.stringify(r.slice(0, 8)));
    renderRecents();
    $("repoBar").classList.remove("hidden");
    $("workspace").classList.remove("hidden");
    $("emptyState").classList.add("hidden");
    $("repoName").textContent = repo;
    $("repoBranch").textContent = info.branch;
    $("repoHead").textContent = info.head ? "@ " + info.head : "";
    $("repoRemotes").textContent = info.remotes.length ? "remotes: " + info.remotes.join(", ") : "no remotes (local only)";
    await refresh();
  }

  async function refresh() {
    if (!repo) return;
    const [commits, st] = await Promise.all([
      call("commit_graph", { repo, limit: 200 }),
      call("status", { repo }),
    ]);
    entries = st;
    renderGraph(commits);
    renderFiles();
    if (selected) loadDiff(selected.path, selected.staged);
  }

  function renderGraph(commits) {
    const { rows, maxLanes } = layoutCommits(commits);
    const W = maxLanes * LANE_W + 20, H = rows.length * ROW_H;
    const svg = $("graphSvg");
    svg.setAttribute("width", W); svg.setAttribute("height", H);
    const cx = (l) => 10 + l * LANE_W, cy = (r) => r * ROW_H + ROW_H / 2;
    let s = "";
    rows.forEach((row, r) => {
      row.lanesIn.forEach((h, l) => { // lanes passing straight through
        if (h && row.lanesOut[l] === h)
          s += `<line x1="${cx(l)}" y1="${cy(r) - ROW_H / 2}" x2="${cx(l)}" y2="${cy(r) + ROW_H / 2}" stroke="${laneColor(l)}" stroke-width="2"/>`;
      });
      for (const l of row.incoming) // into the commit dot
        s += `<line x1="${cx(l)}" y1="${cy(r) - ROW_H / 2}" x2="${cx(row.lane)}" y2="${cy(r)}" stroke="${laneColor(l)}" stroke-width="2"/>`;
      for (const pl of row.parentLanes) // out to parents
        s += `<line x1="${cx(row.lane)}" y1="${cy(r)}" x2="${cx(pl)}" y2="${cy(r) + ROW_H / 2}" stroke="${laneColor(pl)}" stroke-width="2"/>`;
      s += `<circle cx="${cx(row.lane)}" cy="${cy(r)}" r="5" fill="${laneColor(row.lane)}" stroke="#14161a" stroke-width="1.5"/>`;
    });
    svg.innerHTML = s;
    $("commitList").style.marginLeft = W + "px";
    $("commitList").innerHTML = commits.map((c) => {
      const refs = c.refs ? c.refs.split(", ").map((r) => {
        const cls = r.includes("HEAD") || r.includes("->") ? "ref head" : r.startsWith("tag:") ? "ref tag" : "ref";
        return `<span class="${cls}">${esc(r)}</span>`;
      }).join(" ") : "";
      return `<div class="commit" title="${esc(c.hash)}">${refs}<span class="subject">${esc(c.subject)}</span>` +
        `<span class="meta">${esc(c.author)} · ${esc(c.date)} · ${esc(c.short)}</span></div>`;
    }).join("");
  }

  function renderFiles() {
    if (!entries.length) { $("fileList").innerHTML = `<li style="color:var(--muted)">Working tree clean.</li>`; return; }
    $("fileList").innerHTML = entries.map((e, i) => {
      const views = [];
      if (e.staged || e.untracked) views.push(`<button data-act="diffStaged" data-i="${i}">staged diff</button>`);
      if (e.unstaged || e.untracked) views.push(`<button data-act="diffWork" data-i="${i}">working diff</button>`);
      if (e.unstaged || e.untracked) views.push(`<button data-act="stage" data-i="${i}">Stage</button>`);
      if (e.staged) views.push(`<button data-act="unstage" data-i="${i}">Unstage</button>`);
      return `<li data-i="${i}"><span class="code">${esc(e.code)}</span>${esc(e.path)}<span class="actions">${views.join(" ")}</span></li>`;
    }).join("");
    document.querySelectorAll("#fileList button").forEach((b) => b.onclick = async (ev) => {
      ev.stopPropagation();
      const e = entries[+b.dataset.i];
      if (b.dataset.act === "stage") { await call("stage_file", { repo, path: e.path }); refresh(); }
      else if (b.dataset.act === "unstage") { await call("unstage_file", { repo, path: e.path }); refresh(); }
      else loadDiff(e.path, b.dataset.act === "diffStaged");
    });
    document.querySelectorAll("#fileList li").forEach((li) => li.onclick = () => {
      const e = entries[+li.dataset.i];
      loadDiff(e.path, e.staged && !e.unstaged);
    });
  }

  async function loadDiff(path, staged) {
    selected = { path, staged };
    document.querySelectorAll("#fileList li").forEach((li) =>
      li.classList.toggle("sel", entries[+li.dataset.i]?.path === path));
    $("diffTitle").textContent = path + (staged ? " (staged)" : " (working tree)");
    const text = await call("diff_file", { repo, path, staged });
    renderDiff(text, staged);
  }

  function renderDiff(text, staged) {
    const parsed = parseDiff(text);
    if (!parsed.hunks.length) {
      $("diffBody").innerHTML = `<div style="padding:12px;color:var(--muted)">${esc(text || "(no changes)")}</div>`;
      $("diffActions").innerHTML = ""; return;
    }
    currentPatches = parsed.hunks.map((h) => hunkPatch(parsed, h));
    currentParsed = parsed;
    const check = (hi, idx) =>
      `<input type="checkbox" class="line-check" data-hunk="${hi}" data-line="${idx}" title="Select line for staging" />`;
    let html = `<table class="diff">`;
    for (const [hi, hunk] of parsed.hunks.entries()) {
      const m = hunk.header.match(/-(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/);
      let oldLn = m ? +m[1] : 0, newLn = m ? +m[3] : 0;
      const stageWord = staged ? "Unstage" : "Stage";
      html += `<tr class="hunk"><td colspan="4">${esc(hunk.header)}` +
        `<button data-hunk-lines="${hi}">${stageWord} selected lines</button>` +
        `<button data-hunk="${hi}">${stageWord} hunk</button></td></tr>`;
      for (let i = 0; i < hunk.lines.length;) {
        const ln = hunk.lines[i];
        if (ln.startsWith("\\")) { i++; continue; }
        if (ln.startsWith(" ")) {
          html += row("ctx", oldLn++, ln.slice(1), newLn++, ln.slice(1)); i++;
        } else if (ln.startsWith("-") || ln.startsWith("+")) {
          const dels = [], adds = [];
          while (i < hunk.lines.length && hunk.lines[i].startsWith("-")) dels.push({ t: hunk.lines[i].slice(1), idx: i++ });
          while (i < hunk.lines.length && hunk.lines[i].startsWith("+")) adds.push({ t: hunk.lines[i].slice(1), idx: i++ });
          const n = Math.max(dels.length, adds.length);
          for (let k = 0; k < n; k++) {
            const d = dels[k], a = adds[k];
            html += `<tr class="${d && a ? "both" : d ? "del" : "add"}">` +
              `<td class="ln">${d ? check(hi, d.idx) + oldLn++ : ""}</td><td class="txt old ${d ? "del" : ""}">${esc(d?.t ?? "")}</td>` +
              `<td class="ln">${a ? check(hi, a.idx) + newLn++ : ""}</td><td class="txt new ${a ? "add" : ""}">${esc(a?.t ?? "")}</td></tr>`;
          }
        } else i++;
      }
    }
    html += "</table>";
    $("diffBody").innerHTML = html;
    $("diffActions").innerHTML = "";
    document.querySelectorAll("tr.hunk button[data-hunk]").forEach((b) => b.onclick = async () => {
      await call("apply_patch", { repo, patch: currentPatches[+b.dataset.hunk], reverse: staged });
      refresh();
    });
    document.querySelectorAll("tr.hunk button[data-hunk-lines]").forEach((b) => b.onclick = async () => {
      const hi = +b.dataset.hunkLines;
      const selected = new Set([...document.querySelectorAll(`.line-check[data-hunk="${hi}"]:checked`)]
        .map((c) => +c.dataset.line));
      if (!selected.size) { toast("Select at least one +/- line first (checkboxes next to line numbers)."); return; }
      const patch = selectedLinesPatch(currentParsed, currentParsed.hunks[hi], selected);
      await call("apply_patch", { repo, patch, reverse: staged });
      refresh();
    });
  }
  function row(cls, o, ot, n, nt) {
    return `<tr class="${cls}"><td class="ln">${o}</td><td class="txt old">${esc(ot)}</td><td class="ln">${n}</td><td class="txt new">${esc(nt)}</td></tr>`;
  }

  $("openForm").onsubmit = (ev) => { ev.preventDefault(); if ($("repoPath").value.trim()) openRepo($("repoPath").value.trim()); };
  $("refreshBtn").onclick = refresh;
  $("commitBtn").onclick = async () => {
    const msg = $("commitMsg").value.trim();
    if (!msg) return;
    $("commitOut").textContent = await call("commit", { repo, message: msg });
    $("commitMsg").value = "";
    refresh();
  };

  renderRecents();
  const last = recents()[0];
  if (last && invoke) { $("repoPath").value = last; openRepo(last).catch(() => {}); }
}
