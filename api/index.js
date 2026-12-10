// API unique d'Insights Levée. vercel.json réécrit /api/<chemin> vers /api/index?__p=<chemin>.
const { Readable } = require("stream");
const store = require("../lib/store");
const A = require("../lib/auth");
const W = require("../lib/ws");
const I = require("../lib/integrations");
const mail = require("../lib/mail");
const intel = require("../lib/intel");

const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const monthLabel = (ym) => { const [y, m] = ym.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; };
const prevYm = (ym) => { const [y, m] = ym.split("-").map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return d.toISOString().slice(0, 7); };
const validYm = (ym) => /^20\d\d-(0[1-9]|1[0-2])$/.test(ym || "");

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

function json(res, code, body) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.statusCode = code;
  res.end(JSON.stringify(body));
}
async function body(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 6e6) fail(413, "Fichier trop lourd (4 Mo maximum)."); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch (e) { return {}; }
}
function base(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  const proto = req.headers["x-forwarded-proto"] || (/^localhost|^127\./.test(h) ? "http" : "https");
  return `${proto}://${h}`;
}

/* ---------- Liens magiques ---------- */
// reveal : lien renvoyé au fondateur qui invite (à copier s'il n'y a pas d'email). Sinon, jamais renvoyé en production.
async function sendMagic(req, email, data, { ttlMin = 20, reveal = false, title, intro, cta, foot, replyTo } = {}) {
  const t = A.token();
  await store.putJSON(`tokens/${A.hash(t)}.json`, { email, ...data, exp: Date.now() + ttlMin * 60e3 });
  const url = `${base(req)}/auth/${t}`;
  let mailed = false;
  if (mail.configured() && !A.isGuest(email)) {
    const { html, text } = mail.layout({ title, intro, cta, url, foot });
    try { await mail.send({ to: email, subject: title, html, text, replyTo }); mailed = true; } catch (e) { if (!reveal) throw e; }
  } else if (!reveal && A.PROD) fail(503, "La connexion par email n'est pas encore disponible. Connectez-vous avec votre mot de passe, ou essayez sans compte.");
  return reveal ? { mailed, link: url } : mailed ? { mailed } : { mailed, devLink: url };
}

/* ---------- Comptes : mot de passe, sans compte, rattachement ---------- */
const clientIp = (req) => String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "local").split(",")[0].trim();
function checkPw(pw) { pw = String(pw || ""); if (pw.length < 8) fail(400, "Mot de passe trop court (8 caractères minimum)."); if (pw.length > 200) fail(400, "Mot de passe trop long."); return pw; }
async function createPasswordUser(email, pw) {
  let conflict = null;
  await store.update(W.K.user(email), (u) => {
    if (u.pw) { conflict = "exists"; return null; }
    if ((u.workspaces || []).length) { conflict = "invited"; return null; }
    u.email = email; u.pw = A.hashPassword(pw); u.created = W.now();
  }, { workspaces: [] });
  if (conflict === "exists") fail(409, "Un compte existe déjà avec cette adresse. Connectez-vous.");
  if (conflict === "invited") fail(409, "Cette adresse a été invitée sur un espace. Ouvrez le lien d'invitation reçu, puis choisissez un mot de passe dans Réglages.");
}
async function loginPassword(email, pw) {
  if (!(await A.rateLimit("login:" + email, 10))) fail(429, "Trop d'essais. Réessayez dans une heure.");
  const { data: u } = await store.getJSON(W.K.user(email));
  if (!u || !u.pw || !A.checkPassword(pw, u.pw)) fail(401, "Email ou mot de passe incorrect.");
}
// Les espaces d'une identité passent à une autre (compte créé après un essai sans compte).
async function moveAccount(from, to) {
  const ids = await W.userWorkspaces(from);
  for (const id of ids) {
    await store.update(W.K.meta(id), (m) => {
      const has = m.members.some((x) => x.email === to);
      m.members = m.members.filter((x) => !(has && x.email === from)).map((x) => (x.email === from ? { ...x, email: to } : x));
    });
    await store.update(W.K.crm(id), (c) => { let n = 0; c.investors.forEach((i) => { if (i.owner === from) { i.owner = to; n++; } }); c.activities.forEach((a) => { if (a.by === from) { a.by = to; n++; } }); return n ? c : null; }, { investors: [], activities: [] });
  }
  await store.update(W.K.user(to), (u) => { u.email = to; u.workspaces = [...new Set([...(u.workspaces || []), ...ids])]; }, { workspaces: [] });
  await store.del(W.K.user(from));
  return ids.length;
}

/* ---------- Data room : contenu commun (investisseur et aperçu fondateur) ---------- */
function reportValues(rep, ym, kpis, cache) {
  const st = (cache && cache.stripe) || {};
  const met = st.metrics || {};
  const cur = new Date().toISOString().slice(0, 7);
  const v = {}, auto = {};
  const manual = (rep.months[ym] && rep.months[ym].values) || {};
  for (const k of kpis) {
    let x = manual[k.id];
    if ((x == null || x === "") && k.source === "stripe") {
      if (k.id === "mrr") x = (st.mrr_history || {})[ym] ?? (ym === cur ? met.mrr : null);
      if (k.id === "revenue") x = (met.revenue_by_month || {})[ym] ?? null;
      if (k.id === "customers") x = (st.customers_history || {})[ym] ?? (ym === cur ? met.paying_customers : null);
      if (x != null) auto[k.id] = true;
    }
    v[k.id] = x == null || x === "" ? null : Number(x);
  }
  if (v.cash != null && v.burn) v.runway = Math.round((v.cash / v.burn) * 10) / 10;
  return { values: v, auto };
}
function series(rep, cache) {
  const kpis = rep.kpis || W.defaultKpis();
  const months = new Set(Object.keys(rep.months || {}));
  const st = (cache && cache.stripe) || {};
  Object.keys(st.mrr_history || {}).forEach((m) => months.add(m));
  Object.keys((st.metrics && st.metrics.revenue_by_month) || {}).forEach((m) => months.add(m));
  const list = [...months].filter(validYm).sort().slice(-18);
  const out = {};
  for (const k of kpis) out[k.id] = list.map((ym) => [ym, reportValues(rep, ym, [k], cache).values[k.id]]).filter((p) => p[1] != null);
  return { kpis, series: out };
}
function reportView(m, rep, ym, cache) {
  const r = rep.months[ym] || {};
  const kpis = rep.kpis || W.defaultKpis();
  const cur = reportValues(rep, ym, kpis, cache), prev = reportValues(rep, prevYm(ym), kpis, cache);
  return { startup: m.name, website: m.website, ym, label: monthLabel(ym), kpis, values: cur.values, previous: prev.values, auto: cur.auto, highlights: r.highlights || "", lowlights: r.lowlights || "", asks: r.asks || "", notes: r.notes || "", sentAt: r.sentAt || null, ...series(rep, cache) };
}
async function roomContent(id, { refresh }) {
  if (refresh) await Promise.race([W.refresh(id).catch(() => null), new Promise((r) => setTimeout(r, 8000))]);
  const [m, { data: dr }, { data: rep }, cache] = [await W.meta(id), await store.getJSON(W.K.dr(id)), await store.getJSON(W.K.reports(id)), await W.cache(id)];
  const s = dr.sections || {};
  const pub = Object.entries(rep.months || {}).filter(([, r]) => r.sentAt || r.published).map(([ym]) => ym).sort().reverse();
  const out = { name: m.name, website: m.website, title: dr.title || m.name, intro: dr.intro || "", sector: m.sector, stage: m.stage, amount_m: m.amount_m, sections: s, updated: {} };
  if (s.metrics) {
    out.metrics = { stripe: cache.stripe && cache.stripe.metrics ? { ...cache.stripe.metrics, at: cache.stripe.at } : null, ...series(rep, cache) };
    if (pub[0]) out.metrics.latest = reportView(m, rep, pub[0], cache);
  }
  if (s.reports) out.reports = pub.map((ym) => ({ ym, label: monthLabel(ym) }));
  if (s.drive && cache.drive) { out.drive = (cache.drive.files || []).map((f) => ({ id: f.id, name: f.name, section: f.section, modified: f.modified, size: f.size, mime: f.mime })); out.updated.drive = cache.drive.at; }
  if (s.notion && cache.notion) { out.notion = (cache.notion.pages || []).map((p) => ({ id: p.id, title: p.title, icon: p.icon, edited: p.edited })); out.updated.notion = cache.notion.at; }
  if (s.files) out.files = (dr.files || []).map((f) => ({ id: f.id, name: f.name, section: f.section, size: f.size, mime: f.mime, at: f.at }));
  return out;
}

const SAFE_INLINE = /^(application\/pdf|image\/(png|jpe?g|gif|webp)|video\/mp4|text\/plain)$/;
function fileHeaders(res, name, mime) {
  const inline = SAFE_INLINE.test(mime || "");
  res.setHeader("Content-Type", inline ? mime : "application/octet-stream");
  res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name || "document")}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'");
  res.setHeader("Cache-Control", "private, no-store");
}

/* ---------- Routes ---------- */
const routes = [];
const on = (method, pattern, fn, opt = {}) => routes.push({ method, re: new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn, ...opt });

// Session fondateur + appartenance à l'espace demandé.
async function needFounder(req) { const s = A.founder(req); if (!s) fail(401, "Connectez-vous."); return s.e; }
async function needWs(req, id) { const email = await needFounder(req); const m = await W.member(id, email); if (!m) fail(404, "Espace introuvable."); return { email, m }; }
async function needRoom(req, slug) {
  const { data: ptr } = await store.getJSON(W.K.slug(slug));
  if (!ptr) fail(404, "Data room introuvable.");
  const s = A.investor(req, slug);
  if (!s) fail(401, "Accès requis.");
  const { data: dr } = await store.getJSON(W.K.dr(ptr.ws));
  const acc = (dr.access || []).find((a) => a.email === s.e && !a.revoked);
  if (!acc) fail(403, "Votre accès à cette data room a été retiré.");
  return { id: ptr.ws, email: s.e, dr };
}

// Diagnostic sans secret : ?check=1 teste l'écriture du stockage et la lecture de la base Insights.
on("GET", "health", async (req, res, p, q) => {
  const out = { ok: true, store: store.configured(), mail: mail.configured(), drive: !!I.serviceAccount(), secret: !!process.env.APP_SECRET, env: process.env.VERCEL_ENV || "local" };
  if (q.get("check") === "1") {
    try { await store.putJSON("health/ping.json", { at: W.now() }); out.store_write = (await store.getJSON("health/ping.json")).data ? "ok" : "lecture vide"; } catch (e) { out.store_write = "échec : " + e.message.slice(0, 120); }
    try { const d = await intel.data(); out.insights = "ok, tours jusqu'à " + d.latest; } catch (e) { out.insights = "échec : " + e.message.slice(0, 120); }
    try {
      const tok = process.env.AI_GATEWAY_API_KEY || req.headers["x-vercel-oidc-token"] || process.env.VERCEL_OIDC_TOKEN;
      if (!tok) out.ai = "pas de jeton";
      else { const r = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", { method: "POST", headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" }, body: JSON.stringify({ model: process.env.DECK_MODEL || "google/gemini-2.5-flash", messages: [{ role: "user", content: "Réponds OK" }], max_tokens: 5 }) }); out.ai = r.ok ? "ok" : "échec " + r.status + " " + (await r.text()).slice(0, 160); }
    } catch (e) { out.ai = "échec : " + e.message.slice(0, 120); }
  }
  json(res, 200, out);
});

on("GET", "auth/methods", async (req, res) => json(res, 200, { mail: mail.configured() || !A.PROD }));

on("POST", "auth/guest", async (req, res) => {
  if (!(await A.rateLimit("ip:" + clientIp(req), 30))) fail(429, "Trop de nouveaux essais depuis cette connexion. Réessayez plus tard.");
  const email = `essai-${A.token(9).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10)}@sans-compte.invalid`;
  await store.putJSON(W.K.user(email), { email, guest: true, workspaces: [], created: W.now() });
  A.startFounder(res, email);
  json(res, 200, { redirect: "/app" });
});

on("POST", "auth/signup", async (req, res) => {
  const b = await body(req);
  const email = A.normEmail(b.email);
  if (!A.validEmail(email) || A.isGuest(email)) fail(400, "Adresse email invalide.");
  const pw = checkPw(b.password);
  if (!(await A.rateLimit("ip:" + clientIp(req), 30))) fail(429, "Trop de demandes. Réessayez plus tard.");
  const cur = A.founder(req);
  await createPasswordUser(email, pw);
  if (cur && A.isGuest(cur.e)) await moveAccount(cur.e, email);
  A.startFounder(res, email);
  json(res, 200, { redirect: "/app" });
});

on("POST", "auth/login", async (req, res) => {
  const b = await body(req);
  const email = A.normEmail(b.email);
  if (!A.validEmail(email)) fail(400, "Adresse email invalide.");
  await loginPassword(email, String(b.password || ""));
  const cur = A.founder(req);
  if (cur && A.isGuest(cur.e)) await moveAccount(cur.e, email);
  A.startFounder(res, email);
  json(res, 200, { redirect: "/app" });
});

on("POST", "auth/password", async (req, res) => {
  const email = await needFounder(req);
  if (A.isGuest(email)) fail(400, "Créez d'abord votre compte.");
  const pw = checkPw((await body(req)).password);
  await store.update(W.K.user(email), (u) => { u.email = email; u.pw = A.hashPassword(pw); }, { workspaces: [] });
  json(res, 200, { ok: true });
});

on("POST", "auth/request", async (req, res) => {
  const b = await body(req);
  const email = A.normEmail(b.email);
  if (!A.validEmail(email)) fail(400, "Adresse email invalide.");
  if (!(await A.rateLimit(email))) fail(429, "Trop de demandes. Réessayez dans une heure.");
  const r = await sendMagic(req, email, { kind: "f" }, { title: "Votre lien de connexion", intro: "<p>Cliquez pour ouvrir Insights Levée. Le lien est valable 20 minutes et ne sert qu'une fois.</p>", cta: "Se connecter", foot: "Si vous n'avez rien demandé, ignorez cet email." });
  json(res, 200, { ok: true, ...r });
});

on("POST", "auth/verify", async (req, res) => {
  const b = await body(req);
  const d = await A.consumeMagic(String(b.t || ""));
  if (!d) fail(400, "Ce lien a expiré ou a déjà servi. Demandez-en un nouveau.");
  if (d.kind === "f") { A.startFounder(res, d.email); return json(res, 200, { redirect: d.ws ? `/app#ws=${d.ws}` : "/app" }); }
  if (d.kind === "i") {
    const { data: ptr } = await store.getJSON(W.K.slug(d.slug));
    const { data: dr } = ptr ? await store.getJSON(W.K.dr(ptr.ws)) : { data: null };
    if (!dr || !(dr.access || []).some((a) => a.email === d.email && !a.revoked)) fail(403, "Cet accès a été retiré.");
    A.startInvestor(res, d.slug, d.email);
    return json(res, 200, { redirect: `/dr/${d.slug}` });
  }
  fail(400, "Lien invalide.");
});

on("POST", "auth/logout", async (req, res) => { A.setCookie(res, "s", "", 0); json(res, 200, { ok: true }); });

on("GET", "me", async (req, res) => {
  const email = await needFounder(req);
  const ids = await W.userWorkspaces(email);
  const wss = (await Promise.all(ids.map((id) => W.meta(id)))).filter((m) => m && m.members.some((x) => x.email === email)).map((m) => ({ id: m.id, name: m.name, slug: m.slug }));
  const sa = I.serviceAccount();
  const { data: u } = await store.getJSON(W.K.user(email));
  json(res, 200, { email, guest: A.isGuest(email), hasPassword: !!(u && u.pw), workspaces: wss, stages: W.STAGES, sectors: intel.SECTORS, roundStages: intel.STAGES, mail: mail.configured(), driveEmail: sa ? sa.client_email : null });
});

on("POST", "ws", async (req, res) => {
  const email = await needFounder(req);
  const b = await body(req);
  if (!W.str(b.name)) fail(400, "Donnez le nom de la startup.");
  const m = await W.create(email, b);
  json(res, 200, { id: m.id });
});

on("GET", "ws/:id", async (req, res, p) => { const { m } = await needWs(req, p.id); json(res, 200, W.publicMeta(m)); });
on("PATCH", "ws/:id", async (req, res, p) => {
  await needWs(req, p.id);
  const b = await body(req);
  const m = await W.patchMeta(p.id, b);
  const touched = ["stripeKey", "notionToken", "driveFolder"].filter((k) => b[k] !== undefined);
  let sync = null;
  if (touched.length) { const c = await W.refresh(p.id, { force: true, only: touched.length === 1 ? { stripeKey: "stripe", notionToken: "notion", driveFolder: "drive" }[touched[0]] : undefined }); sync = { stripe: c.stripe && c.stripe.error, notion: c.notion && c.notion.error, drive: c.drive && c.drive.error }; }
  json(res, 200, { ...W.publicMeta(m), sync });
});

on("POST", "ws/:id/members", async (req, res, p) => {
  const { email: me, m } = await needWs(req, p.id);
  const email = A.normEmail((await body(req)).email);
  if (!A.validEmail(email)) fail(400, "Adresse email invalide.");
  await store.update(W.K.meta(p.id), (x) => { if (!x.members.some((y) => y.email === email)) x.members.push({ email, role: "member", added: W.now(), by: me }); });
  await W.addUserWs(email, p.id);
  const r = await sendMagic(req, email, { kind: "f", ws: p.id }, { ttlMin: 7 * 24 * 60, reveal: true, title: `${m.name} vous invite sur Insights Levée`, intro: `<p>${mail.esc(me)} vous a ajouté à l'espace de levée de <strong>${mail.esc(m.name)}</strong>.</p>`, cta: "Ouvrir l'espace", foot: "Lien valable 7 jours, à usage unique.", replyTo: me });
  json(res, 200, { ok: true, ...r });
});
on("DELETE", "ws/:id/members/:email", async (req, res, p) => {
  const { email: me, m } = await needWs(req, p.id);
  const target = A.normEmail(decodeURIComponent(p.email));
  const meRole = (m.members.find((x) => x.email === me) || {}).role;
  if (meRole !== "owner" && target !== me) fail(403, "Seul un propriétaire peut retirer un membre.");
  if (m.members.filter((x) => x.role === "owner" && x.email !== target).length === 0) fail(400, "L'espace doit garder au moins un propriétaire.");
  await store.update(W.K.meta(p.id), (x) => { x.members = x.members.filter((y) => y.email !== target); });
  await W.removeUserWs(target, p.id);
  json(res, 200, { ok: true });
});

/* CRM */
function viewsSummary(log) {
  const by = {};
  for (const v of log || []) { const s = (by[v.email] = by[v.email] || { count: 0, last: null, docs: {} }); s.count++; s.last = v.at; if (v.what !== "room") s.docs[v.label] = (s.docs[v.label] || 0) + 1; }
  return by;
}
on("GET", "ws/:id/crm", async (req, res, p) => {
  await needWs(req, p.id);
  const [{ data: crm }, { data: views }, { data: dr }] = await Promise.all([store.getJSON(W.K.crm(p.id)), store.getJSON(W.K.views(p.id)), store.getJSON(W.K.dr(p.id))]);
  json(res, 200, { ...crm, views: viewsSummary(views && views.log), access: (dr.access || []).filter((a) => !a.revoked).map((a) => a.email), requests: dr.requests || [] });
});

function cleanInvestor(b, prev = {}) {
  const c = b.contact || {};
  const stage = W.STAGE_IDS.includes(b.stage) ? b.stage : prev.stage || "a_contacter";
  const o = {
    ...prev,
    name: W.str(b.name ?? prev.name, 120), kind: ["fonds", "angel", "aide", "corporate", "autre"].includes(b.kind) ? b.kind : prev.kind || "fonds",
    contact: { name: W.str(c.name ?? (prev.contact || {}).name, 120), email: A.normEmail(c.email ?? (prev.contact || {}).email).slice(0, 200), role: W.str(c.role ?? (prev.contact || {}).role, 80), linkedin: W.str(c.linkedin ?? (prev.contact || {}).linkedin, 300), phone: W.str(c.phone ?? (prev.contact || {}).phone, 40) },
    stage, ticket_k: b.ticket_k !== undefined ? W.num(b.ticket_k) : prev.ticket_k ?? null,
    probability: b.probability !== undefined && b.probability !== null && b.probability !== "" ? Math.max(0, Math.min(100, W.num(b.probability) || 0)) : stage !== prev.stage ? W.STAGES.find((s) => s.id === stage).p : prev.probability ?? W.STAGES.find((s) => s.id === stage).p,
    nextStep: W.str(b.nextStep ?? prev.nextStep, 200), nextDate: /^\d{4}-\d{2}-\d{2}$/.test(b.nextDate ?? "") ? b.nextDate : b.nextDate === "" ? "" : prev.nextDate || "",
    owner: A.normEmail(b.owner ?? prev.owner), intro: W.str(b.intro ?? prev.intro, 120), tags: Array.isArray(b.tags) ? b.tags.map((t) => W.str(t, 30)).filter(Boolean).slice(0, 8) : prev.tags || [],
    insightsName: W.str(b.insightsName ?? prev.insightsName, 120), lostReason: W.str(b.lostReason ?? prev.lostReason, 200), notes: W.str(b.notes ?? prev.notes, 4000),
    url: W.str(b.url ?? prev.url, 300),
  };
  if (o.contact.email && !A.validEmail(o.contact.email)) fail(400, "Email du contact invalide.");
  return o;
}
on("POST", "ws/:id/crm/investors", async (req, res, p) => {
  const { email } = await needWs(req, p.id);
  const b = await body(req);
  if (!W.str(b.name)) fail(400, "Nom requis.");
  let out;
  await store.update(W.K.crm(p.id), (c) => {
    if (b.insightsName && c.investors.some((x) => x.insightsName === b.insightsName)) fail(409, "Déjà dans votre pipeline.");
    if (c.investors.length >= 2000) fail(400, "Limite de 2 000 investisseurs atteinte.");
    out = { id: W.newId(), ...cleanInvestor(b), created: W.now(), updated: W.now(), owner: A.normEmail(b.owner) || email };
    c.investors.push(out);
    c.activities.push({ id: W.newId(), investorId: out.id, type: "stage", text: `Ajouté en « ${W.STAGES.find((s) => s.id === out.stage).label} »`, at: W.now(), by: email });
  });
  json(res, 200, out);
});
on("PATCH", "ws/:id/crm/investors/:iid", async (req, res, p) => {
  const { email } = await needWs(req, p.id);
  const b = await body(req);
  let out;
  await store.update(W.K.crm(p.id), (c) => {
    const i = c.investors.findIndex((x) => x.id === p.iid);
    if (i < 0) fail(404, "Investisseur introuvable.");
    const prev = c.investors[i];
    out = { ...cleanInvestor(b, prev), id: prev.id, created: prev.created, updated: W.now() };
    if (out.stage !== prev.stage) {
      out.stageAt = W.now();
      c.activities.push({ id: W.newId(), investorId: prev.id, type: "stage", text: `${W.STAGES.find((s) => s.id === prev.stage).label} → ${W.STAGES.find((s) => s.id === out.stage).label}`, at: W.now(), by: email });
    }
    c.investors[i] = out;
  });
  json(res, 200, out);
});
on("DELETE", "ws/:id/crm/investors/:iid", async (req, res, p) => {
  await needWs(req, p.id);
  await store.update(W.K.crm(p.id), (c) => { c.investors = c.investors.filter((x) => x.id !== p.iid); c.activities = c.activities.filter((a) => a.investorId !== p.iid); });
  json(res, 200, { ok: true });
});
on("POST", "ws/:id/crm/activities", async (req, res, p) => {
  const { email } = await needWs(req, p.id);
  const b = await body(req);
  const type = ["note", "call", "email", "meeting"].includes(b.type) ? b.type : "note";
  const text = W.str(b.text, 4000);
  if (!text) fail(400, "Texte vide.");
  let out;
  await store.update(W.K.crm(p.id), (c) => {
    const inv = c.investors.find((x) => x.id === b.investorId);
    if (!inv) fail(404, "Investisseur introuvable.");
    out = { id: W.newId(), investorId: inv.id, type, text, at: /^\d{4}-\d{2}-\d{2}$/.test(b.at || "") && b.at !== W.now().slice(0, 10) ? b.at + "T12:00:00.000Z" : W.now(), by: email };
    c.activities.push(out);
    if (type !== "note") inv.lastContactAt = out.at;
    if (c.activities.length > 20000) c.activities = c.activities.slice(-20000);
  });
  json(res, 200, out);
});
on("DELETE", "ws/:id/crm/activities/:aid", async (req, res, p) => {
  await needWs(req, p.id);
  await store.update(W.K.crm(p.id), (c) => { c.activities = c.activities.filter((a) => a.id !== p.aid || a.by === "system"); });
  json(res, 200, { ok: true });
});
on("POST", "ws/:id/crm/import", async (req, res, p) => {
  const { email } = await needWs(req, p.id);
  const rows = ((await body(req)).rows || []).slice(0, 1000);
  let added = 0, skipped = 0;
  await store.update(W.K.crm(p.id), (c) => {
    const names = new Set(c.investors.map((x) => x.name.toLowerCase()));
    for (const r of rows) {
      const name = W.str(r.name, 120);
      if (!name || names.has(name.toLowerCase())) { skipped++; continue; }
      try { c.investors.push({ id: W.newId(), ...cleanInvestor({ ...r, contact: { name: r.contact_name, email: r.email, role: r.role, linkedin: r.linkedin } }), created: W.now(), updated: W.now(), owner: email }); names.add(name.toLowerCase()); added++; }
      catch (e) { skipped++; }
    }
  });
  json(res, 200, { added, skipped });
});

/* Lecture du pitch deck */
async function readDeckBody(req, rlKey) {
  if (!(await A.rateLimit(rlKey, 15))) fail(429, "Trop d'analyses cette heure-ci. Réessayez plus tard.");
  const b = await body(req);
  const text = String(b.text || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").slice(0, 120000);
  const images = (Array.isArray(b.images) ? b.images : []).filter((u) => typeof u === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(u) && u.length < 600000).slice(0, 16);
  if (text.trim().length < 40 && !images.length) fail(400, "Deck illisible : aucun texte ni image de page.");
  return { b, r: await require("../lib/deck").analyze(req, { text, images }) };
}
on("POST", "deck", async (req, res) => {
  const email = await needFounder(req);
  const { r } = await readDeckBody(req, "deck:" + email);
  json(res, 200, r);
});
on("POST", "ws/:id/deck", async (req, res, p) => {
  await needWs(req, p.id);
  const { b, r } = await readDeckBody(req, "deck:" + p.id);
  await store.update(W.K.meta(p.id), (m) => { m.deck = { profile: r.profile, source: r.source, fileName: W.str(b.fileName, 160), pages: Number(b.pages) || null, at: W.now() }; });
  json(res, 200, r);
});

/* Intelligence Insights */
on("GET", "ws/:id/intel/suggest", async (req, res, p) => { const { m } = await needWs(req, p.id); json(res, 200, await intel.suggest(m)); });
on("GET", "ws/:id/intel/investor", async (req, res, p, q) => { await needWs(req, p.id); const r = await intel.investor(W.str(q.get("name"), 120)); r ? json(res, 200, r) : fail(404, "Absent de la base Insights."); });
on("GET", "ws/:id/intel/search", async (req, res, p, q) => { await needWs(req, p.id); json(res, 200, await intel.searchInvestors(W.str(q.get("q"), 80))); });

/* Reporting mensuel */
on("GET", "ws/:id/reports", async (req, res, p) => {
  const { m } = await needWs(req, p.id);
  const [{ data: rep }, cache] = [await store.getJSON(W.K.reports(p.id)), await W.cache(p.id)];
  const kpis = rep.kpis || W.defaultKpis();
  const months = {};
  const cur = new Date().toISOString().slice(0, 7);
  const yms = new Set([...Object.keys(rep.months), cur, prevYm(cur)]);
  for (const ym of yms) months[ym] = { ...(rep.months[ym] || {}), ...reportValues(rep, ym, kpis, cache), label: monthLabel(ym) };
  json(res, 200, { kpis, months, stripe: cache.stripe ? { at: cache.stripe.at, error: cache.stripe.error || null, metrics: cache.stripe.metrics || null } : null, name: m.name });
});
on("PUT", "ws/:id/reports/kpis", async (req, res, p) => {
  await needWs(req, p.id);
  const list = ((await body(req)).kpis || []).slice(0, 20).map((k) => ({ id: /^[a-z0-9_]{1,24}$/.test(k.id || "") ? k.id : "k" + W.newId().toLowerCase().slice(0, 6), label: W.str(k.label, 60) || "Indicateur", unit: W.str(k.unit, 16), ...(k.source === "stripe" ? { source: "stripe" } : {}) }));
  if (!list.length) fail(400, "Gardez au moins un indicateur.");
  await store.update(W.K.reports(p.id), (r) => { r.kpis = list; });
  json(res, 200, { kpis: list });
});
on("PUT", "ws/:id/reports/:ym", async (req, res, p) => {
  const { email } = await needWs(req, p.id);
  if (!validYm(p.ym)) fail(400, "Mois invalide.");
  const b = await body(req);
  await store.update(W.K.reports(p.id), (r) => {
    const cur = r.months[p.ym] || {};
    const values = {};
    for (const [k, v] of Object.entries(b.values || {})) if (/^[a-z0-9_]{1,24}$/.test(k)) values[k] = W.num(v);
    r.months[p.ym] = { ...cur, values, highlights: W.str(b.highlights, 6000), lowlights: W.str(b.lowlights, 6000), asks: W.str(b.asks, 4000), notes: W.str(b.notes, 8000), published: !!b.published, updated: W.now(), by: email };
  }, { months: {} });
  json(res, 200, { ok: true });
});
on("POST", "ws/:id/reports/:ym/share", async (req, res, p) => {
  await needWs(req, p.id);
  if (!validYm(p.ym)) fail(400, "Mois invalide.");
  const enabled = !!(await body(req)).enabled;
  let tok;
  await store.update(W.K.reports(p.id), (r) => {
    const m = (r.months[p.ym] = r.months[p.ym] || {});
    if (enabled && !m.share) m.share = A.token(18);
    m.shareEnabled = enabled; tok = m.share;
  }, { months: {} });
  if (tok) await store.putJSON(W.K.share(tok), { ws: p.id, ym: p.ym, enabled });
  json(res, 200, { enabled, url: enabled ? `${base(req)}/r/${tok}` : null });
});
on("POST", "ws/:id/reports/:ym/send", async (req, res, p) => {
  const { email: me, m } = await needWs(req, p.id);
  if (!validYm(p.ym)) fail(400, "Mois invalide.");
  const emails = [...new Set(((await body(req)).emails || []).map(A.normEmail).filter(A.validEmail))].slice(0, 300);
  if (!emails.length) fail(400, "Choisissez au moins un destinataire.");
  const [{ data: rep }, cache] = [await store.getJSON(W.K.reports(p.id)), await W.cache(p.id)];
  if (!rep.months[p.ym]) fail(400, "Enregistrez d'abord ce reporting.");
  let tok = rep.months[p.ym].share;
  const recipients = {};
  emails.forEach((e) => (recipients[e] = A.token(12)));
  await store.update(W.K.reports(p.id), (r) => {
    const x = r.months[p.ym];
    if (!x.share) x.share = A.token(18);
    tok = x.share; x.shareEnabled = true; x.sentAt = x.sentAt || W.now(); x.published = true;
    x.recipients = { ...(x.recipients || {}) };
    for (const [e, v] of Object.entries(recipients)) x.recipients[e] = { v: (x.recipients[e] && x.recipients[e].v) || v, sentAt: W.now(), openedAt: (x.recipients[e] || {}).openedAt || null };
    Object.keys(recipients).forEach((e) => (recipients[e] = x.recipients[e].v));
  });
  await store.putJSON(W.K.share(tok), { ws: p.id, ym: p.ym, enabled: true });
  const view = reportView(m, rep, p.ym, cache);
  const fmt = (v, u) => (v == null ? "—" : (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString("fr-FR") : String(v).replace(".", ",")) + (u ? " " + u : ""));
  const rows = view.kpis.filter((k) => view.values[k.id] != null).slice(0, 8).map((k) => `<tr><td style="padding:4px 12px 4px 0;color:#4f6478">${mail.esc(k.label)}</td><td style="padding:4px 0;font-weight:bold">${mail.esc(fmt(view.values[k.id], k.unit))}</td></tr>`).join("");
  const intro = `<p>Voici le reporting de <strong>${mail.esc(m.name)}</strong> pour ${mail.esc(view.label)}.</p>${rows ? `<table style="font-size:14px;margin:8px 0 4px">${rows}</table>` : ""}${view.highlights ? `<p style="white-space:pre-line"><strong>Faits marquants.</strong> ${mail.esc(view.highlights.slice(0, 600))}${view.highlights.length > 600 ? "…" : ""}</p>` : ""}`;
  let sent = 0; const errors = []; const links = [];
  for (const e of emails) {
    const url = `${base(req)}/r/${tok}?v=${recipients[e]}`;
    if (!mail.configured()) { links.push({ email: e, url }); continue; }
    const { html, text } = mail.layout({ title: `${m.name} · reporting ${view.label}`, intro, cta: "Lire le reporting complet", url, foot: "Vous recevez ce reporting en tant qu'investisseur ou contact de la startup. Répondez à cet email pour écrire à l'équipe." });
    try { await mail.send({ to: e, subject: `${m.name} · reporting ${view.label}`, html, text, replyTo: me }); sent++; } catch (err) { errors.push(e + " : " + err.message); }
  }
  await store.update(W.K.crm(p.id), (c) => {
    for (const e of emails) { const inv = c.investors.find((x) => x.contact && x.contact.email === e); if (inv) c.activities.push({ id: W.newId(), investorId: inv.id, type: "report", text: `Reporting ${view.label} envoyé`, at: W.now(), by: me }); }
  }, { investors: [], activities: [] });
  json(res, 200, { sent, errors, links, url: `${base(req)}/r/${tok}`, mail: mail.configured() });
});

/* Data room : réglages */
on("GET", "ws/:id/dataroom", async (req, res, p) => {
  const { m } = await needWs(req, p.id);
  const [{ data: dr }, cache, { data: views }] = [await store.getJSON(W.K.dr(p.id)), await W.cache(p.id), await store.getJSON(W.K.views(p.id))];
  const st = (k) => (cache[k] ? { at: cache[k].at, error: cache[k].error || null, count: k === "drive" ? (cache.drive.files || []).length : k === "notion" ? (cache.notion.pages || []).length : undefined } : null);
  json(res, 200, { ...dr, slug: m.slug, url: `${base(req)}/dr/${m.slug}`, sources: { drive: st("drive"), notion: st("notion"), stripe: st("stripe") }, views: viewsSummary(views && views.log), recent: ((views && views.log) || []).slice(-60).reverse() });
});
on("PATCH", "ws/:id/dataroom", async (req, res, p) => {
  await needWs(req, p.id);
  const b = await body(req);
  await store.update(W.K.dr(p.id), (d) => {
    if (b.title !== undefined) d.title = W.str(b.title, 120);
    if (b.intro !== undefined) d.intro = W.str(b.intro, 3000);
    if (b.requestAccess !== undefined) d.requestAccess = !!b.requestAccess;
    if (b.sections) for (const k of ["metrics", "reports", "drive", "notion", "files"]) if (b.sections[k] !== undefined) d.sections[k] = !!b.sections[k];
  });
  json(res, 200, { ok: true });
});
on("POST", "ws/:id/dataroom/access", async (req, res, p) => {
  const { email: me, m } = await needWs(req, p.id);
  const b = await body(req);
  const email = A.normEmail(b.email);
  if (!A.validEmail(email)) fail(400, "Adresse email invalide.");
  await store.update(W.K.dr(p.id), (d) => {
    const a = d.access.find((x) => x.email === email);
    if (a) { a.revoked = false; a.grantedAt = W.now(); } else d.access.push({ email, grantedAt: W.now(), by: me });
    d.requests = (d.requests || []).filter((r) => r.email !== email);
  });
  let r = {};
  if (b.notify !== false) r = await sendMagic(req, email, { kind: "i", slug: m.slug }, { ttlMin: 14 * 24 * 60, reveal: true, title: `${m.name} vous ouvre sa data room`, intro: `<p>${mail.esc(m.name)} vous donne accès à sa data room : métriques à jour, reportings et documents.</p>`, cta: "Ouvrir la data room", foot: `Lien personnel, valable 14 jours. Ensuite, redemandez l'accès sur ${base(req)}/dr/${m.slug} avec cette adresse.`, replyTo: me });
  await store.update(W.K.crm(p.id), (c) => { const inv = c.investors.find((x) => x.contact && x.contact.email === email); if (inv) c.activities.push({ id: W.newId(), investorId: inv.id, type: "dataroom", text: "Accès à la data room ouvert", at: W.now(), by: me }); }, { investors: [], activities: [] });
  json(res, 200, { ok: true, ...r });
});
on("DELETE", "ws/:id/dataroom/access/:email", async (req, res, p) => {
  await needWs(req, p.id);
  const email = A.normEmail(decodeURIComponent(p.email));
  await store.update(W.K.dr(p.id), (d) => { const a = d.access.find((x) => x.email === email); if (a) { a.revoked = true; a.revokedAt = W.now(); } });
  json(res, 200, { ok: true });
});
on("DELETE", "ws/:id/dataroom/requests/:email", async (req, res, p) => {
  await needWs(req, p.id);
  const email = A.normEmail(decodeURIComponent(p.email));
  await store.update(W.K.dr(p.id), (d) => { d.requests = (d.requests || []).filter((r) => r.email !== email); });
  json(res, 200, { ok: true });
});
on("POST", "ws/:id/dataroom/files", async (req, res, p) => {
  const { email } = await needWs(req, p.id);
  const b = await body(req);
  const buf = Buffer.from(String(b.data || ""), "base64");
  if (!buf.length) fail(400, "Fichier vide.");
  if (buf.length > 4.2e6) fail(413, "Fichier trop lourd (4 Mo maximum). Pour les gros fichiers, passez par Google Drive.");
  const fid = W.newId();
  const f = { id: fid, name: W.str(b.name, 160) || "document", mime: W.str(b.mime, 100) || "application/octet-stream", size: buf.length, section: W.str(b.section, 60) || "Documents", at: W.now(), by: email };
  await store.putRaw(W.K.file(p.id, fid), buf, { contentType: "application/octet-stream" });
  await store.update(W.K.dr(p.id), (d) => { d.files = [...(d.files || []), f]; });
  json(res, 200, f);
});
on("DELETE", "ws/:id/dataroom/files/:fid", async (req, res, p) => {
  await needWs(req, p.id);
  await store.update(W.K.dr(p.id), (d) => { d.files = (d.files || []).filter((f) => f.id !== p.fid); });
  await store.del(W.K.file(p.id, p.fid));
  json(res, 200, { ok: true });
});
on("GET", "ws/:id/dataroom/preview", async (req, res, p) => { await needWs(req, p.id); json(res, 200, await roomContent(p.id, { refresh: true })); });
on("POST", "ws/:id/sync", async (req, res, p) => {
  await needWs(req, p.id);
  const o = (await body(req)).only;
  const only = ["stripe", "notion", "drive"].includes(o) ? o : undefined;
  const c = await W.refresh(p.id, { force: true, only });
  json(res, 200, { stripe: c.stripe ? { at: c.stripe.at, error: c.stripe.error || null } : null, notion: c.notion ? { at: c.notion.at, error: c.notion.error || null } : null, drive: c.drive ? { at: c.drive.at, error: c.drive.error || null } : null });
});

/* Data room : côté investisseur */
on("POST", "dr/:slug/request", async (req, res, p) => {
  const email = A.normEmail((await body(req)).email);
  if (!A.validEmail(email)) fail(400, "Adresse email invalide.");
  const { data: ptr } = await store.getJSON(W.K.slug(p.slug));
  if (!ptr) fail(404, "Data room introuvable.");
  if (!(await A.rateLimit("dr:" + email, 5))) fail(429, "Trop de demandes. Réessayez dans une heure.");
  const m = await W.meta(ptr.ws);
  const { data: dr } = await store.getJSON(W.K.dr(ptr.ws));
  const ok = (dr.access || []).some((a) => a.email === email && !a.revoked);
  let r = {};
  if (ok && (mail.configured() || !A.PROD)) r = await sendMagic(req, email, { kind: "i", slug: p.slug }, { title: `Accès à la data room de ${m.name}`, intro: "<p>Voici votre lien d'accès. Il est valable 20 minutes et ne sert qu'une fois.</p>", cta: "Ouvrir la data room" });
  else if (dr.requestAccess || ok) {
    let isNew = false;
    await store.update(W.K.dr(ptr.ws), (d) => { d.requests = d.requests || []; if (!d.requests.some((x) => x.email === email)) { d.requests.push({ email, at: W.now() }); isNew = true; } else return null; });
    if (isNew) for (const mb of m.members) {
      const { html, text } = mail.layout({ title: `Demande d'accès à votre data room`, intro: `<p><strong>${mail.esc(email)}</strong> demande l'accès à la data room de ${mail.esc(m.name)}.</p>`, cta: "Répondre dans Insights Levée", url: `${base(req)}/app#ws=${m.id}&view=dataroom` });
      if (mail.configured() && !A.isGuest(mb.email)) await mail.send({ to: mb.email, subject: `Demande d'accès : ${email}`, html, text }).catch(() => null);
    }
  }
  // Même réponse dans tous les cas : on ne révèle pas qui a accès.
  json(res, 200, { ok: true, message: dr.requestAccess || ok ? "Si votre adresse a accès, vous allez recevoir un lien. Sinon, votre demande a été transmise à l'équipe." : "Si votre adresse a accès, vous allez recevoir un lien.", ...(ok ? r : {}) });
});
on("GET", "dr/:slug/session", async (req, res, p) => {
  const { data: ptr } = await store.getJSON(W.K.slug(p.slug));
  if (!ptr) fail(404, "Data room introuvable.");
  const m = await W.meta(ptr.ws);
  const s = A.investor(req, p.slug);
  json(res, 200, { name: m.name, email: s ? s.e : null });
});
on("GET", "dr/:slug/content", async (req, res, p) => {
  const { id, email } = await needRoom(req, p.slug);
  const c = await roomContent(id, { refresh: true });
  await W.logView(id, email, "room", "accueil");
  json(res, 200, { ...c, email });
});
on("GET", "dr/:slug/file/:src/:fid", async (req, res, p) => {
  const { id, email, dr } = await needRoom(req, p.slug);
  if (p.src === "upload") {
    const f = (dr.files || []).find((x) => x.id === p.fid);
    if (!f || !dr.sections.files) fail(404, "Document introuvable.");
    const r = await store.getRaw(W.K.file(id, f.id));
    if (!r) fail(404, "Document introuvable.");
    await W.logView(id, email, "file", f.name);
    fileHeaders(res, f.name, f.mime);
    res.statusCode = 200; return res.end(r.buf);
  }
  if (p.src === "drive") {
    const cache = await W.cache(id);
    const f = ((cache.drive && cache.drive.files) || []).find((x) => x.id === p.fid);
    if (!f || !dr.sections.drive) fail(404, "Document introuvable.");
    const d = await I.driveDownload(f);
    await W.logView(id, email, "file", f.name);
    fileHeaders(res, d.name, d.mime);
    const len = d.response.headers.get("content-length");
    if (len) res.setHeader("Content-Length", len);
    res.statusCode = 200;
    return new Promise((ok, ko) => { Readable.fromWeb(d.response.body).on("error", ko).pipe(res).on("finish", ok); });
  }
  fail(404, "Source inconnue.");
});
on("GET", "dr/:slug/notion/:pid", async (req, res, p) => {
  const { id, email, dr } = await needRoom(req, p.slug);
  const [m, cache] = [await W.meta(id), await W.cache(id)];
  const page = ((cache.notion && cache.notion.pages) || []).find((x) => x.id === p.pid);
  if (!page || !dr.sections.notion || !m.integrations.notion) fail(404, "Page introuvable.");
  const html = await I.notionPageHtml(A.decrypt(m.integrations.notion), page.id);
  await W.logView(id, email, "notion", page.title);
  json(res, 200, { title: page.title, icon: page.icon, edited: page.edited, html });
});
on("GET", "dr/:slug/report/:ym", async (req, res, p) => {
  const { id, email, dr } = await needRoom(req, p.slug);
  const [m, { data: rep }, cache] = [await W.meta(id), await store.getJSON(W.K.reports(id)), await W.cache(id)];
  const r = rep.months[p.ym];
  if (!validYm(p.ym) || !r || !(r.sentAt || r.published) || !dr.sections.reports) fail(404, "Reporting introuvable.");
  await W.logView(id, email, "report", monthLabel(p.ym));
  json(res, 200, reportView(m, rep, p.ym, cache));
});
on("POST", "dr/:slug/logout", async (req, res, p) => { if (!/^[a-z0-9-]{3,60}$/.test(p.slug)) fail(404, "Data room introuvable."); A.setCookie(res, "dr_" + p.slug, "", 0); json(res, 200, { ok: true }); });

/* Reporting partagé par lien */
on("GET", "r/:token", async (req, res, p, q) => {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(p.token)) fail(404, "Reporting introuvable.");
  const { data: s } = await store.getJSON(W.K.share(p.token));
  if (!s || !s.enabled) fail(404, "Ce reporting n'est plus partagé.");
  const [m, { data: rep }, cache] = [await W.meta(s.ws), await store.getJSON(W.K.reports(s.ws)), await W.cache(s.ws)];
  const r = rep.months[s.ym];
  if (!r || !r.shareEnabled || r.share !== p.token) fail(404, "Ce reporting n'est plus partagé.");
  const v = q.get("v");
  const who = v && r.recipients ? Object.entries(r.recipients).find(([, x]) => x.v === v) : null;
  if (who) {
    await store.update(W.K.reports(s.ws), (x) => { const rr = x.months[s.ym].recipients[who[0]]; if (rr && !rr.openedAt) rr.openedAt = W.now(); else return null; });
    await W.logView(s.ws, who[0], "report", monthLabel(s.ym));
  }
  json(res, 200, reportView(m, rep, s.ym, cache));
});

/* Tâche planifiée : rafraîchit toutes les sources une fois par jour */
on("GET", "cron", async (req, res) => {
  const want = process.env.CRON_SECRET;
  if (!want || req.headers.authorization !== `Bearer ${want}`) fail(401, "Non autorisé.");
  const metas = (await store.list("ws/")).filter((k) => /^ws\/[A-Za-z0-9]+\/meta\.json$/.test(k));
  let ok = 0, ko = 0;
  for (const k of metas) { try { await W.refresh(k.split("/")[1], { force: true }); ok++; } catch (e) { ko++; } }
  json(res, 200, { workspaces: metas.length, ok, ko });
});

module.exports = async (req, res) => {
  store.setRequest(req);
  const u = new URL(req.url, "http://x");
  const path = (u.searchParams.get("__p") || u.pathname.replace(/^\/api\/?/, "")).replace(/^\/|\/$/g, "");
  u.searchParams.delete("__p");
  try {
    if (req.method !== "GET" && req.headers["x-levee"] !== "1") fail(403, "Requête refusée.");
    if (!store.configured()) fail(503, "Stockage non configuré.");
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(path);
      if (!m) continue;
      return await r.fn(req, res, Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)])), u.searchParams);
    }
    fail(404, "Route inconnue.");
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch (x) {} return; }
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    json(res, status, { error: status >= 500 && !e.status ? "Erreur interne. Réessayez." : e.message });
  }
};
module.exports.reportView = reportView;
