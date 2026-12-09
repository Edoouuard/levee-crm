// Insights Levée : outil du fondateur (pipeline, suggestions, reporting, data room, réglages).
(function () {
  const { esc, api, toast, money, kEur, val, date, ago, spark, dec } = L;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const view = $("#view"), drawer = $("#drawer"), scrim = $("#scrim"), modal = $("#modal");
  const S = { me: null, ws: null, crm: null, sug: null, reps: null, dr: null, ym: null, mode: "board", q: "", kind: "", preview: false };
  const today = () => new Date().toISOString().slice(0, 10);
  const stageLabel = (id) => (S.me.stages.find((s) => s.id === id) || {}).label || id;
  const KIND = { fonds: "Fonds", angel: "Business angel", aide: "Aide non dilutive", corporate: "Corporate", autre: "Autre" };
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const hashParams = () => new URLSearchParams(location.hash.slice(1));
  function setHash(o) { const p = hashParams(); for (const [k, v] of Object.entries(o)) v == null ? p.delete(k) : p.set(k, v); history.replaceState(null, "", "#" + p.toString()); }
  const busy = async (btn, fn) => { btn && (btn.disabled = true); try { return await fn(); } catch (e) { toast(e.message, true); } finally { btn && (btn.disabled = false); } };
  const wsPath = (p) => `ws/${S.ws.id}${p ? "/" + p : ""}`;

  /* ---------- Démarrage ---------- */
  async function boot() {
    try { S.me = await api("GET", "me"); } catch (e) { if (e.status === 401) return location.replace("/"); view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    $("#me").textContent = S.me.guest ? "Sans compte" : S.me.email;
    if (S.me.guest) { $("#guestbar").hidden = false; $("#claim").onclick = () => claimModal(); }
    $("#logout").onclick = async () => { await api("POST", "auth/logout"); location.replace("/"); };
    if (!S.me.workspaces.length) return onboarding();
    const h = hashParams();
    const id = [h.get("ws"), store.get("ws")].find((x) => x && S.me.workspaces.some((w) => w.id === x)) || S.me.workspaces[0].id;
    const sel = $("#wsSel");
    sel.innerHTML = S.me.workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join("") + `<option value="__new">+ Nouvelle startup</option>`;
    sel.hidden = false; sel.value = id;
    sel.onchange = () => { if (sel.value === "__new") return onboarding(true); store.set("ws", sel.value); location.hash = "ws=" + sel.value; location.reload(); };
    await openWs(id, h.get("view") || "pipeline");
    if (h.get("inv")) openInvestor(h.get("inv"));
  }
  async function openWs(id, v) {
    S.ws = await api("GET", "ws/" + id);
    store.set("ws", id);
    $("#tabs").hidden = false;
    $$("#tabs a").forEach((a) => (a.onclick = () => go(a.dataset.v)));
    go(v);
  }
  function go(v) {
    if (!VIEWS[v]) v = "pipeline";
    $$("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.v === v));
    setHash({ ws: S.ws.id, view: v, inv: null });
    closeDrawer();
    view.innerHTML = `<p class="muted">Chargement…</p>`;
    VIEWS[v]().catch((e) => (view.innerHTML = `<div class="empty">${esc(e.message)}</div>`));
  }

  function profileFields(m = {}) {
    return `<label class="f"><span>Nom de la startup</span><input name="name" required value="${esc(m.name || "")}"></label>
      <div class="grid2"><label class="f"><span>Secteur</span><select name="sector"><option value="">Choisir</option>${S.me.sectors.map((s) => `<option ${m.sector === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label>
      <label class="f"><span>Tour en cours</span><select name="stage"><option value="">Choisir</option>${S.me.roundStages.map((s) => `<option ${m.stage === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label></div>
      <div class="grid2"><label class="f"><span>Montant recherché (M€)</span><input name="amount_m" type="number" step="0.1" min="0" value="${esc(m.amount_m ?? "")}"></label>
      <label class="f"><span>Closing visé</span><input name="closing_target" type="month" value="${esc(m.closing_target || "")}"></label></div>
      <label class="f"><span>Site web</span><input name="website" type="url" placeholder="https://" value="${esc(m.website || "")}"></label>
      <label class="f"><span>Pitch en une phrase</span><textarea name="pitch" rows="2" style="min-height:0">${esc(m.pitch || "")}</textarea></label>`;
  }
  const formData = (f) => Object.fromEntries(new FormData(f).entries());

  function onboarding(extra) {
    $("#tabs").hidden = true;
    let deck = null;
    view.innerHTML = `<div class="narrow" style="max-width:660px;margin-top:4vh"><form class="card boxed stack" id="ob">
      <p class="label red">${extra ? "Nouvel espace" : "Bienvenue"}</p><h1 style="font-size:clamp(34px,5vw,48px)">Votre levée en cours</h1>
      <p class="muted" style="margin-top:6px">Déposez votre deck : on en tire le secteur, le tour, le montant et la traction, puis on construit votre listing d'investisseurs. Ou remplissez le profil à la main.</p>
      <div id="obdrop"></div>
      ${profileFields()}
      <div class="row">${extra ? `<button type="button" class="btn ghost" id="obc">Annuler</button>` : ""}<span class="grow"></span><button class="btn primary">Créer l'espace</button></div></form></div>`;
    if (extra) $("#obc").onclick = () => location.reload();
    deckDrop($("#obdrop"), "deck", (r, meta) => {
      deck = { r, meta };
      const P = r.profile, f = $("#ob");
      if (P.company && !f.name.value) f.name.value = P.company;
      if (P.sector) f.sector.value = P.sector;
      if (P.stage) f.stage.value = P.stage;
      if (P.amount_eur_m != null) f.amount_m.value = P.amount_eur_m;
      if (P.one_liner) f.pitch.value = P.one_liner;
      $("#obdrop").insertAdjacentHTML("beforeend", `<div style="margin-top:14px">${fiche(P, r)}</div>`);
    });
    $("#ob").onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => {
      const d = formData(e.target);
      if (deck) Object.assign(d, { deckProfile: deck.r.profile, deckSource: deck.r.source, deckFile: deck.meta.fileName });
      const r = await api("POST", "ws", d); store.set("ws", r.id); location.hash = "ws=" + r.id + "&view=suggest"; location.reload();
    }); };
  }

  // Dépôt d'un deck PDF : lecture dans le navigateur, puis analyse côté serveur.
  function deckDrop(el, path, done) {
    el.innerHTML = `<label class="drop"><input type="file" accept="application/pdf,.pdf" hidden><span class="dt">Déposer le pitch deck</span><span class="small muted">PDF · glissez-le ici ou cliquez pour le choisir</span></label><p class="small" id="dprog" aria-live="polite" style="margin:8px 0 0"></p>`;
    const lab = $(".drop", el), inp = $("input", el), prog = $("#dprog", el);
    const go = async (file) => {
      if (!file) return;
      lab.classList.add("busy");
      try {
        const deck = await L.readDeck(file, (t) => (prog.textContent = t));
        prog.textContent = `Analyse des ${deck.pages} pages…`;
        const r = await api("POST", path, { text: deck.text, images: deck.images, pages: deck.pages, fileName: deck.fileName });
        prog.textContent = r.note || `Deck analysé : ${deck.fileName}.`;
        done(r, deck);
      } catch (e) { prog.textContent = e.message; prog.className = "small late"; }
      finally { lab.classList.remove("busy"); inp.value = ""; }
    };
    inp.onchange = () => go(inp.files[0]);
    lab.ondragover = (e) => { e.preventDefault(); lab.classList.add("over"); };
    lab.ondragleave = () => lab.classList.remove("over");
    lab.ondrop = (e) => { e.preventDefault(); lab.classList.remove("over"); go(e.dataTransfer.files[0]); };
  }
  function fiche(P, r) {
    const row = (k, v) => (v && (!Array.isArray(v) || v.length) ? `<dt>${k}</dt><dd>${esc(Array.isArray(v) ? v.join(", ") : v)}</dd>` : "");
    return `<div class="fiche">${P.company ? `<h3>${esc(P.company)}</h3>` : ""}${P.one_liner ? `<p class="lede" style="font-size:19px;margin:4px 0 12px">${esc(P.one_liner)}</p>` : ""}
      <dl>${row("Secteur", [P.sector, ...(P.other_sectors || [])].filter(Boolean))}${row("Tour", P.stage)}${row("Montant", P.amount_eur_m != null ? dec(P.amount_eur_m) + " M€" : "")}${row("Utilisation", P.use_of_funds)}
      ${row("Modèle", P.business_model)}${row("Clients", P.customers)}${row("Traction", P.traction)}${row("Siège", [P.city, P.region, P.country].filter(Boolean).join(", "))}
      ${row("Équipe", P.team)}${row("Déjà au capital", P.existing_investors)}${row("Concurrents", P.competitors)}${row("Mots-clés", P.keywords)}${row("Investisseur idéal", P.investor_fit)}</dl>
      ${r && r.source === "mots-clés" ? `<p class="small muted">Lecture par mots-clés : vérifiez et complétez le profil.</p>` : ""}</div>`;
  }
  function deckEditModal() {
    const P = (S.ws.deck && S.ws.deck.profile) || {};
    const m = S.ws;
    openModal(`<form><h2>Profil de la levée</h2><div class="stack">
      <label class="f"><span>En une phrase</span><textarea name="one_liner" rows="2" style="min-height:0">${esc(P.one_liner || m.pitch || "")}</textarea></label>
      <div class="grid2"><label class="f"><span>Secteur principal</span><select name="sector">${S.me.sectors.map((x) => `<option ${(m.sector || P.sector) === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label>
      <label class="f"><span>Tour</span><select name="stage">${S.me.roundStages.map((x) => `<option ${(m.stage || P.stage) === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label></div>
      <div class="f"><span class="label">Autres secteurs</span><div class="row wrap small" style="margin-top:6px;gap:4px 14px">${S.me.sectors.map((x) => `<label class="row" style="gap:5px"><input type="checkbox" name="os" value="${esc(x)}" ${(P.other_sectors || []).includes(x) ? "checked" : ""}>${esc(x)}</label>`).join("")}</div></div>
      <div class="grid2"><label class="f"><span>Montant (M€)</span><input name="amount" type="number" step="0.1" min="0" value="${esc(m.amount_m ?? P.amount_eur_m ?? "")}"></label>
      <label class="f"><span>Région</span><input name="region" value="${esc(P.region || "")}" placeholder="Île-de-France"></label></div>
      <label class="f"><span>Mots-clés, séparés par des virgules</span><input name="keywords" value="${esc((P.keywords || []).join(", "))}"></label>
      <label class="f"><span>Déjà au capital, séparés par des virgules</span><input name="existing" value="${esc((P.existing_investors || []).join(", "))}"></label>
      </div><div class="foot"><button type="button" class="btn ghost" data-close>Annuler</button><button class="btn primary">Enregistrer et relancer</button></div></form>`,
    async (f) => {
      const split = (v) => v.split(",").map((x) => x.trim()).filter(Boolean);
      const os = $$("input[name=os]:checked", f).map((x) => x.value).filter((x) => x !== f.sector.value);
      S.ws = await api("PATCH", wsPath(), { sector: f.sector.value, stage: f.stage.value, amount_m: f.amount.value, pitch: f.one_liner.value,
        deckProfile: { ...P, one_liner: f.one_liner.value, sector: f.sector.value, other_sectors: os, stage: f.stage.value, amount_eur_m: f.amount.value === "" ? null : Number(f.amount.value), region: f.region.value, keywords: split(f.keywords.value), existing_investors: split(f.existing.value) } });
      modal.close(); S.sug = null; suggestView();
    });
  }

  // Lien à transmettre soi-même quand l'email n'est pas configuré.
  function linkModal(title, text, link) {
    openModal(`<div class="mb"><h2>${esc(title)}</h2><p>${esc(text)}</p><div class="copybox"><code>${esc(link)}</code><button class="btn sm primary" id="cpl">Copier</button></div>
      <p class="small muted">Envoyez-le par le canal de votre choix (email, LinkedIn, WhatsApp). Il est personnel et ne sert qu'une fois.</p><div class="foot"><button class="btn" data-close>Fermer</button></div></div>`);
    $("#cpl", modal).onclick = () => navigator.clipboard.writeText(link).then(() => toast("Lien copié."));
  }
  function afterLink(r, who, what) {
    if (r.mailed) return toast(`${what} : email envoyé à ${who}.`);
    linkModal(what, `Voici le lien personnel de ${who}.`, r.link);
  }
  function claimModal(tab = "signup") {
    openModal(`<form><h2>${tab === "signup" ? "Créer mon compte" : "Me connecter"}</h2>
      <p class="muted">${tab === "signup" ? "Votre espace d'essai et toutes ses données sont rattachés au compte." : "Votre espace d'essai est ajouté à votre compte existant."}</p>
      <div class="stack"><label class="f"><span>Email</span><input name="email" type="email" required autocomplete="email"></label>
      <label class="f"><span>Mot de passe</span><input name="password" type="password" required minlength="8" autocomplete="${tab === "signup" ? "new-password" : "current-password"}"></label></div>
      <div class="foot"><button type="button" class="link small" id="sw">${tab === "signup" ? "J'ai déjà un compte" : "Créer un compte"}</button><span class="grow"></span><button type="button" class="btn ghost" data-close>Annuler</button><button class="btn primary">${tab === "signup" ? "Créer le compte" : "Se connecter"}</button></div></form>`,
    async (f) => { await api("POST", tab === "signup" ? "auth/signup" : "auth/login", { email: f.email.value, password: f.password.value }); location.reload(); });
    $("#sw", modal).onclick = () => claimModal(tab === "signup" ? "login" : "signup");
  }

  /* ---------- Pipeline ---------- */
  async function loadCrm() { S.crm = await api("GET", wsPath("crm")); return S.crm; }
  function pipelineStats() {
    const inv = S.crm.investors;
    const sum = (f) => inv.filter(f).reduce((s, i) => s + (i.ticket_k || 0) * 1000, 0);
    const signed = sum((i) => i.stage === "signe"), committed = sum((i) => i.stage === "term_sheet");
    const weighted = inv.filter((i) => i.stage !== "perdu").reduce((s, i) => s + (i.ticket_k || 0) * 10 * (i.probability || 0), 0);
    const late = inv.filter((i) => i.nextDate && i.nextDate < today() && !["signe", "perdu"].includes(i.stage)).length;
    const active = inv.filter((i) => !["signe", "perdu", "a_contacter"].includes(i.stage)).length;
    return { signed, committed, weighted, late, active, target: (S.ws.amount_m || 0) * 1e6 };
  }
  function summaryHtml() {
    const s = pipelineStats();
    const pct = (x) => (s.target ? Math.min(100, (x / s.target) * 100) : 0);
    return `<div class="summary">
      <div><div class="label">Objectif</div><div class="big">${s.target ? money(s.target) : "—"}</div>${s.target ? `<div class="bar"><i style="width:${pct(s.signed)}%;background:var(--ok)"></i><i style="width:${pct(s.committed)}%;background:var(--accent)"></i></div>` : `<a class="small muted" href="#" data-go="settings">Définir le montant</a>`}</div>
      <div><div class="label">Signé</div><div class="big" style="color:var(--ok)">${money(s.signed)}</div><div class="small muted">${s.target ? Math.round(pct(s.signed)) + " % de l'objectif" : ""}</div></div>
      <div><div class="label">Term sheets</div><div class="big">${money(s.committed)}</div></div>
      <div><div class="label">Pondéré</div><div class="big">${money(s.weighted)}</div><div class="small muted">ticket × probabilité</div></div>
      <div><div class="label">En discussion</div><div class="big">${s.active}</div><div class="small ${s.late ? "late" : "muted"}">${s.late ? s.late + " relance" + (s.late > 1 ? "s" : "") + " en retard" : "aucune relance en retard"}</div></div>
    </div>`;
  }
  function filtered() {
    const q = S.q.toLowerCase();
    return S.crm.investors.filter((i) => (!S.kind || i.kind === S.kind) && (!q || [i.name, i.contact.name, i.contact.email, i.notes, (i.tags || []).join(" ")].join(" ").toLowerCase().includes(q)));
  }
  function seenPill(i) {
    const v = i.contact.email && S.crm.views[i.contact.email];
    return v ? `<span class="pill accent" title="${v.count} consultation${v.count > 1 ? "s" : ""}">Data room ${esc(ago(v.last))}</span>` : "";
  }
  function cardHtml(i) {
    const late = i.nextDate && i.nextDate < today() && !["signe", "perdu"].includes(i.stage);
    return `<div class="icard" draggable="true" data-id="${esc(i.id)}">
      <div class="n">${esc(i.name)}</div>
      <div class="meta">${i.contact.name ? `<span>${esc(i.contact.name)}</span>` : ""}${i.ticket_k ? `<span class="num">${esc(kEur(i.ticket_k))}</span>` : ""}${i.kind !== "fonds" ? `<span>${esc(KIND[i.kind])}</span>` : ""}</div>
      ${i.nextStep || i.nextDate ? `<div class="next ${late ? "late" : ""}">${esc(i.nextStep || "Relance")}${i.nextDate ? " · " + esc(date(i.nextDate)) : ""}</div>` : ""}
      ${seenPill(i) ? `<div style="margin-top:6px">${seenPill(i)}</div>` : ""}</div>`;
  }
  VIEWS_pipeline = async function () {
    await loadCrm();
    renderPipeline();
  };
  function renderPipeline() {
    const list = filtered();
    const reqs = S.crm.requests || [];
    view.innerHTML = `<div class="vhead"><div><p class="label red">${esc(S.ws.name)}${S.ws.stage ? " · " + esc(S.ws.stage) : ""}</p><h1 style="margin-top:8px">Pipeline</h1><p class="sub">${S.crm.investors.length} investisseur${S.crm.investors.length > 1 ? "s" : ""} suivi${S.crm.investors.length > 1 ? "s" : ""}</p></div><span class="grow"></span>
        <button class="btn" id="imp">Importer</button><button class="btn primary" id="add">Ajouter</button></div>
      ${reqs.length ? `<div class="card accent row wrap" style="margin-bottom:18px"><span><strong>${reqs.length}</strong> demande${reqs.length > 1 ? "s" : ""} d'accès à la data room : ${reqs.slice(0, 3).map((r) => esc(r.email)).join(", ")}</span><span class="grow"></span><button class="btn sm" data-go="dataroom">Répondre</button></div>` : ""}
      ${summaryHtml()}
      <div class="row wrap" style="margin-bottom:12px">
        <input type="search" id="q" placeholder="Rechercher un fonds, un contact, une note" value="${esc(S.q)}" style="max-width:320px">
        <select id="kind" style="width:auto"><option value="">Tous les types</option>${Object.entries(KIND).map(([k, l]) => `<option value="${k}" ${S.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select>
        <span class="grow"></span><div class="seg"><button data-m="board" class="${S.mode === "board" ? "on" : ""}">Colonnes</button><button data-m="list" class="${S.mode === "list" ? "on" : ""}">Liste</button></div>
      </div><div id="pbody"></div>`;
    $$("[data-go]", view).forEach((a) => (a.onclick = (e) => { e.preventDefault(); go(a.dataset.go); }));
    $("#add").onclick = () => addInvestorModal();
    $("#imp").onclick = importModal;
    $("#q").oninput = debounce((e) => { S.q = e.target.value; renderBody(); }, 150);
    $("#kind").onchange = (e) => { S.kind = e.target.value; renderBody(); };
    $$("[data-m]").forEach((b) => (b.onclick = () => { S.mode = b.dataset.m; renderPipeline(); }));
    renderBody();
    function renderBody() {
      const body = $("#pbody"); const items = filtered();
      if (!S.crm.investors.length) {
        body.innerHTML = `<div class="card empty"><h3 style="margin-bottom:8px">Votre pipeline est vide</h3><p>Commencez par les fonds qui investissent dans votre secteur et à votre stade.</p><button class="btn primary" data-go="suggest">Voir les investisseurs suggérés</button></div>`;
        $$("[data-go]", body).forEach((a) => (a.onclick = () => go(a.dataset.go)));
        return;
      }
      if (S.mode === "list") return listView(body, items);
      body.innerHTML = `<div class="board">${S.me.stages.map((st) => {
        const its = items.filter((i) => i.stage === st.id).sort((a, b) => (a.nextDate || "9").localeCompare(b.nextDate || "9"));
        const sum = its.reduce((s, i) => s + (i.ticket_k || 0), 0);
        return `<div class="col" data-stage="${st.id}"><h4>${esc(st.label)} <span class="ct">${its.length}</span>${sum ? `<span class="sum">${esc(kEur(sum))}</span>` : ""}</h4>${its.map(cardHtml).join("")}</div>`;
      }).join("")}</div>`;
      $$(".icard", body).forEach((c) => {
        c.onclick = () => openInvestor(c.dataset.id);
        c.ondragstart = (e) => { e.dataTransfer.setData("text/plain", c.dataset.id); c.classList.add("dragging"); };
        c.ondragend = () => c.classList.remove("dragging");
      });
      $$(".col", body).forEach((col) => {
        col.ondragover = (e) => { e.preventDefault(); col.classList.add("over"); };
        col.ondragleave = () => col.classList.remove("over");
        col.ondrop = async (e) => {
          e.preventDefault(); col.classList.remove("over");
          const id = e.dataTransfer.getData("text/plain"), inv = S.crm.investors.find((x) => x.id === id);
          if (!inv || inv.stage === col.dataset.stage) return;
          try { const u = await api("PATCH", wsPath("crm/investors/" + id), { stage: col.dataset.stage }); Object.assign(inv, u); renderPipeline(); }
          catch (err) { toast(err.message, true); }
        };
      });
    }
  }
  function listView(body, items) {
    items = items.slice().sort((a, b) => (a.nextDate || "9").localeCompare(b.nextDate || "9"));
    body.innerHTML = `<div style="overflow-x:auto;border-top:2px solid var(--fg)"><table class="t"><thead><tr><th>Investisseur</th><th>Étape</th><th>Ticket</th><th>Prob.</th><th>Prochaine action</th><th>Dernier contact</th><th>Data room</th></tr></thead><tbody>
      ${items.map((i) => { const late = i.nextDate && i.nextDate < today() && !["signe", "perdu"].includes(i.stage); return `<tr class="click" data-id="${esc(i.id)}"><td><strong>${esc(i.name)}</strong><div class="small muted">${esc(i.contact.name || "")}</div></td><td>${esc(stageLabel(i.stage))}</td><td class="num">${esc(kEur(i.ticket_k))}</td><td class="num">${esc(i.probability)} %</td><td class="${late ? "late" : ""}">${esc(i.nextStep || "")}${i.nextDate ? `<div class="small">${esc(date(i.nextDate))}</div>` : ""}</td><td class="small muted">${esc(i.lastContactAt ? ago(i.lastContactAt) : "")}</td><td>${seenPill(i)}</td></tr>`; }).join("")}</tbody></table></div>`;
    $$("tr[data-id]", body).forEach((tr) => (tr.onclick = () => openInvestor(tr.dataset.id)));
  }

  function openModal(html, onSubmit) {
    modal.innerHTML = html;
    const f = $("form", modal);
    $$("[data-close]", modal).forEach((b) => (b.onclick = () => modal.close()));
    if (f && onSubmit) f.onsubmit = (e) => { e.preventDefault(); busy(e.submitter, () => onSubmit(f, e)); };
    modal.showModal();
    const first = $("input,select,textarea", modal); first && first.focus();
  }

  function addInvestorModal(pre = {}) {
    openModal(`<form><h2>Ajouter un investisseur</h2><div class="stack">
      <label class="f"><span>Fonds, business angel ou dispositif</span><input name="name" required list="insList" autocomplete="off" value="${esc(pre.name || "")}"><datalist id="insList"></datalist></label>
      <div class="grid2"><label class="f"><span>Type</span><select name="kind">${Object.entries(KIND).map(([k, l]) => `<option value="${k}" ${(pre.kind || "fonds") === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="f"><span>Étape</span><select name="stage">${S.me.stages.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join("")}</select></label></div>
      <div class="grid2"><label class="f"><span>Contact</span><input name="cname" placeholder="Prénom Nom"></label><label class="f"><span>Email du contact</span><input name="cemail" type="email"></label></div>
      <div class="grid2"><label class="f"><span>Ticket envisagé (k€)</span><input name="ticket_k" type="number" min="0" step="10"></label><label class="f"><span>Introduit par</span><input name="intro" placeholder="Optionnel"></label></div>
      </div><div class="foot"><button type="button" class="btn ghost" data-close>Annuler</button><button class="btn primary">Ajouter</button></div></form>`,
    async (f) => {
      const d = formData(f);
      const inv = await api("POST", wsPath("crm/investors"), { name: d.name, kind: d.kind, stage: d.stage, ticket_k: d.ticket_k, intro: d.intro, insightsName: pre.insightsName || (f.dataset.ins === d.name ? d.name : ""), url: pre.url, contact: { name: d.cname, email: d.cemail } });
      modal.close(); toast("Ajouté au pipeline.");
      if (S.crm) S.crm.investors.push(inv);
      if ($("#pbody")) renderPipeline(); else if (pre.after) pre.after();
    });
    const inp = $("input[name=name]", modal), dl = $("#insList", modal), f = $("form", modal);
    inp.oninput = debounce(async () => {
      if (inp.value.length < 2) return;
      try { const r = await api("GET", wsPath("intel/search?q=" + encodeURIComponent(inp.value))); dl.innerHTML = r.map((x) => `<option value="${esc(x.name)}">${x.n12} deals sur 12 mois</option>`).join(""); if (r.some((x) => x.name === inp.value)) f.dataset.ins = inp.value; } catch (e) {}
    }, 220);
  }

  function parseCsv(text) {
    const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
    if (lines.length < 2) return [];
    const sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ";" : lines[0].includes("\t") ? "\t" : ",";
    const split = (l) => { const out = []; let cur = "", q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out.map((s) => s.trim()); };
    const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]/g, "");
    const MAP = { nom: "name", name: "name", fonds: "name", investisseur: "name", fund: "name", contact: "contact_name", contactname: "contact_name", prenomnom: "contact_name", email: "email", mail: "email", role: "role", poste: "role", linkedin: "linkedin", ticket: "ticket_k", ticketk: "ticket_k", montant: "ticket_k", notes: "notes", note: "notes", etape: "stage", stage: "stage", statut: "stage" };
    const head = split(lines[0]).map((h) => MAP[norm(h)] || null);
    const STAGE = Object.fromEntries(S.me.stages.map((s) => [norm(s.label), s.id]));
    return lines.slice(1).map((l) => { const c = split(l), o = {}; head.forEach((h, i) => h && (o[h] = c[i])); if (o.stage) o.stage = STAGE[norm(o.stage)] || o.stage; return o; }).filter((o) => o.name);
  }
  function importModal() {
    openModal(`<form><h2>Importer une liste</h2><p class="muted small">Collez un export CSV (Excel, Google Sheets, Notion, un autre CRM). La première ligne donne les colonnes : <code class="k">nom</code>, <code class="k">contact</code>, <code class="k">email</code>, <code class="k">ticket</code> (en k€), <code class="k">étape</code>, <code class="k">notes</code>. Les noms déjà présents sont ignorés.</p>
      <textarea name="csv" rows="9" placeholder="nom;contact;email;ticket&#10;Serena;Marie Durand;marie@serena.vc;500" style="font-family:var(--f-mono);font-size:12.5px"></textarea><p class="small muted" id="cnt"></p>
      <div class="foot"><button type="button" class="btn ghost" data-close>Annuler</button><button class="btn primary">Importer</button></div></form>`,
    async (f) => {
      const rows = parseCsv(f.csv.value);
      if (!rows.length) throw new Error("Aucune ligne reconnue. Vérifiez la ligne d'en-tête.");
      const r = await api("POST", wsPath("crm/import"), { rows });
      modal.close(); toast(`${r.added} ajouté${r.added > 1 ? "s" : ""}, ${r.skipped} ignoré${r.skipped > 1 ? "s" : ""}.`);
      VIEWS.pipeline();
    });
    $("textarea", modal).oninput = (e) => { const n = parseCsv(e.target.value).length; $("#cnt", modal).textContent = n ? `${n} ligne${n > 1 ? "s" : ""} reconnue${n > 1 ? "s" : ""}` : ""; };
  }

  /* ---------- Fiche investisseur ---------- */
  function closeDrawer() { drawer.hidden = true; scrim.hidden = true; if (hashParams().get("inv")) setHash({ inv: null }); }
  scrim.onclick = closeDrawer;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !drawer.hidden && !modal.open) closeDrawer(); });

  async function openInvestor(id) {
    if (!S.crm) await loadCrm();
    const i = S.crm.investors.find((x) => x.id === id);
    if (!i) return;
    setHash({ inv: id });
    drawer.hidden = false; scrim.hidden = false;
    const acts = S.crm.activities.filter((a) => a.investorId === id).sort((a, b) => b.at.localeCompare(a.at));
    const v = i.contact.email && S.crm.views[i.contact.email];
    const hasAccess = i.contact.email && S.crm.access.includes(i.contact.email);
    drawer.innerHTML = `<div class="row"><span class="label">${esc(KIND[i.kind])}</span><span class="grow"></span><button class="btn sm ghost" id="dx" aria-label="Fermer">Fermer</button></div>
      <form id="inv" class="stack" style="margin-top:6px">
        <input name="name" class="title" value="${esc(i.name)}" aria-label="Nom">
        <div class="grid3"><label class="f"><span>Étape</span><select name="stage">${S.me.stages.map((s) => `<option value="${s.id}" ${i.stage === s.id ? "selected" : ""}>${esc(s.label)}</option>`).join("")}</select></label>
          <label class="f"><span>Ticket (k€)</span><input name="ticket_k" type="number" min="0" step="10" value="${esc(i.ticket_k ?? "")}"></label>
          <label class="f"><span>Probabilité (%)</span><input name="probability" type="number" min="0" max="100" value="${esc(i.probability ?? "")}"></label></div>
        <div class="grid2"><label class="f"><span>Prochaine action</span><input name="nextStep" value="${esc(i.nextStep || "")}" placeholder="Ex. envoyer le BP"></label>
          <label class="f"><span>Échéance</span><input name="nextDate" type="date" value="${esc(i.nextDate || "")}"></label></div>
        <section><h3>Contact</h3><div class="grid2">
          <label class="f"><span>Nom</span><input name="c_name" value="${esc(i.contact.name || "")}"></label>
          <label class="f"><span>Rôle</span><input name="c_role" value="${esc(i.contact.role || "")}"></label>
          <label class="f"><span>Email</span><input name="c_email" type="email" value="${esc(i.contact.email || "")}"></label>
          <label class="f"><span>Téléphone</span><input name="c_phone" value="${esc(i.contact.phone || "")}"></label>
          <label class="f"><span>LinkedIn</span><input name="c_linkedin" type="url" value="${esc(i.contact.linkedin || "")}"></label>
          <label class="f"><span>Introduit par</span><input name="intro" value="${esc(i.intro || "")}"></label></div></section>
        <label class="f"><span>Type</span><select name="kind">${Object.entries(KIND).map(([k, l]) => `<option value="${k}" ${i.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
        ${i.stage === "perdu" ? `<label class="f"><span>Raison</span><input name="lostReason" value="${esc(i.lostReason || "")}"></label>` : ""}
        <label class="f"><span>Notes</span><textarea name="notes" rows="4">${esc(i.notes || "")}</textarea></label>
        <p class="small faint" id="saved">Enregistrement automatique.</p>
      </form>
      <section><h3>Data room</h3>
        ${i.contact.email ? (hasAccess ? `<div class="row wrap"><span class="pill ok">Accès ouvert</span>${v ? `<span class="small muted">${v.count} consultation${v.count > 1 ? "s" : ""}, dernière ${esc(ago(v.last))}</span>` : `<span class="small muted">Pas encore ouverte</span>`}</div>${v && Object.keys(v.docs).length ? `<p class="small muted" style="margin:6px 0 0">Lu : ${Object.entries(v.docs).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([d, n]) => esc(d) + (n > 1 ? ` (${n})` : "")).join(", ")}</p>` : ""}`
          : `<button class="btn sm" id="grant">Donner accès à la data room</button>`) : `<p class="small muted">Ajoutez l'email du contact pour lui ouvrir la data room.</p>`}
      </section>
      <section><h3>Historique</h3>
        <form id="act" class="stack" style="margin-bottom:10px"><div class="row"><select name="type" style="width:auto"><option value="note">Note</option><option value="call">Appel</option><option value="meeting">Rendez-vous</option><option value="email">Email</option></select><input name="at" type="date" value="${today()}" style="width:auto"></div>
          <textarea name="text" rows="2" placeholder="Ce qui s'est dit, ce qui a été promis" style="min-height:0"></textarea><div><button class="btn sm primary">Ajouter</button></div></form>
        <ul class="tl">${acts.map((a) => `<li class="t-${esc(a.type)}"><div class="w"><b>${esc({ note: "Note", call: "Appel", meeting: "Rendez-vous", email: "Email", stage: "Étape", dataroom: "Data room", report: "Reporting" }[a.type] || a.type)}</b>${esc(date(a.at))}${a.by && a.by !== "system" && a.by !== S.me.email ? " · " + esc(a.by) : ""}</div><div class="pre">${esc(a.text)}</div></li>`).join("") || `<li class="muted small">Rien pour l'instant.</li>`}</ul>
      </section>
      <section><h3>Base Insights</h3><div id="ins"><button class="btn sm" id="insb">Voir la thèse et les derniers deals</button></div></section>
      <section class="row"><span class="grow"></span><button class="btn sm danger" id="del">Supprimer du pipeline</button></section>`;
    $("#dx").onclick = closeDrawer;
    const f = $("#inv");
    const save = debounce(async () => {
      const d = formData(f);
      try {
        const u = await api("PATCH", wsPath("crm/investors/" + id), { name: d.name, stage: d.stage, ticket_k: d.ticket_k, probability: d.probability === "" ? null : d.probability, nextStep: d.nextStep, nextDate: d.nextDate, kind: d.kind, intro: d.intro, notes: d.notes, lostReason: d.lostReason, contact: { name: d.c_name, role: d.c_role, email: d.c_email, phone: d.c_phone, linkedin: d.c_linkedin } });
        const stageChanged = u.stage !== i.stage;
        Object.assign(i, u); $("#saved").textContent = "Enregistré " + new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
        if ($("#pbody")) renderPipeline();
        if (stageChanged) { await loadCrm(); openInvestor(id); }
      } catch (e) { $("#saved").textContent = e.message; $("#saved").className = "small late"; }
    }, 600);
    f.oninput = save; f.onchange = save;
    f.stage.onchange = () => { f.probability.value = ""; save(); };
    $("#act").onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const d = formData(e.target); const a = await api("POST", wsPath("crm/activities"), { investorId: id, ...d }); S.crm.activities.push(a); openInvestor(id); }); };
    $("#del").onclick = () => { if (!confirm(`Supprimer ${i.name} et son historique ?`)) return; busy(null, async () => { await api("DELETE", wsPath("crm/investors/" + id)); S.crm.investors = S.crm.investors.filter((x) => x.id !== id); closeDrawer(); if ($("#pbody")) renderPipeline(); }); };
    const g = $("#grant");
    if (g) g.onclick = () => busy(g, async () => { const r = await api("POST", wsPath("dataroom/access"), { email: i.contact.email }); await loadCrm(); openInvestor(id); afterLink(r, i.contact.email, "Accès à la data room ouvert"); });
    $("#insb").onclick = (e) => busy(e.target, async () => {
      try {
        const r = await api("GET", wsPath("intel/investor?name=" + encodeURIComponent(i.insightsName || i.name)));
        $("#ins").innerHTML = intelHtml(r);
      } catch (err) { $("#ins").innerHTML = `<p class="small muted">${esc(err.status === 404 ? "Cet investisseur n'apparaît pas dans les tours suivis par Insights." : err.message)}</p>`; }
    });
  }
  function intelHtml(r) {
    const th = r.thesis && r.thesis.observed;
    return `<div class="stack">
      <div class="row wrap"><span class="serif" style="font-size:24px">${esc(r.name)}</span><span class="pill">${esc(r.type)}</span>${r.ticket_eur_m ? `<span class="pill">Ticket ${esc(r.ticket_eur_m)} M€</span>` : ""}</div>
      <p class="small" style="margin:0">${esc(r.deals_tracked)} tours suivis, dont ${esc(r.deals_last_12m)} sur 12 mois.${th && th.median_round_eur_m ? ` Tour médian : ${esc(dec(th.median_round_eur_m))} M€.` : ""}</p>
      ${th ? `<p class="small muted" style="margin:0">Stades : ${th.main_stages.map((s) => esc(s.name) + " " + s.share_pct + " %").join(", ")}. Secteurs : ${th.main_sectors.slice(0, 4).map((s) => esc(s.name) + " " + s.share_pct + " %").join(", ")}.</p>` : ""}
      ${r.focus ? `<p class="small" style="margin:0">Focus déclaré : ${esc(r.focus)}</p>` : ""}
      ${r.deploying_funds.length ? `<p class="small" style="margin:0">Fonds en déploiement : ${r.deploying_funds.map((v) => esc(v.name) + (v.size ? " (" + esc(v.size) + ")" : "")).join(", ")}</p>` : ""}
      <table class="t small"><thead><tr><th>Derniers deals</th><th>Stade</th><th>M€</th></tr></thead><tbody>${r.recent_deals.map((d) => `<tr><td>${esc(d.company)} <span class="faint">${esc(L.ym(d.date))}</span></td><td>${esc(d.stage || "")}</td><td class="num">${esc(dec(d.amount_eur_m))}</td></tr>`).join("")}</tbody></table>
      ${r.coinvestors.length ? `<p class="small muted" style="margin:0">Co-investit souvent avec ${r.coinvestors.slice(0, 6).map((c) => esc(c.name)).join(", ")}.</p>` : ""}</div>`;
  }

  /* ---------- Suggestions ---------- */
  async function suggestView() {
    if (!S.crm) await loadCrm();
    const m = S.ws, P = (m.deck && m.deck.profile) || null;
    S.sf = S.sf || { cat: "all", q: "", n: 40 };
    const head = `<div class="vhead"><div><p class="label red">Base Insights French Tech</p><h1 style="margin-top:8px">Votre listing d'investisseurs</h1>
      <p class="sub">${m.sector ? esc([m.sector, ...((P && P.other_sectors) || [])].join(", ")) : "Secteur à préciser"}${m.stage ? " · " + esc(m.stage) : ""}${m.amount_m ? ` · ${esc(dec(m.amount_m))} M€` : ""}</p></div><span class="grow"></span><button class="btn" id="pedit">Modifier le profil</button></div>`;
    const deckBlock = `<div class="cols2" style="margin-bottom:26px"><div class="card">${P ? `<div class="row"><h3 style="margin:0" class="grow">Ce que dit votre deck</h3><span class="small faint">${esc(m.deck.fileName || "")}${m.deck.at ? " · " + esc(ago(m.deck.at)) : ""}</span></div>${fiche(P, m.deck)}` : `<h3>Partez de votre deck</h3><p class="muted" style="margin-top:0">On y lit le secteur, le tour, le montant, la traction, la région et les investisseurs déjà au capital, pour un listing plus complet et mieux classé.</p>`}</div>
      <div class="card"><h3>${P ? "Analyser une autre version" : "Déposer le deck"}</h3><div id="sdrop"></div><p class="small faint" style="margin:10px 0 0">Le PDF est lu dans votre navigateur. Le texte et les images des 16 premières pages sont envoyés au modèle d'analyse, puis ne sont pas conservés : seul le profil extrait est gardé.</p></div></div>`;
    if (!m.sector || !m.stage) {
      view.innerHTML = head + deckBlock + `<div class="card empty"><h3 style="margin-bottom:8px">Indiquez votre secteur et votre tour</h3><p>Déposez votre deck ou complétez le profil à la main.</p><button class="btn primary" id="pedit2">Compléter le profil</button></div>`;
      $("#pedit").onclick = deckEditModal; $("#pedit2").onclick = deckEditModal;
      deckDrop($("#sdrop"), wsPath("deck"), applyDeck);
      return;
    }
    if (!S.sug) { view.innerHTML = head + `<p class="muted">Construction du listing…</p>`; S.sug = await api("GET", wsPath("intel/suggest")); }
    const s = S.sug, c = s.comps;
    const inPipe = (n) => S.crm.investors.some((x) => x.insightsName === n || x.name.toLowerCase() === n.toLowerCase());
    const chips = [["all", "Tous", s.funds.length], ...Object.entries(s.cats).filter(([k]) => s.counts[k]).map(([k, l]) => [k, l, s.counts[k]])];
    view.innerHTML = head + deckBlock + `<div class="cols2"><div class="card"><div class="row wrap"><h3 class="grow" style="margin:0">${s.funds.length} investisseurs pour vous</h3><button class="btn sm" id="bulk">Ajouter les 20 premiers</button></div>
        <p class="small muted" style="margin:6px 0 10px">Fonds actifs en France sur vos secteurs, fonds en déploiement, thèses compatibles, business angels du secteur et fonds internationaux. Classés sur 100 selon le secteur, le stade, le rythme d'investissement, le ticket et le fonds en cours.</p>
        <div class="row wrap" style="gap:6px;margin-bottom:10px">${chips.map(([k, l, n]) => `<button class="btn sm ${S.sf.cat === k ? "primary" : ""}" data-cat="${k}">${esc(l)} <span class="faint">${n}</span></button>`).join("")}</div>
        <input type="search" id="fq" placeholder="Filtrer par nom, thèse, mot-clé" value="${esc(S.sf.q)}"><div id="funds"></div><div id="more" style="margin-top:12px"></div></div>
      <div class="stack">
        <div class="card"><h3>Tours comparables</h3>${c.count ? `<p style="margin:0">${c.count} tours ${esc(m.stage)} en ${esc(m.sector)} sur 24 mois. Montant médian <strong class="num">${esc(dec(c.median_eur_m))} M€</strong>${c.p25 != null ? `, la moitié entre ${esc(dec(c.p25))} et ${esc(dec(c.p75))} M€` : ""}.</p>
          <table class="t small" style="margin-top:8px"><tbody>${c.recent.map((d) => `<tr><td>${esc(d.company)}<div class="faint">${esc(d.investors.join(", "))}</div></td><td class="num" style="white-space:nowrap">${esc(dec(d.amount_eur_m))} M€</td><td class="faint" style="white-space:nowrap">${esc(L.ym(d.date))}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">Pas assez de tours comparables.</p>`}</div>
        <div class="card"><h3>Aides non dilutives</h3><p class="small muted" style="margin:0 0 6px">${s.aides.length} dispositifs compatibles avec votre stade, vos secteurs${P && P.region ? " et votre région" : ""}.</p><div id="aides"></div></div>
      </div></div>`;
    $("#pedit").onclick = deckEditModal;
    deckDrop($("#sdrop"), wsPath("deck"), applyDeck);
    $$("[data-cat]").forEach((b) => (b.onclick = () => { S.sf.cat = b.dataset.cat; S.sf.n = 40; suggestView(); }));
    const visible = () => { const q = S.sf.q.toLowerCase(); return s.funds.filter((f) => (S.sf.cat === "all" || f.cat === S.sf.cat) && (!q || [f.name, f.thesis, f.reasons.join(" "), f.type].join(" ").toLowerCase().includes(q))); };
    const drawFunds = () => {
      const list = visible();
      $("#funds").innerHTML = list.slice(0, S.sf.n).map((f) => `<div class="fund"><div class="score ${f.score >= 70 ? "hi" : ""}">${f.score}<small>/100</small></div>
        <div><div class="row wrap" style="gap:8px"><span class="nm">${esc(f.name)}</span><span class="pill">${esc(f.catLabel)}</span>${f.existing ? `<span class="pill ok">Déjà au capital</span>` : ""}</div>
        <div class="small muted" style="margin-top:2px">${[f.type, f.stages, f.ticket_eur_m ? "ticket " + f.ticket_eur_m + (/M|€|\$/.test(f.ticket_eur_m) ? "" : " M€") : "", f.size ? "fonds " + f.size : "", f.country && f.cat !== "vc" ? f.country : ""].filter(Boolean).map(esc).join(" · ")}</div>
        <ul class="why">${f.reasons.slice(0, 5).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>${f.thesis ? `<p class="small" style="margin:6px 0 0"><span class="label" style="font-size:10px">Thèse</span> ${esc(f.thesis)}</p>` : ""}${f.team && f.team.length ? `<p class="small muted" style="margin:3px 0 0">Équipe : ${esc(f.team.join(", "))}</p>` : ""}${f.examples.length ? `<div class="small faint" style="margin-top:4px">${esc(f.examples.join(" · "))}</div>` : ""}</div>
        <div class="stack" style="text-align:right">${inPipe(f.name) ? `<span class="pill ok">Dans le pipeline</span>` : `<button class="btn sm primary" data-add="${esc(f.name)}">Ajouter</button>`}${f.cat !== "eu" ? `<button class="btn sm ghost" data-fiche="${esc(f.insightsName)}">Fiche</button>` : ""}</div></div>`).join("") || `<p class="empty">Aucun investisseur pour ce filtre.</p>`;
      $("#more").innerHTML = list.length > S.sf.n ? `<button class="btn" id="morebtn">Afficher ${Math.min(40, list.length - S.sf.n)} de plus (${list.length - S.sf.n} restants)</button>` : "";
      if ($("#morebtn")) $("#morebtn").onclick = () => { S.sf.n += 40; drawFunds(); };
      $$("[data-add]").forEach((b) => (b.onclick = () => busy(b, async () => { const f = s.funds.find((x) => x.name === b.dataset.add); await addFund(f); toast(`${f.name} ajouté en « À contacter ».`); drawFunds(); })));
      $$("[data-fiche]").forEach((b) => (b.onclick = () => busy(b, async () => { const r = await api("GET", wsPath("intel/investor?name=" + encodeURIComponent(b.dataset.fiche))); openModal(`<div class="mb">${intelHtml(r)}<div class="foot"><button class="btn" data-close>Fermer</button></div></div>`); })));
    };
    const addFund = async (f) => { const inv = await api("POST", wsPath("crm/investors"), { name: f.name, insightsName: f.insightsName, kind: f.cat === "angel" ? "angel" : f.cat === "corporate" ? "corporate" : "fonds", notes: [f.thesis ? "Thèse : " + f.thesis : "", f.team && f.team.length ? "Équipe : " + f.team.join(", ") : "", "Pourquoi : " + f.reasons.slice(0, 3).join(" ; ")].filter(Boolean).join("\n") }); S.crm.investors.push(inv); };
    $("#fq").oninput = debounce((e) => { S.sf.q = e.target.value; S.sf.n = 40; drawFunds(); }, 150);
    $("#bulk").onclick = (e) => {
      const todo = visible().filter((f) => !inPipe(f.name) && !f.existing).slice(0, 20);
      if (!todo.length) return toast("Les 20 premiers sont déjà dans votre pipeline.");
      if (!confirm(`Ajouter ${todo.length} investisseurs au pipeline, en « À contacter » ?`)) return;
      busy(e.target, async () => { for (const f of todo) { try { await addFund(f); } catch (err) {} } toast(`${todo.length} investisseurs ajoutés.`); drawFunds(); });
    };
    drawFunds();
    const drawAides = () => {
      $("#aides").innerHTML = s.aides.map((a) => `<div class="fund" style="grid-template-columns:1fr auto"><div><span class="nm" style="font-size:18px">${esc(a.name)}</span><div class="small muted">${esc(a.operator || "")} · ${esc(a.category)} · ${esc(a.amount || "")}${a.delay ? " · délai " + esc(a.delay) : ""}${a.zone && !/France|Europe/.test(a.zone) ? " · " + esc(a.zone) : ""}</div>${a.url && /^https?:/.test(a.url) ? `<a class="small" href="${esc(a.url)}" target="_blank" rel="noopener">Source officielle</a>` : ""}</div>
        <div>${inPipe(a.name) ? `<span class="pill ok">Suivie</span>` : `<button class="btn sm" data-aide="${esc(a.id)}">Suivre</button>`}</div></div>`).join("") || `<p class="empty">Aucune aide trouvée.</p>`;
      $$("[data-aide]").forEach((b) => (b.onclick = () => busy(b, async () => { const a = s.aides.find((x) => x.id === b.dataset.aide); const inv = await api("POST", wsPath("crm/investors"), { name: a.name, kind: "aide", url: a.url, ticket_k: a.max_eur ? Math.round(a.max_eur / 1000) : null, notes: [a.operator, a.amount, a.eligibility].filter(Boolean).join("\n") }); S.crm.investors.push(inv); toast("Aide ajoutée au pipeline."); drawAides(); })));
    };
    drawAides();
  }
  async function applyDeck(r) {
    const P = r.profile;
    S.ws = await api("PATCH", wsPath(), { ...(P.sector ? { sector: P.sector } : {}), ...(P.stage ? { stage: P.stage } : {}), ...(P.amount_eur_m != null ? { amount_m: P.amount_eur_m } : {}), ...(P.one_liner ? { pitch: P.one_liner } : {}) });
    S.sug = null; toast("Profil mis à jour depuis le deck. Listing recalculé.");
    suggestView();
  }

  /* ---------- Reporting ---------- */
  async function reportsView() {
    S.reps = await api("GET", wsPath("reports"));
    const yms = Object.keys(S.reps.months).sort().reverse();
    const cur = new Date().toISOString().slice(0, 7);
    if (!S.ym || !S.reps.months[S.ym]) S.ym = yms.find((y) => y < cur) || yms[0];
    renderReport();
  }
  function renderReport() {
    const R = S.reps, ym = S.ym, r = R.months[ym];
    const status = (x) => (x.sentAt ? `<span class="dot" style="color:var(--ok)"></span>` : x.updated ? `<span class="dot" style="color:var(--accent)"></span>` : "");
    const st = R.stripe;
    view.innerHTML = `<div class="vhead"><div><p class="label red">Investisseurs et actionnaires</p><h1 style="margin-top:8px">Reporting mensuel</h1></div><span class="grow"></span><button class="btn" id="kcfg">Indicateurs</button><button class="btn" id="prev">${S.preview ? "Modifier" : "Aperçu"}</button></div>
      <div class="months">${Object.keys(R.months).sort().reverse().map((y) => `<button class="${y === ym ? "on" : ""}" data-ym="${y}">${status(R.months[y])} ${esc(R.months[y].label)}</button>`).join("")}</div>
      ${st && st.error ? `<p class="pill warn" style="margin-bottom:12px">Stripe : ${esc(st.error)}</p>` : ""}
      <div id="rbody"></div>`;
    $$("[data-ym]").forEach((b) => (b.onclick = () => { S.ym = b.dataset.ym; renderReport(); }));
    $("#prev").onclick = () => { S.preview = !S.preview; renderReport(); };
    $("#kcfg").onclick = kpiModal;
    const body = $("#rbody");
    if (S.preview) {
      body.innerHTML = `<div class="card"><p class="label red">Ce que reçoivent vos investisseurs</p><h2 style="font-size:clamp(32px,4vw,48px);margin:8px 0 22px">${esc(R.name)}, ${esc(r.label)}</h2>${L.report({ ...r, kpis: R.kpis, previous: (R.months[prevYm(ym)] || {}).values || {}, series: null })}</div>`;
      return;
    }
    const sent = r.recipients ? Object.entries(r.recipients) : [];
    body.innerHTML = `<form id="rf" class="stack">
      <div class="kgrid">${R.kpis.map((k) => { const auto = r.auto && r.auto[k.id]; const manual = auto ? "" : r.values[k.id] ?? ""; return `<div class="kin"><label>${esc(k.label)}${k.unit ? ` <span class="faint">${esc(k.unit)}</span>` : ""}${k.source === "stripe" && st ? `<span class="pill signal" style="margin-left:auto">Stripe</span>` : ""}</label><input type="number" step="any" name="k_${esc(k.id)}" value="${esc(manual)}" placeholder="${auto ? esc(r.values[k.id]) + " (auto)" : ""}"></div>`; }).join("")}
        <div class="kin"><label>Runway <span class="faint">mois</span></label><div class="calc num">${r.values.runway != null ? esc(String(r.values.runway).replace(".", ",")) : "—"}</div><div class="small faint">trésorerie ÷ burn</div></div></div>
      <div class="grid2"><label class="f"><span>Faits marquants</span><textarea name="highlights" rows="6" placeholder="Signatures, recrutements, lancements">${esc(r.highlights || "")}</textarea></label>
        <label class="f"><span>Difficultés</span><textarea name="lowlights" rows="6" placeholder="Ce qui a moins bien marché, et ce que vous faites">${esc(r.lowlights || "")}</textarea></label></div>
      <div class="grid2"><label class="f"><span>Ce dont nous avons besoin</span><textarea name="asks" rows="4" placeholder="Intros, recrutements, conseils">${esc(r.asks || "")}</textarea></label>
        <label class="f"><span>Notes</span><textarea name="notes" rows="4">${esc(r.notes || "")}</textarea></label></div>
      <label class="row small"><input type="checkbox" name="published" ${r.published || r.sentAt ? "checked" : ""} style="width:auto"> Afficher ce reporting dans la data room</label>
      <div class="row wrap"><button class="btn primary">Enregistrer</button><button type="button" class="btn" id="send">Envoyer aux investisseurs</button><button type="button" class="btn" id="share">${r.shareEnabled ? "Lien public : actif" : "Créer un lien public"}</button>
        <span class="grow"></span>${r.updated ? `<span class="small faint">Modifié ${esc(ago(r.updated))}</span>` : ""}</div>
      <div id="shareBox"></div>
      ${sent.length ? `<div class="card"><h3>Envoyé ${esc(ago(r.sentAt))}</h3><table class="t small"><tbody>${sent.map(([e, x]) => `<tr><td>${esc(e)}</td><td>${x.openedAt ? `<span class="pill ok">Ouvert ${esc(ago(x.openedAt))}</span>` : `<span class="pill">Pas encore ouvert</span>`}</td></tr>`).join("")}</tbody></table></div>` : ""}
      <div class="kpis">${R.kpis.map((k) => { const pts = Object.keys(R.months).sort().map((y) => [y, R.months[y].values[k.id]]).filter((p) => p[1] != null); return pts.length > 1 ? `<div class="kpi"><div class="label">${esc(k.label)}</div><div class="kspark">${spark(pts)}</div></div>` : ""; }).join("")}</div>
    </form>`;
    const f = $("#rf");
    const collect = () => { const d = formData(f); const values = {}; R.kpis.forEach((k) => { if (d["k_" + k.id] !== "" && d["k_" + k.id] != null) values[k.id] = d["k_" + k.id]; }); return { values, highlights: d.highlights, lowlights: d.lowlights, asks: d.asks, notes: d.notes, published: !!d.published }; };
    const saveNow = async () => { await api("PUT", wsPath("reports/" + ym), collect()); };
    f.onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await saveNow(); toast("Reporting enregistré."); await reportsView(); }); };
    $("#share").onclick = (e) => busy(e.target, async () => {
      await saveNow();
      const res = await api("POST", wsPath(`reports/${ym}/share`), { enabled: !R.months[ym].shareEnabled });
      await reportsView();
      if (res.url) $("#shareBox").innerHTML = `<div class="card row wrap"><code class="k grow">${esc(res.url)}</code><button type="button" class="btn sm" id="cp">Copier</button><button type="button" class="btn sm danger" id="off">Désactiver</button></div>`;
      if (res.url) { $("#cp").onclick = () => navigator.clipboard.writeText(res.url).then(() => toast("Lien copié.")); $("#off").onclick = () => $("#share").click(); }
    });
    $("#send").onclick = (e) => busy(e.target, async () => { await saveNow(); await sendModal(ym); });
  }
  const prevYm = (ym) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); };
  async function sendModal(ym) {
    if (!S.crm) await loadCrm();
    const withMail = S.crm.investors.filter((i) => i.contact.email && i.stage !== "perdu");
    const def = (i) => ["signe", "term_sheet", "dd"].includes(i.stage);
    openModal(`<form><h2>Envoyer le reporting de ${esc(S.reps.months[ym].label)}</h2>
      <p class="small muted">${S.me.mail ? "Chaque destinataire reçoit un lien personnel : vous verrez qui l'a ouvert. Les réponses arrivent sur votre email." : "L'envoi par email n'est pas encore activé : vous obtiendrez un lien personnel par destinataire, à transmettre vous-même. Vous verrez qui l'a ouvert."}</p>
      <div style="max-height:44vh;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 10px;margin:10px 0">
        ${withMail.length ? withMail.map((i) => `<label class="row" style="padding:5px 0"><input type="checkbox" name="to" value="${esc(i.contact.email)}" ${def(i) ? "checked" : ""} style="width:auto"><span class="grow">${esc(i.name)} <span class="faint small">${esc(i.contact.email)}</span></span><span class="small muted">${esc(stageLabel(i.stage))}</span></label>`).join("") : `<p class="small muted">Aucun contact avec email dans le pipeline.</p>`}
      </div>
      <label class="f"><span>Autres destinataires (actionnaires, board), séparés par des virgules</span><input name="extra" placeholder="associe@fonds.vc, angel@gmail.com"></label>
      <div class="foot"><button type="button" class="btn ghost" data-close>Annuler</button><button class="btn primary">${S.me.mail ? "Envoyer" : "Créer les liens"}</button></div></form>`,
    async (f) => {
      const emails = [...$$("input[name=to]:checked", f).map((x) => x.value), ...f.extra.value.split(/[,;\s]+/).filter(Boolean)];
      if (!emails.length) throw new Error("Choisissez au moins un destinataire.");
      if (S.me.mail && !confirm(`Envoyer le reporting à ${emails.length} destinataire${emails.length > 1 ? "s" : ""} ?`)) return;
      const r = await api("POST", wsPath(`reports/${ym}/send`), { emails });
      modal.close();
      await reportsView();
      if (r.links && r.links.length) {
        openModal(`<div class="mb"><h2>Liens personnels prêts</h2><p>L'envoi par email n'est pas encore activé. Copiez le lien de chaque destinataire : vous verrez quand il l'ouvre.</p>
          ${r.links.map((x, n) => `<div class="label" style="margin-top:12px">${esc(x.email)}</div><div class="copybox"><code>${esc(x.url)}</code><button class="btn sm" data-cp="${n}">Copier</button></div>`).join("")}
          <div class="foot"><button class="btn" data-close>Fermer</button></div></div>`);
        $$("[data-cp]", modal).forEach((b) => (b.onclick = () => navigator.clipboard.writeText(r.links[+b.dataset.cp].url).then(() => toast("Lien copié."))));
      } else toast(`Envoyé à ${r.sent} destinataire${r.sent > 1 ? "s" : ""}.` + (r.errors.length ? ` ${r.errors.length} échec(s).` : ""), !!r.errors.length);
    });
  }
  function kpiModal() {
    const ks = S.reps.kpis.map((k) => ({ ...k }));
    const draw = () => {
      openModal(`<form><h2>Indicateurs du reporting</h2><p class="small muted">MRR, chiffre d'affaires et clients se remplissent depuis Stripe quand il est connecté.</p>
        <div class="stack" id="kl">${ks.map((k, n) => `<div class="row"><input name="l${n}" value="${esc(k.label)}" class="grow" aria-label="Nom"><input name="u${n}" value="${esc(k.unit)}" style="width:90px" placeholder="unité" aria-label="Unité"><button type="button" class="btn sm ghost" data-rm="${n}" aria-label="Retirer">Retirer</button></div>`).join("")}</div>
        <button type="button" class="btn sm" id="kadd" style="margin-top:10px">Ajouter un indicateur</button>
        <div class="foot"><button type="button" class="btn ghost" data-close>Annuler</button><button class="btn primary">Enregistrer</button></div></form>`,
      async (f) => {
        ks.forEach((k, n) => { k.label = f["l" + n].value; k.unit = f["u" + n].value; });
        S.reps.kpis = (await api("PUT", wsPath("reports/kpis"), { kpis: ks })).kpis;
        modal.close(); reportsView();
      });
      const sync = () => ks.forEach((k, n) => { const f = $("form", modal); if (f["l" + n]) { k.label = f["l" + n].value; k.unit = f["u" + n].value; } });
      $$("[data-rm]", modal).forEach((b) => (b.onclick = () => { sync(); ks.splice(+b.dataset.rm, 1); draw(); }));
      $("#kadd", modal).onclick = () => { sync(); ks.push({ id: "", label: "", unit: "" }); draw(); };
    };
    draw();
  }

  /* ---------- Data room ---------- */
  async function dataroomView() {
    if (!S.crm) await loadCrm();
    S.dr = await api("GET", wsPath("dataroom"));
    const d = S.dr, src = d.sources, g = S.ws.integrations;
    const active = d.access.filter((a) => !a.revoked);
    const nameOf = (e) => (S.crm.investors.find((i) => i.contact.email === e) || {}).name || "";
    const srcRow = (k, label, on, info) => `<div class="src"><div><strong>${label}</strong> ${on ? (src[k] && src[k].error ? `<span class="pill warn">Erreur</span>` : `<span class="pill ok">Connecté</span>`) : `<span class="pill">Non connecté</span>`}
        <div class="small muted">${on ? (src[k] ? (src[k].error ? esc(src[k].error) : esc(info(src[k])) + " · synchronisé " + esc(ago(src[k].at))) : "Première synchronisation en attente") : "À connecter dans les réglages"}</div></div>
        <div>${on ? `<button class="btn sm" data-sync="${k}">Synchroniser</button>` : `<button class="btn sm" data-go="settings">Connecter</button>`}</div></div>`;
    view.innerHTML = `<div class="vhead"><div><p class="label red">Accès investisseurs</p><h1 style="margin-top:8px">Data room</h1><div class="row wrap" style="margin-top:12px"><code class="k">${esc(d.url)}</code><button class="btn sm" id="cp">Copier le lien</button><a class="btn sm" target="_blank" rel="noopener" href="/dr/${esc(d.slug)}?preview=${esc(S.ws.id)}">Voir comme un investisseur</a></div></div></div>
      <div class="cols2"><div class="stack">
        ${d.requests && d.requests.length ? `<div class="card accent"><h3>Demandes d'accès</h3>${d.requests.map((r) => `<div class="row" style="padding:6px 0"><span class="grow">${esc(r.email)} <span class="small faint">${esc(ago(r.at))}</span></span><button class="btn sm primary" data-ok="${esc(r.email)}">Accepter</button><button class="btn sm ghost" data-no="${esc(r.email)}">Ignorer</button></div>`).join("")}</div>` : ""}
        <div class="card"><h3>Qui a accès</h3>
          <form id="acc" class="row" style="margin-bottom:10px"><input name="email" type="email" required placeholder="email de l'investisseur" list="crmMails"><datalist id="crmMails">${S.crm.investors.filter((i) => i.contact.email).map((i) => `<option value="${esc(i.contact.email)}">${esc(i.name)}</option>`).join("")}</datalist><button class="btn primary">Inviter</button></form>
          ${active.length ? `<table class="t"><thead><tr><th>Investisseur</th><th>Consultations</th><th></th></tr></thead><tbody>${active.map((a) => { const v = d.views[a.email]; return `<tr><td>${esc(nameOf(a.email) || a.email)}${nameOf(a.email) ? `<div class="small faint">${esc(a.email)}</div>` : ""}</td><td class="small">${v ? `${v.count} · ${esc(ago(v.last))}${Object.keys(v.docs).length ? `<div class="faint">${Object.keys(v.docs).slice(0, 3).map(esc).join(", ")}</div>` : ""}` : `<span class="faint">jamais ouverte</span>`}</td><td style="text-align:right"><button class="btn sm ghost danger" data-rev="${esc(a.email)}">Retirer</button></td></tr>`; }).join("")}</tbody></table>` : `<p class="small muted">Personne pour l'instant. Invitez un investisseur : il reçoit un lien personnel, et vous voyez ce qu'il consulte.</p>`}
        </div>
        <div class="card"><h3>Activité récente</h3>${d.recent.length ? `<table class="t small"><tbody>${d.recent.slice(0, 25).map((v) => `<tr><td>${esc(nameOf(v.email) || v.email)}</td><td>${esc(v.what === "room" ? "a ouvert la data room" : "a lu « " + v.label + " »")}</td><td class="faint" style="white-space:nowrap">${esc(ago(v.at))}</td></tr>`).join("")}</tbody></table>` : `<p class="small muted">Aucune consultation.</p>`}</div>
      </div><div class="stack">
        <form class="card stack" id="cfg"><h3>Contenu</h3>
          <label class="f"><span>Titre</span><input name="title" value="${esc(d.title)}"></label>
          <label class="f"><span>Mot d'accueil</span><textarea name="intro" rows="4" placeholder="Ce que l'investisseur trouve ici, où vous en êtes de la levée">${esc(d.intro)}</textarea></label>
          <div class="small">${[["metrics", "Métriques (Stripe et KPIs du reporting)"], ["reports", "Reportings publiés"], ["drive", "Dossier Google Drive"], ["notion", "Pages Notion"], ["files", "Fichiers importés ici"]].map(([k, l]) => `<label class="row" style="padding:3px 0"><input type="checkbox" name="s_${k}" ${d.sections[k] ? "checked" : ""} style="width:auto">${l}</label>`).join("")}
            <label class="row" style="padding:3px 0;margin-top:6px"><input type="checkbox" name="requestAccess" ${d.requestAccess ? "checked" : ""} style="width:auto">Permettre de demander l'accès depuis le lien</label></div>
          <div><button class="btn primary">Enregistrer</button></div></form>
        <div class="card"><h3>Sources synchronisées</h3>
          ${srcRow("drive", "Google Drive", !!g.drive, (s) => `${s.count} fichiers`)}
          ${srcRow("notion", "Notion", g.notion, (s) => `${s.count} pages`)}
          ${srcRow("stripe", "Stripe", g.stripe, () => "MRR, clients, encaissements")}
          <p class="small faint" style="margin:8px 0 0">Mise à jour à chaque visite d'un investisseur (au plus toutes les 10 minutes) et chaque nuit.</p></div>
        <div class="card"><h3>Fichiers importés</h3>
          ${(d.files || []).map((f) => `<div class="row" style="padding:5px 0;border-bottom:1px solid var(--line)"><span class="grow">${esc(f.name)} <span class="small faint">${esc(f.section)}</span></span><button class="btn sm ghost danger" data-fdel="${esc(f.id)}">Retirer</button></div>`).join("") || `<p class="small muted">Aucun fichier. Pour les gros documents, préférez le dossier Drive.</p>`}
          <form id="up" class="row wrap" style="margin-top:10px"><input type="file" name="file" required style="max-width:220px"><input name="section" placeholder="Rubrique (ex. Juridique)" style="max-width:180px"><button class="btn">Importer</button></form><p class="small faint" style="margin:6px 0 0">4 Mo maximum par fichier.</p></div>
      </div></div>`;
    $$("[data-go]", view).forEach((b) => (b.onclick = () => go(b.dataset.go)));
    $("#cp").onclick = () => navigator.clipboard.writeText(d.url).then(() => toast("Lien copié."));
    const grant = (email, btn) => busy(btn, async () => { const r = await api("POST", wsPath("dataroom/access"), { email }); S.crm = null; await dataroomView(); afterLink(r, email, "Accès à la data room ouvert"); });
    $("#acc").onsubmit = (e) => { e.preventDefault(); grant(e.target.email.value, e.submitter); };
    $$("[data-ok]").forEach((b) => (b.onclick = () => grant(b.dataset.ok, b)));
    $$("[data-no]").forEach((b) => (b.onclick = () => busy(b, async () => { await api("DELETE", wsPath("dataroom/requests/" + encodeURIComponent(b.dataset.no))); dataroomView(); })));
    $$("[data-rev]").forEach((b) => (b.onclick = () => { if (!confirm(`Retirer l'accès de ${b.dataset.rev} ? Il ne pourra plus ouvrir la data room.`)) return; busy(b, async () => { await api("DELETE", wsPath("dataroom/access/" + encodeURIComponent(b.dataset.rev))); dataroomView(); }); }));
    $$("[data-sync]").forEach((b) => (b.onclick = () => busy(b, async () => { const r = await api("POST", wsPath("sync"), { only: b.dataset.sync }); const e = r[b.dataset.sync] && r[b.dataset.sync].error; toast(e ? e : "Synchronisé.", !!e); dataroomView(); })));
    $$("[data-fdel]").forEach((b) => (b.onclick = () => busy(b, async () => { await api("DELETE", wsPath("dataroom/files/" + b.dataset.fdel)); dataroomView(); })));
    $("#cfg").onsubmit = (e) => { e.preventDefault(); const x = formData(e.target); busy(e.submitter, async () => { await api("PATCH", wsPath("dataroom"), { title: x.title, intro: x.intro, requestAccess: !!x.requestAccess, sections: Object.fromEntries(["metrics", "reports", "drive", "notion", "files"].map((k) => [k, !!x["s_" + k]])) }); toast("Enregistré."); }); };
    $("#up").onsubmit = (e) => {
      e.preventDefault();
      const file = e.target.file.files[0]; if (!file) return;
      if (file.size > 4.2e6) return toast("Fichier trop lourd (4 Mo maximum). Passez par le dossier Google Drive.", true);
      busy(e.submitter, async () => {
        const data = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = ko; r.readAsDataURL(file); });
        await api("POST", wsPath("dataroom/files"), { name: file.name, mime: file.type, section: e.target.section.value, data });
        toast("Fichier ajouté."); dataroomView();
      });
    };
  }

  /* ---------- Réglages ---------- */
  async function settingsView() {
    S.ws = await api("GET", wsPath());
    const m = S.ws, g = m.integrations, me = m.members.find((x) => x.email === S.me.email) || {};
    view.innerHTML = `<div class="vhead"><div><p class="label red">${esc(m.name)}</p><h1 style="margin-top:8px">Réglages</h1></div></div><div class="cols2"><div class="stack">
      <form class="card stack" id="prof"><h3>Profil de la levée</h3>${profileFields(m)}<div><button class="btn primary">Enregistrer</button></div></form>
      <div class="card"><h3>Connexions de la data room</h3>
        <form class="src" id="fs" style="display:block"><div class="row"><strong class="grow">Stripe</strong>${g.stripe ? `<span class="pill ok">Connecté</span>` : ""}</div>
          <div class="help">Créez une clé restreinte en lecture seule : Stripe › Développeurs › Clés API › Créer une clé restreinte. Accès « Lecture » sur Abonnements et sur Charges. La clé est chiffrée et n'est jamais réaffichée.</div>
          <div class="row" style="margin-top:8px"><input name="stripeKey" type="password" autocomplete="off" placeholder="${g.stripe ? "rk_live_… (remplacer)" : "rk_live_…"}"><button class="btn">Enregistrer</button>${g.stripe ? `<button type="button" class="btn ghost danger" data-unset="stripeKey">Déconnecter</button>` : ""}</div></form>
        <form class="src" id="fd" style="display:block"><div class="row"><strong class="grow">Google Drive</strong>${g.drive ? `<span class="pill ok">Connecté</span>` : ""}</div>
          ${S.me.driveEmail ? `<div class="help"><ol><li>Dans Drive, partagez le dossier de la data room avec <code class="k">${esc(S.me.driveEmail)}</code> en lecteur.</li><li>Collez le lien du dossier ci-dessous. Les sous-dossiers deviennent des rubriques.</li></ol></div>
          <div class="row" style="margin-top:8px"><input name="driveFolder" type="url" placeholder="https://drive.google.com/drive/folders/…" value="${g.drive ? "https://drive.google.com/drive/folders/" + esc(g.drive.folder) : ""}"><button class="btn">Enregistrer</button>${g.drive ? `<button type="button" class="btn ghost danger" data-unset="driveFolder">Déconnecter</button>` : ""}</div>` : `<p class="help">La connexion Google Drive n'est pas encore activée sur ce serveur. En attendant, importez vos fichiers depuis l'onglet Data room.</p>`}</form>
        <form class="src" id="fn" style="display:block"><div class="row"><strong class="grow">Notion</strong>${g.notion ? `<span class="pill ok">Connecté</span>` : ""}</div>
          <div class="help"><ol><li>Sur notion.so/profile/integrations, créez une intégration interne et copiez son jeton.</li><li>Dans Notion, sur chaque page à montrer : « … » › Connexions › ajoutez l'intégration. Seules ces pages apparaissent.</li></ol></div>
          <div class="row" style="margin-top:8px"><input name="notionToken" type="password" autocomplete="off" placeholder="${g.notion ? "ntn_… (remplacer)" : "ntn_…"}"><button class="btn">Enregistrer</button>${g.notion ? `<button type="button" class="btn ghost danger" data-unset="notionToken">Déconnecter</button>` : ""}</div></form>
      </div></div>
      <div class="stack">
        <div class="card"><h3>Votre compte</h3>${S.me.guest ? `<p>Vous utilisez l'outil sans compte. Créez-en un pour retrouver cet espace sur un autre appareil.</p><button class="btn primary" id="mkacc">Créer mon compte</button>`
          : `<p class="small muted" style="margin-top:0">${esc(S.me.email)}${S.me.hasPassword ? "" : " · pas encore de mot de passe"}</p><form id="pwf" class="row"><input type="password" name="password" minlength="8" required autocomplete="new-password" placeholder="${S.me.hasPassword ? "Nouveau mot de passe" : "Choisir un mot de passe"}"><button class="btn">Enregistrer</button></form>`}</div>
        <div class="card"><h3>Équipe</h3>
        ${m.members.map((x) => `<div class="row" style="padding:6px 0;border-bottom:1px solid var(--line)"><span class="grow">${esc(x.email)}${x.email === S.me.email ? ` <span class="faint small">vous</span>` : ""}</span><span class="small muted">${x.role === "owner" ? "Propriétaire" : "Membre"}</span>${(me.role === "owner" && x.email !== S.me.email) ? `<button class="btn sm ghost danger" data-mrm="${esc(x.email)}">Retirer</button>` : ""}</div>`).join("")}
        <form id="minv" class="row" style="margin-top:10px"><input name="email" type="email" required placeholder="associe@startup.fr"><button class="btn">Inviter</button></form></div>
        <div class="card small muted" style="border-top-width:1px">Les données de marché (fonds, deals, aides) viennent de la base Insights French Tech, mise à jour chaque lundi. Vos données de levée ne sont visibles que par les membres de cet espace.</div>
      </div></div>`;
    $("#prof").onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { S.ws = await api("PATCH", wsPath(), formData(e.target)); S.sug = null; toast("Profil enregistré."); const o = $(`#wsSel option[value="${S.ws.id}"]`); if (o) o.textContent = S.ws.name; }); };
    const integ = (id, field, okMsg) => {
      const f = $(id); if (!f) return;
      const run = (value, btn) => busy(btn, async () => {
        const r = await api("PATCH", wsPath(), { [field]: value });
        const err = r.sync && Object.values(r.sync).find(Boolean);
        toast(!value ? "Déconnecté." : err ? "Enregistré, mais la synchronisation a échoué : " + err : okMsg, !!(value && err));
        settingsView();
      });
      f.onsubmit = (e) => { e.preventDefault(); const v = f[field].value.trim(); if (!v) return; run(v, e.submitter); };
      const u = $("[data-unset]", f); if (u) u.onclick = () => { if (confirm("Déconnecter cette source ? Ses données disparaissent de la data room.")) run("", u); };
    };
    integ("#fs", "stripeKey", "Stripe connecté."); integ("#fd", "driveFolder", "Dossier Drive connecté."); integ("#fn", "notionToken", "Notion connecté.");
    $("#minv").onsubmit = (e) => { e.preventDefault(); const em = e.target.email.value; busy(e.submitter, async () => { const r = await api("POST", wsPath("members"), { email: em }); await settingsView(); afterLink(r, em, "Membre ajouté"); }); };
    if ($("#mkacc")) $("#mkacc").onclick = () => claimModal();
    if ($("#pwf")) $("#pwf").onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("POST", "auth/password", { password: e.target.password.value }); S.me.hasPassword = true; e.target.reset(); toast("Mot de passe enregistré."); }); };
    $$("[data-mrm]").forEach((b) => (b.onclick = () => { if (!confirm(`Retirer ${b.dataset.mrm} de l'espace ?`)) return; busy(b, async () => { await api("DELETE", wsPath("members/" + encodeURIComponent(b.dataset.mrm))); settingsView(); }); }));
  }

  var VIEWS_pipeline;
  const VIEWS = { pipeline: () => VIEWS_pipeline(), suggest: suggestView, reports: reportsView, dataroom: dataroomView, settings: settingsView };
  boot();
})();
