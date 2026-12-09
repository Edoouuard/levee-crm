// Data room côté investisseur (et aperçu fondateur avec ?preview=<espace>).
(function () {
  const { esc, api } = L;
  const slug = location.pathname.split("/").pop();
  const preview = new URLSearchParams(location.search).get("preview");
  const main = document.getElementById("main");
  let C = null, tab = "home";

  const ext = (f) => { const m = (f.name.match(/\.([a-z0-9]{2,4})$/i) || [])[1]; if (m) return m.toLowerCase(); return /google-apps\.(document|spreadsheet|presentation)/.test(f.mime || "") ? "pdf" : "doc"; };
  const size = (n) => (n ? (n > 1e6 ? (n / 1e6).toFixed(1).replace(".", ",") + " Mo" : Math.max(1, Math.round(n / 1e3)) + " ko") : "");

  async function start() {
    if (preview) {
      document.getElementById("pbar").hidden = false;
      try { C = await api("GET", `ws/${encodeURIComponent(preview)}/dataroom/preview`); render(); } catch (e) { main.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
      return;
    }
    let s;
    try { s = await api("GET", `dr/${encodeURIComponent(slug)}/session`); } catch (e) { main.innerHTML = `<div class="empty"><h2>${esc(e.message)}</h2></div>`; return; }
    document.getElementById("sname").textContent = s.name; document.title = `Data room · ${s.name}`;
    if (!s.email) return gate(s.name);
    try { C = await api("GET", `dr/${encodeURIComponent(slug)}/content`); }
    catch (e) { if (e.status === 401 || e.status === 403) return gate(s.name, e.status === 403 ? e.message : ""); main.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    document.getElementById("who").textContent = C.email;
    const out = document.getElementById("out"); out.hidden = false;
    out.onclick = async () => { await api("POST", `dr/${encodeURIComponent(slug)}/logout`); location.reload(); };
    render();
  }

  function gate(name, note) {
    main.innerHTML = `<div class="narrow card stack" style="margin-top:4vh">
      <p class="label">Data room</p><h1 style="font-size:22px">${esc(name)}</h1>
      ${note ? `<p class="pill warn">${esc(note)}</p>` : ""}
      <p class="muted">Entrez l'adresse à laquelle l'équipe vous a donné accès. Vous recevrez un lien de connexion.</p>
      <form id="req" class="stack"><input type="email" name="email" required placeholder="vous@fonds.vc" autocomplete="email"><button class="btn primary">Recevoir mon lien</button></form>
      <p class="small muted" id="rmsg"></p></div>`;
    document.getElementById("req").onsubmit = async (e) => {
      e.preventDefault(); const b = e.target.querySelector("button"); b.disabled = true;
      try { const r = await api("POST", `dr/${encodeURIComponent(slug)}/request`, { email: e.target.email.value }); document.getElementById("rmsg").innerHTML = esc(r.message) + (r.devLink ? ` <a href="${esc(r.devLink)}">Lien de test</a>` : ""); }
      catch (err) { document.getElementById("rmsg").textContent = err.message; b.disabled = false; }
    };
  }

  function tabs() {
    const t = [["home", "Vue d'ensemble"]];
    if (C.metrics) t.push(["metrics", "Métriques"]);
    if (C.reports && C.reports.length) t.push(["reports", `Reportings (${C.reports.length})`]);
    const nDocs = (C.drive || []).length + (C.files || []).length;
    if (nDocs) t.push(["docs", `Documents (${nDocs})`]);
    if (C.notion && C.notion.length) t.push(["notion", `Pages (${C.notion.length})`]);
    return t;
  }

  function render() {
    document.getElementById("sname").textContent = C.name;
    const t = tabs();
    main.innerHTML = `<p class="label">Data room${C.stage ? " · " + esc(C.stage) : ""}${C.sector ? " · " + esc(C.sector) : ""}</p>
      <h1 style="font-size:clamp(24px,4vw,34px);margin-top:6px">${esc(C.title)}</h1>
      <nav class="dr-nav" role="tablist">${t.map(([k, l]) => `<button role="tab" data-t="${k}" aria-selected="${k === tab}">${esc(l)}</button>`).join("")}</nav>
      <div id="body"></div>`;
    main.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => { tab = b.dataset.t; render(); }));
    const body = document.getElementById("body");
    ({ home, metrics, reports, docs, notion }[tab] || home)(body);
  }

  function stripeTiles() {
    const s = C.metrics && C.metrics.stripe;
    if (!s) return "";
    const rev = Object.entries(s.revenue_by_month || {});
    return `<div class="kpis">
      <div class="kpi"><div class="label">MRR</div><div class="kv num">${esc(L.money(s.mrr))}</div><div class="small faint">${esc(s.currency)} · Stripe</div></div>
      <div class="kpi"><div class="label">ARR</div><div class="kv num">${esc(L.money(s.arr))}</div></div>
      <div class="kpi"><div class="label">Clients payants</div><div class="kv num">${esc(s.paying_customers)}</div><div class="small faint">${esc(s.active_subscriptions)} abonnements actifs</div></div>
      ${rev.length > 1 ? `<div class="kpi"><div class="label">Encaissements par mois</div><div class="kspark">${L.spark(rev)}</div></div>` : ""}
    </div><p class="small faint" style="margin-top:-8px">Chiffres Stripe mis à jour ${esc(L.ago(s.at))}.</p>`;
  }

  function home(el) {
    const latest = C.metrics && C.metrics.latest;
    const recentDocs = [...(C.drive || []).map((f) => ({ ...f, src: "drive", t: f.modified })), ...(C.files || []).map((f) => ({ ...f, src: "upload", t: f.at }))].sort((a, b) => (b.t || "").localeCompare(a.t || "")).slice(0, 5);
    el.innerHTML = `${C.intro ? `<div class="reader pre prose" style="margin-bottom:18px">${esc(C.intro)}</div>` : ""}
      ${stripeTiles()}
      ${latest ? `<h2 style="font-size:17px;margin:22px 0 12px">Dernier reporting : ${esc(latest.label)}</h2>${L.report(latest)}` : ""}
      ${recentDocs.length ? `<h2 style="font-size:17px;margin:22px 0 10px">Documents récents</h2><div class="docs">${recentDocs.map(docRow).join("")}</div>` : ""}
      ${!latest && !recentDocs.length && !(C.metrics && C.metrics.stripe) ? `<div class="empty">La data room est en cours de préparation.</div>` : ""}`;
    bindDocs(el);
  }

  function metrics(el) {
    const m = C.metrics;
    const cards = m.kpis.filter((k) => (m.series[k.id] || []).length).map((k) => {
      const s = m.series[k.id], last = s[s.length - 1];
      return `<div class="kpi"><div class="label">${esc(k.label)}</div><div class="kv num">${esc(L.val(last[1], k.unit))}</div><div class="small faint">${esc(L.ym(last[0]))}${s.length > 1 ? " · " + L.delta(last[1], s[s.length - 2][1]) : ""}</div>${s.length > 1 ? `<div class="kspark">${L.spark(s)}</div>` : ""}</div>`;
    }).join("");
    el.innerHTML = stripeTiles() + (cards ? `<h2 style="font-size:17px;margin:18px 0 12px">Indicateurs mensuels</h2><div class="kpis">${cards}</div>` : "") + (!cards && !m.stripe ? `<div class="empty">Pas encore de métriques.</div>` : "");
  }

  function reports(el, open) {
    el.innerHTML = `<div class="row wrap" style="margin-bottom:14px">${C.reports.map((r) => `<button class="btn sm${open === r.ym ? " primary" : ""}" data-ym="${esc(r.ym)}">${esc(r.label)}</button>`).join("")}</div><div id="rep"></div>`;
    el.querySelectorAll("[data-ym]").forEach((b) => (b.onclick = () => reports(el, b.dataset.ym)));
    const ym = open || C.reports[0].ym;
    if (!open) el.querySelector(`[data-ym="${ym}"]`).classList.add("primary");
    const rep = el.querySelector("#rep");
    if (preview) { rep.innerHTML = C.metrics && C.metrics.latest && C.metrics.latest.ym === ym ? L.report(C.metrics.latest) : `<p class="muted">Aperçu limité au dernier reporting.</p>`; return; }
    rep.innerHTML = `<p class="muted">Chargement…</p>`;
    api("GET", `dr/${encodeURIComponent(slug)}/report/${ym}`).then((r) => (rep.innerHTML = L.report(r))).catch((e) => (rep.innerHTML = `<p class="pill warn">${esc(e.message)}</p>`));
  }

  function docRow(f) {
    const href = preview ? "#" : `/api/dr/${encodeURIComponent(slug)}/file/${f.src}/${encodeURIComponent(f.id)}`;
    return `<a class="doc" href="${href}" ${preview ? 'data-prev="1"' : 'target="_blank" rel="noopener"'}><span class="ext">${esc(ext(f))}</span><span class="grow">${esc(f.name)}</span><span class="small faint">${esc(size(f.size))}${f.modified || f.at ? " · " + esc(L.date(f.modified || f.at)) : ""}</span></a>`;
  }
  function bindDocs(el) { el.querySelectorAll("[data-prev]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); L.toast("Aperçu : ouvrez la data room avec un accès investisseur pour lire les documents."); })); }

  function docs(el) {
    const all = [...(C.drive || []).map((f) => ({ ...f, src: "drive" })), ...(C.files || []).map((f) => ({ ...f, src: "upload" }))];
    const groups = {};
    all.forEach((f) => (groups[f.section] = groups[f.section] || []).push(f));
    const names = Object.keys(groups).sort((a, b) => a.localeCompare(b, "fr"));
    el.innerHTML = `<div class="docs">${names.map((n) => `<h3>${esc(n)}</h3>${groups[n].map(docRow).join("")}`).join("")}</div>${C.updated.drive ? `<p class="small faint" style="margin-top:14px">Dossier Drive synchronisé ${esc(L.ago(C.updated.drive))}.</p>` : ""}`;
    bindDocs(el);
  }

  function notion(el, open) {
    if (open) {
      el.innerHTML = `<button class="btn sm ghost" id="back">← Toutes les pages</button><div class="reader prose" id="pg" style="margin-top:10px"><p class="muted">Chargement…</p></div>`;
      el.querySelector("#back").onclick = () => notion(el);
      api("GET", `dr/${encodeURIComponent(slug)}/notion/${encodeURIComponent(open)}`).then((p) => {
        el.querySelector("#pg").innerHTML = `<h1 style="font-size:24px;margin-bottom:4px">${p.icon ? esc(p.icon) + " " : ""}${esc(p.title)}</h1><p class="small faint" style="margin-bottom:18px">Modifiée ${esc(L.ago(p.edited))}</p>${p.html}`;
      }).catch((e) => (el.querySelector("#pg").innerHTML = `<p class="pill warn">${esc(e.message)}</p>`));
      return;
    }
    el.innerHTML = `<div class="docs">${C.notion.map((p) => `<a class="doc" href="#" data-p="${esc(p.id)}"><span class="ext">${p.icon ? esc(p.icon) : "page"}</span><span class="grow">${esc(p.title)}</span><span class="small faint">modifiée ${esc(L.ago(p.edited))}</span></a>`).join("")}</div>`;
    el.querySelectorAll("[data-p]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); if (preview) return L.toast("Aperçu : les pages s'ouvrent depuis un accès investisseur."); notion(el, a.dataset.p); }));
  }

  start();
})();
