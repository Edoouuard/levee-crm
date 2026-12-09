// API du CRM de levée. Toutes les routes passent par /api/<route> (voir vercel.json).
const { createStore } = require("./store.js");
const sec = require("./security.js");
const M = require("./metrics.js");
const S = require("./sources.js");
const Insights = require("./insights.js");

class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }
const fail = (status, msg, extra) => { throw new HttpError(status, msg, extra); };

const STATUSES = [
  { key: "a_contacter", label: "À contacter" },
  { key: "contacte", label: "Contacté" },
  { key: "rdv", label: "Rendez-vous" },
  { key: "dd", label: "Due diligence" },
  { key: "term_sheet", label: "Term sheet" },
  { key: "engage", label: "Engagé" },
  { key: "passe", label: "A passé" },
];
const STATUS_KEYS = new Set(STATUSES.map((s) => s.key));
const DEFAULT_SECTIONS = ["Points forts", "Points d'attention", "Produit", "Équipe", "Nos demandes"];
const MAX_UPLOAD = 4.4 * 1024 * 1024;

const now = () => new Date().toISOString();
const str = (v, n = 200) => (v == null ? "" : String(v).trim().slice(0, n));
const num = (v) => { if (v === "" || v == null) return null; const n = Number(String(v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const email = (v) => { const e = str(v, 200).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : ""; };

// ---------- HTTP ----------
async function readBody(req, raw) {
  if (!raw && req.body !== undefined) return typeof req.body === "string" ? safeJSON(req.body) : req.body || {};
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_UPLOAD + 1024) fail(413, "Fichier trop lourd (4 Mo maximum). Pour les gros fichiers, passe par Google Drive."); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  return raw ? buf : safeJSON(buf.toString("utf8"));
}
const safeJSON = (s) => { try { return JSON.parse(s || "{}"); } catch (e) { fail(400, "Requête illisible."); } };
function send(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}
const cookies = (req) => Object.fromEntries(String(req.headers.cookie || "").split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf("="); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
function setSession(req, res, userId) {
  const secure = (req.headers["x-forwarded-proto"] || "") === "https" ? "; Secure" : "";
  res.setHeader("Set-Cookie", userId
    ? `sid=${encodeURIComponent(sec.signSession(userId))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}`
    : `sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}
const origin = (req) => `${req.headers["x-forwarded-proto"] || "http"}://${req.headers["x-forwarded-host"] || req.headers.host}`;

// ---------- Comptes ----------
async function currentUser(ctx) {
  if (ctx._user !== undefined) return ctx._user;
  const uid = sec.readSession(cookies(ctx.req).sid);
  ctx._user = uid ? await ctx.store.get(`users/${uid}.json`) : null;
  return ctx._user;
}
async function needUser(ctx) { const u = await currentUser(ctx); if (!u) fail(401, "Connecte-toi pour continuer."); return u; }
async function needOrg(ctx, ownerOnly) {
  const u = await needUser(ctx);
  const m = (u.orgs || []).find((o) => o.id === ctx.params.o);
  if (!m) fail(404, "Startup introuvable.");
  if (ownerOnly && m.role !== "owner") fail(403, "Réservé aux administrateurs de la startup.");
  const org = await ctx.store.get(`orgs/${m.id}/org.json`);
  if (!org) fail(404, "Startup introuvable.");
  return { user: u, org, role: m.role };
}
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name });
async function findUserByEmail(store, e) { const ix = await store.get(`emails/${sec.sha(e)}.json`); return ix ? store.get(`users/${ix.id}.json`) : null; }
async function createUser(store, { name, email: e, password }) {
  if (!e) fail(400, "Adresse email invalide.");
  if (String(password || "").length < 8) fail(400, "Le mot de passe doit faire au moins 8 caractères.");
  if (await findUserByEmail(store, e)) fail(409, "Un compte existe déjà avec cet email. Connecte-toi.");
  const u = { id: sec.id(9), email: e, name: str(name, 80) || e.split("@")[0], pw: sec.hashPassword(password), orgs: [], access: [], createdAt: now() };
  await store.put(`users/${u.id}.json`, u);
  await store.put(`emails/${sec.sha(e)}.json`, { id: u.id });
  return u;
}
async function createOrg(store, user, name) {
  const org = { id: sec.id(8), name: str(name, 80) || "Ma startup", pitch: "", sector: "", stage: "Seed", website: "", round: { target: null, stage: "Seed", closeDate: "", valuation: null, instrument: "Actions" }, integrations: {}, createdAt: now() };
  await store.put(`orgs/${org.id}/org.json`, org);
  await store.put(`index/orgs/${org.id}.json`, { id: org.id, createdAt: org.createdAt });
  user.orgs = [...(user.orgs || []), { id: org.id, role: "owner" }];
  await store.put(`users/${user.id}.json`, user);
  await store.put(`orgs/${org.id}/members/${user.id}.json`, { id: user.id, name: user.name, email: user.email, role: "owner", since: now() });
  return org;
}
function orgView(org) {
  const integ = {};
  for (const [k, v] of Object.entries(org.integrations || {})) integ[k] = { connected: !!v.enc, label: v.label || "", status: v.status || null, folder: v.folder || null, folderName: v.folderName || null };
  return { ...org, integrations: integ, googleAvailable: S.googleConfigured() };
}

// ---------- Investisseurs (CRM) ----------
function cleanInvestor(b, prev) {
  const x = { ...(prev || {}) };
  const set = (k, v) => { if (b[k] !== undefined) x[k] = v; };
  set("name", str(b.name, 120));
  set("type", str(b.type, 60));
  set("website", str(b.website, 200));
  set("status", STATUS_KEYS.has(b.status) ? b.status : x.status || "a_contacter");
  set("amount", num(b.amount));
  set("committed", num(b.committed));
  set("priority", [1, 2, 3].includes(Number(b.priority)) ? Number(b.priority) : 2);
  set("lead", !!b.lead);
  set("tags", Array.isArray(b.tags) ? b.tags.map((t) => str(t, 40)).filter(Boolean).slice(0, 12) : []);
  set("nextStep", str(b.nextStep, 300));
  set("nextDate", /^\d{4}-\d{2}-\d{2}$/.test(b.nextDate || "") ? b.nextDate : "");
  set("contacts", Array.isArray(b.contacts) ? b.contacts.slice(0, 10).map((c) => ({ name: str(c.name, 80), email: email(c.email) || str(c.email, 120), role: str(c.role, 80), linkedin: str(c.linkedin, 200), phone: str(c.phone, 40) })).filter((c) => c.name || c.email) : []);
  set("insights", b.insights && typeof b.insights === "object" ? { score: num(b.insights.score), reasons: (b.insights.reasons || []).slice(0, 8).map((r) => str(r, 160)), stages: str(b.insights.stages, 60), ticket: str(b.insights.ticket, 40), deals12m: num(b.insights.deals12m), examples: (b.insights.examples || []).slice(0, 4).map((r) => str(r, 120)) } : null);
  set("source", str(b.source, 20) || "manuel");
  if (!x.name) fail(400, "Il faut au moins un nom d'investisseur.");
  if (!x.status) x.status = "a_contacter";
  x.activity = x.activity || [];
  return x;
}

// ---------- Data room ----------
async function syncDrive(store, org) {
  const g = org.integrations && org.integrations.gdrive;
  const creds = g && g.enc && sec.decrypt(g.enc);
  if (!creds || !g.folder) return { ok: false, error: "Dossier Google Drive non choisi." };
  const files = await S.driveList(creds.refresh, g.folder);
  const existing = (await store.getAll(`orgs/${org.id}/room/`)).filter((d) => d.kind === "drive");
  const byDrive = new Map(existing.map((d) => [d.driveId, d]));
  const seen = new Set();
  for (const f of files) {
    seen.add(f.id);
    const prev = byDrive.get(f.id);
    const doc = { ...(prev || { id: sec.id(8), createdAt: now() }), kind: "drive", driveId: f.id, name: f.name, folder: f.folder, mime: f.mimeType, size: Number(f.size) || null, modifiedTime: f.modifiedTime, url: f.webViewLink };
    if (!prev || prev.modifiedTime !== doc.modifiedTime || prev.name !== doc.name || prev.folder !== doc.folder) await store.put(`orgs/${org.id}/room/${doc.id}.json`, doc);
  }
  const gone = existing.filter((d) => !seen.has(d.driveId));
  await store.del(gone.map((d) => `orgs/${org.id}/room/${d.id}.json`));
  return { ok: true, info: `${files.length} documents synchronisés`, at: now() };
}

async function streamDoc(ctx, org, doc) {
  const { res, store } = ctx;
  if (doc.kind === "link") { res.statusCode = 302; res.setHeader("Location", doc.url); return res.end(); }
  let buf, type;
  if (doc.kind === "drive") {
    const creds = sec.decrypt(((org.integrations || {}).gdrive || {}).enc || "");
    if (!creds) fail(410, "Google Drive n'est plus connecté.");
    ({ buf, type } = await S.driveFile(creds.refresh, doc.driveId, doc.mime));
  } else {
    buf = await store.getBuffer(`orgs/${org.id}/files/${doc.id}`);
    type = doc.mime || "application/octet-stream";
    if (!buf) fail(404, "Fichier introuvable.");
  }
  const ext = type === "application/pdf" && !/\.pdf$/i.test(doc.name) ? ".pdf" : "";
  res.statusCode = 200;
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(doc.name + ext)}`);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(buf);
}

// ---------- Accès investisseurs ----------
async function accessFromToken(ctx) {
  const t = await ctx.store.get(`tokens/${str(ctx.params.t, 80)}.json`);
  if (!t) fail(404, "Ce lien n'existe pas ou a été désactivé.");
  const access = await ctx.store.get(`orgs/${t.orgId}/access/${t.accessId}.json`);
  if (!access || access.revokedAt) fail(404, "Ce lien n'existe pas ou a été désactivé.");
  const org = await ctx.store.get(`orgs/${t.orgId}/org.json`);
  if (!org) fail(404, "Startup introuvable.");
  if (access.requireLogin) {
    const u = await currentUser(ctx);
    if (!u || u.id !== access.userId) fail(401, "Connecte-toi pour voir cet espace.", { needLogin: true, claimed: !!access.userId, org: org.name, email: access.userId ? "" : access.email });
  }
  return { access, org };
}
async function logView(store, orgId, access, kind, ref, refName) {
  const at = now();
  const key = `orgs/${orgId}/views/${at.replace(/\D/g, "").slice(0, 14)}-${sec.id(4)}.json`;
  await store.put(key, { accessId: access.id, name: access.name, firm: access.firm || "", kind, ref: ref || null, refName: refName || null, at });
  if (kind === "open") { access.lastSeen = at; await store.put(`orgs/${orgId}/access/${access.id}.json`, access); }
}
const canSeeDoc = (access, doc) => access.room && (access.folders === "all" || (Array.isArray(access.folders) && access.folders.includes(doc.folder)));
const canSeeUpdate = (access, u) => access.updates && u.status === "published" && (u.audience !== "selected" || (u.accessIds || []).includes(access.id));

// ---------- Routes ----------
const R = [];
const route = (method, pattern, fn) => R.push({ method, parts: pattern.split("/"), fn });

route("GET", "health", async (ctx) => ({ ok: true, store: ctx.store.kind }));

route("POST", "auth/signup", async (ctx) => {
  const b = ctx.body;
  const u = await createUser(ctx.store, { name: b.name, email: email(b.email), password: b.password });
  let org = null;
  if (b.company) org = await createOrg(ctx.store, u, b.company);
  setSession(ctx.req, ctx.res, u.id);
  return { user: publicUser(u), orgId: org && org.id };
});
route("POST", "auth/login", async (ctx) => {
  const u = await findUserByEmail(ctx.store, email(ctx.body.email));
  if (!u || !sec.checkPassword(ctx.body.password, u.pw)) fail(401, "Email ou mot de passe incorrect.");
  setSession(ctx.req, ctx.res, u.id);
  return { user: publicUser(u) };
});
route("POST", "auth/logout", async (ctx) => { setSession(ctx.req, ctx.res, null); return { ok: true }; });
route("GET", "me", async (ctx) => {
  const u = await currentUser(ctx);
  if (!u) return { user: null };
  const orgs = await Promise.all((u.orgs || []).map(async (m) => { const o = await ctx.store.get(`orgs/${m.id}/org.json`); return o && { id: o.id, name: o.name, role: m.role }; }));
  return { user: publicUser(u), orgs: orgs.filter(Boolean), investorSpaces: (u.access || []).length };
});
route("PUT", "me", async (ctx) => {
  const u = await needUser(ctx);
  if (ctx.body.name) u.name = str(ctx.body.name, 80);
  if (ctx.body.newPassword) {
    if (!sec.checkPassword(ctx.body.password, u.pw)) fail(401, "Mot de passe actuel incorrect.");
    if (String(ctx.body.newPassword).length < 8) fail(400, "Le mot de passe doit faire au moins 8 caractères.");
    u.pw = sec.hashPassword(ctx.body.newPassword);
  }
  await ctx.store.put(`users/${u.id}.json`, u);
  return { user: publicUser(u) };
});

// Startups
route("POST", "orgs", async (ctx) => { const u = await needUser(ctx); const org = await createOrg(ctx.store, u, ctx.body.name); return { org: orgView(org) }; });
route("GET", "orgs/:o", async (ctx) => { const { org, role } = await needOrg(ctx); return { org: orgView(org), role, statuses: STATUSES, metrics: M.METRICS, sectors: Insights.SECTORS, stages: Insights.STAGES }; });
route("PUT", "orgs/:o", async (ctx) => {
  const { org } = await needOrg(ctx, true);
  const b = ctx.body;
  for (const k of ["name", "website", "sector", "stage"]) if (b[k] !== undefined) org[k] = str(b[k], 120);
  if (b.pitch !== undefined) org.pitch = str(b.pitch, 600);
  if (b.round) org.round = { target: num(b.round.target), stage: str(b.round.stage, 30), closeDate: str(b.round.closeDate, 10), valuation: num(b.round.valuation), instrument: str(b.round.instrument, 40) };
  org.updatedAt = now();
  await ctx.store.put(`orgs/${org.id}/org.json`, org);
  return { org: orgView(org) };
});
route("GET", "orgs/:o/members", async (ctx) => {
  const { org } = await needOrg(ctx);
  return { members: (await ctx.store.getAll(`orgs/${org.id}/members/`)) };
});
route("POST", "orgs/:o/invites", async (ctx) => {
  const { org, user } = await needOrg(ctx, true);
  const t = sec.id(18);
  await ctx.store.put(`invites/${t}.json`, { orgId: org.id, by: user.id, createdAt: now() });
  return { link: `${origin(ctx.req)}/app/rejoindre/${t}` };
});
route("POST", "invites/:t/accept", async (ctx) => {
  const u = await needUser(ctx);
  const inv = await ctx.store.get(`invites/${str(ctx.params.t, 60)}.json`);
  if (!inv) fail(404, "Invitation expirée ou déjà utilisée.");
  if (!(u.orgs || []).some((o) => o.id === inv.orgId)) {
    u.orgs = [...(u.orgs || []), { id: inv.orgId, role: "owner" }];
    await ctx.store.put(`users/${u.id}.json`, u);
    await ctx.store.put(`orgs/${inv.orgId}/members/${u.id}.json`, { id: u.id, name: u.name, email: u.email, role: "owner", since: now() });
  }
  await ctx.store.del(`invites/${ctx.params.t}.json`);
  return { orgId: inv.orgId };
});

// CRM
route("GET", "orgs/:o/investors", async (ctx) => { const { org } = await needOrg(ctx); return { investors: await ctx.store.getAll(`orgs/${org.id}/investors/`) }; });
route("POST", "orgs/:o/investors", async (ctx) => {
  const { org, user } = await needOrg(ctx);
  const inv = cleanInvestor(ctx.body);
  inv.id = sec.id(8); inv.createdAt = now(); inv.updatedAt = inv.createdAt;
  inv.activity = [{ id: sec.id(5), kind: "system", text: "Ajouté au pipeline", date: inv.createdAt, by: user.name }];
  await ctx.store.put(`orgs/${org.id}/investors/${inv.id}.json`, inv);
  return { investor: inv };
});
route("POST", "orgs/:o/investors/import", async (ctx) => {
  const { org, user } = await needOrg(ctx);
  const rows = Array.isArray(ctx.body.rows) ? ctx.body.rows.slice(0, 1000) : [];
  const existing = new Set((await ctx.store.getAll(`orgs/${org.id}/investors/`)).map((i) => i.name.toLowerCase()));
  let added = 0, skipped = 0;
  for (const r of rows) {
    if (!r.name || existing.has(String(r.name).toLowerCase())) { skipped++; continue; }
    const inv = cleanInvestor({ ...r, source: "import", contacts: r.contact || r.email ? [{ name: r.contact, email: r.email, role: r.role }] : [] });
    inv.id = sec.id(8); inv.createdAt = now(); inv.updatedAt = inv.createdAt;
    inv.activity = [{ id: sec.id(5), kind: "system", text: "Importé depuis un fichier", date: inv.createdAt, by: user.name }];
    if (r.notes) inv.activity.push({ id: sec.id(5), kind: "note", text: str(r.notes, 2000), date: inv.createdAt, by: user.name });
    await ctx.store.put(`orgs/${org.id}/investors/${inv.id}.json`, inv);
    existing.add(inv.name.toLowerCase()); added++;
  }
  return { added, skipped };
});
route("PUT", "orgs/:o/investors/:id", async (ctx) => {
  const { org, user } = await needOrg(ctx);
  const key = `orgs/${org.id}/investors/${str(ctx.params.id, 20)}.json`;
  const prev = await ctx.store.get(key);
  if (!prev) fail(404, "Investisseur introuvable.");
  const inv = cleanInvestor(ctx.body, prev);
  if (prev.status !== inv.status) {
    const lab = (k) => (STATUSES.find((s) => s.key === k) || {}).label || k;
    inv.activity.unshift({ id: sec.id(5), kind: "system", text: `${lab(prev.status)} → ${lab(inv.status)}`, date: now(), by: user.name });
  }
  inv.updatedAt = now();
  await ctx.store.put(key, inv);
  return { investor: inv };
});
route("DELETE", "orgs/:o/investors/:id", async (ctx) => { const { org } = await needOrg(ctx); await ctx.store.del(`orgs/${org.id}/investors/${str(ctx.params.id, 20)}.json`); return { ok: true }; });
route("POST", "orgs/:o/investors/:id/activity", async (ctx) => {
  const { org, user } = await needOrg(ctx);
  const key = `orgs/${org.id}/investors/${str(ctx.params.id, 20)}.json`;
  const inv = await ctx.store.get(key);
  if (!inv) fail(404, "Investisseur introuvable.");
  const kind = ["note", "appel", "email", "rdv"].includes(ctx.body.kind) ? ctx.body.kind : "note";
  const text = str(ctx.body.text, 4000);
  if (!text) fail(400, "Note vide.");
  const date = /^\d{4}-\d{2}-\d{2}/.test(ctx.body.date || "") ? ctx.body.date : now();
  inv.activity.unshift({ id: sec.id(5), kind, text, date, by: user.name });
  inv.lastContact = kind === "note" ? inv.lastContact : date;
  inv.updatedAt = now();
  await ctx.store.put(key, inv);
  return { investor: inv };
});
route("DELETE", "orgs/:o/investors/:id/activity/:a", async (ctx) => {
  const { org } = await needOrg(ctx);
  const key = `orgs/${org.id}/investors/${str(ctx.params.id, 20)}.json`;
  const inv = await ctx.store.get(key);
  if (!inv) fail(404, "Investisseur introuvable.");
  inv.activity = inv.activity.filter((a) => a.id !== ctx.params.a);
  await ctx.store.put(key, inv);
  return { investor: inv };
});

// Données Insights French Tech
route("GET", "orgs/:o/suggestions", async (ctx) => {
  const { org } = await needOrg(ctx);
  const target = org.round && org.round.target;
  const args = { limit: 40 };
  if (org.sector) args.sector = org.sector;
  if (org.round && org.round.stage) args.stage = org.round.stage; else if (org.stage) args.stage = org.stage;
  if (target) args.amount_eur_m = Math.round((target / 1e6) * 100) / 100;
  if (org.pitch) args.description = org.pitch.slice(0, 300);
  if (ctx.query.deploying === "1") args.deploying_only = true;
  const r = await Insights.call("find_investors", args);
  const have = new Set((await ctx.store.getAll(`orgs/${org.id}/investors/`)).map((i) => i.name.toLowerCase()));
  return { criteria: args, total: r.total_candidates, items: (r.shortlist || []).map((x) => ({ ...x, inPipeline: have.has(String(x.investor.name).toLowerCase()) })) };
});
route("GET", "insights/investor", async (ctx) => {
  await needUser(ctx);
  const x = await Insights.call("get_investor", { name: str(ctx.query.name, 120) });
  if (!x || !x.name) fail(404, "Fonds introuvable dans la base.");
  const { name, type, stages, ticket_eur_m, deals_last_12m, deploying_vehicles, thesis, deploying_funds, frequent_coinvestors } = x;
  const recent_deals = (x.recent_deals || []).slice(0, 8).map((d) => ({ company: d.company, date: d.date, stage: d.stage, amount_eur_m: d.amount_eur_m, sector: d.sector }));
  return { investor: { name, type, stages, ticket_eur_m, deals_last_12m, deploying_vehicles, thesis, deploying_funds: (deploying_funds || []).map((f) => ({ name: f.name, size: f.size, team: f.team })), frequent_coinvestors, recent_deals } };
});
route("GET", "orgs/:o/non-dilutif", async (ctx) => {
  const { org } = await needOrg(ctx);
  const args = { limit: 15 };
  if (org.sector) args.sector = org.sector;
  if (org.stage) args.stage = org.stage;
  if (org.pitch) args.description = org.pitch.slice(0, 300);
  return await Insights.call("find_non_dilutive_funding", args);
});

// Chiffres
route("GET", "orgs/:o/metrics", async (ctx) => { const { org } = await needOrg(ctx); return { months: await M.list(ctx.store, org.id), defs: M.METRICS }; });
route("PUT", "orgs/:o/metrics/:month", async (ctx) => {
  const { org } = await needOrg(ctx);
  const month = str(ctx.params.month, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) fail(400, "Mois invalide.");
  const key = `orgs/${org.id}/metrics/${month}.json`;
  const cur = (await ctx.store.get(key)) || { month, values: {}, sources: {} };
  for (const [k, v] of Object.entries(ctx.body.values || {})) {
    const kk = str(k, 40).replace(/[^\w]/g, "_");
    if (!kk || ["arr", "runway", "mrr_growth"].includes(kk)) continue;
    const n = num(v);
    if (n == null) { delete cur.values[kk]; delete cur.sources[kk]; } else { cur.values[kk] = n; cur.sources[kk] = "manuel"; }
  }
  cur.updatedAt = now();
  await ctx.store.put(key, cur);
  return { months: await M.list(ctx.store, org.id) };
});
route("POST", "orgs/:o/metrics/import", async (ctx) => {
  const { org } = await needOrg(ctx);
  const by = {};
  for (const r of (ctx.body.rows || []).slice(0, 240)) {
    const m = str(r.month, 7);
    if (!/^\d{4}-\d{2}$/.test(m)) continue;
    by[m] = {};
    for (const [k, v] of Object.entries(r)) if (k !== "month" && num(v) != null) by[m][str(k, 40).replace(/[^\w]/g, "_")] = num(v);
  }
  await M.applyValues(ctx.store, org.id, "csv", by);
  return { months: await M.list(ctx.store, org.id), imported: Object.keys(by).length };
});
route("POST", "orgs/:o/sync", async (ctx) => {
  const { org } = await needOrg(ctx);
  const status = await M.syncOrg(ctx.store, org);
  if (org.integrations.gdrive && org.integrations.gdrive.folder) { try { status.gdrive = await syncDrive(ctx.store, org); } catch (e) { status.gdrive = { ok: false, error: e.message, at: now() }; } }
  for (const [k, v] of Object.entries(status)) if (org.integrations[k]) org.integrations[k].status = v;
  org.lastSync = now();
  await ctx.store.put(`orgs/${org.id}/org.json`, org);
  return { status, org: orgView(org) };
});

// Intégrations
const CRED_FIELDS = { stripe: ["key"], qonto: ["login", "secret"], pennylane: ["token"] };
route("PUT", "orgs/:o/integrations/:kind", async (ctx) => {
  const { org } = await needOrg(ctx, true);
  const kind = ctx.params.kind;
  const fields = CRED_FIELDS[kind];
  if (!fields) fail(404, "Source inconnue.");
  const creds = {};
  for (const f of fields) { creds[f] = str(ctx.body[f], 300); if (!creds[f]) fail(400, "Champ manquant : " + f); }
  if (kind === "stripe" && /^sk_/.test(creds.key)) fail(400, "Utilise une clé restreinte en lecture seule (rk_…) plutôt que la clé secrète complète.");
  let r;
  try { r = await M.SOURCES[kind](creds); } catch (e) { fail(400, "Connexion refusée. " + e.message); }
  await M.applyValues(ctx.store, org.id, kind, r.values);
  org.integrations[kind] = { enc: sec.encrypt(creds), label: kind === "stripe" ? creds.key.slice(0, 8) + "…" + creds.key.slice(-4) : kind === "qonto" ? creds.login : "jeton …" + creds.token.slice(-4), status: { ok: true, info: r.info, at: now() } };
  await ctx.store.put(`orgs/${org.id}/org.json`, org);
  return { org: orgView(org) };
});
route("DELETE", "orgs/:o/integrations/:kind", async (ctx) => {
  const { org } = await needOrg(ctx, true);
  delete org.integrations[ctx.params.kind];
  await ctx.store.put(`orgs/${org.id}/org.json`, org);
  return { org: orgView(org) };
});
route("GET", "integrations/google/start", async (ctx) => {
  const u = await needUser(ctx);
  if (!S.googleConfigured()) fail(501, "Google Drive n'est pas encore activé sur ce serveur.");
  const orgId = str(ctx.query.org, 20);
  if (!(u.orgs || []).some((o) => o.id === orgId && o.role === "owner")) fail(403, "Réservé aux administrateurs.");
  const body = `${orgId}.${u.id}.${Date.now()}`;
  ctx.res.statusCode = 302;
  ctx.res.setHeader("Location", S.googleAuthUrl(`${origin(ctx.req)}/api/integrations/google/callback`, `${body}.${sec.hmac(body)}`));
  ctx.res.end();
});
route("GET", "integrations/google/callback", async (ctx) => {
  const [orgId, uid, ts, sig] = String(ctx.query.state || "").split(".");
  const back = (msg) => { ctx.res.statusCode = 302; ctx.res.setHeader("Location", `/app/${orgId}/reglages${msg ? "?erreur=" + encodeURIComponent(msg) : "?drive=ok"}`); ctx.res.end(); };
  if (sec.hmac(`${orgId}.${uid}.${ts}`) !== sig || Date.now() - Number(ts) > 3600e3) return back("Lien de connexion expiré, recommence.");
  if (ctx.query.error) return back("Connexion Google annulée.");
  const tok = await S.googleToken({ grant_type: "authorization_code", code: str(ctx.query.code, 500), redirect_uri: `${origin(ctx.req)}/api/integrations/google/callback` });
  if (!tok.refresh_token) return back("Google n'a pas renvoyé d'accès durable. Retire l'accès dans ton compte Google puis recommence.");
  const org = await ctx.store.get(`orgs/${orgId}/org.json`);
  if (!org) return back("Startup introuvable.");
  org.integrations.gdrive = { enc: sec.encrypt({ refresh: tok.refresh_token }), label: "Google Drive", folder: null, status: null };
  await ctx.store.put(`orgs/${orgId}/org.json`, org);
  back("");
});
route("PUT", "orgs/:o/integrations/gdrive/folder", async (ctx) => {
  const { org } = await needOrg(ctx, true);
  const g = org.integrations.gdrive;
  if (!g) fail(400, "Connecte d'abord Google Drive.");
  const fid = S.folderIdFrom(ctx.body.url);
  if (!fid) fail(400, "Colle le lien du dossier Google Drive (drive.google.com/drive/folders/…).");
  g.folder = fid; g.folderName = str(ctx.body.name, 80) || "Dossier Drive";
  try { g.status = await syncDrive(ctx.store, org); } catch (e) { g.status = { ok: false, error: e.message, at: now() }; }
  await ctx.store.put(`orgs/${org.id}/org.json`, org);
  return { org: orgView(org) };
});

// Reporting mensuel
route("GET", "orgs/:o/updates", async (ctx) => { const { org } = await needOrg(ctx); return { updates: (await ctx.store.getAll(`orgs/${org.id}/updates/`)).sort((a, b) => b.month.localeCompare(a.month) || b.createdAt.localeCompare(a.createdAt)) }; });
route("POST", "orgs/:o/updates", async (ctx) => {
  const { org, user } = await needOrg(ctx);
  const month = /^\d{4}-\d{2}$/.test(ctx.body.month || "") ? ctx.body.month : new Date(Date.now() - 15 * 86400e3).toISOString().slice(0, 7);
  const all = (await ctx.store.getAll(`orgs/${org.id}/updates/`)).sort((a, b) => b.month.localeCompare(a.month));
  const last = all[0];
  const u = {
    id: sec.id(8), month, title: `${org.name} : point du mois`, intro: "",
    sections: (last ? last.sections.map((s) => s.title) : DEFAULT_SECTIONS).map((t) => ({ title: t, body: "" })),
    metricKeys: last ? last.metricKeys : ["mrr", "mrr_growth", "customers", "cash", "burn", "runway"],
    status: "draft", audience: "all", accessIds: [], createdAt: now(), by: user.name,
  };
  await ctx.store.put(`orgs/${org.id}/updates/${u.id}.json`, u);
  return { update: u };
});
route("PUT", "orgs/:o/updates/:id", async (ctx) => {
  const { org } = await needOrg(ctx);
  const key = `orgs/${org.id}/updates/${str(ctx.params.id, 20)}.json`;
  const u = await ctx.store.get(key);
  if (!u) fail(404, "Reporting introuvable.");
  const b = ctx.body;
  if (b.title !== undefined) u.title = str(b.title, 160);
  if (b.intro !== undefined) u.intro = str(b.intro, 6000);
  if (b.month && /^\d{4}-\d{2}$/.test(b.month)) u.month = b.month;
  if (Array.isArray(b.sections)) u.sections = b.sections.slice(0, 12).map((s) => ({ title: str(s.title, 80), body: str(s.body, 8000) }));
  if (Array.isArray(b.metricKeys)) u.metricKeys = b.metricKeys.map((k) => str(k, 40)).slice(0, 12);
  if (b.audience) u.audience = b.audience === "selected" ? "selected" : "all";
  if (Array.isArray(b.accessIds)) u.accessIds = b.accessIds.map((x) => str(x, 20));
  u.updatedAt = now();
  await ctx.store.put(key, u);
  return { update: u };
});
route("POST", "orgs/:o/updates/:id/publish", async (ctx) => {
  const { org } = await needOrg(ctx);
  const key = `orgs/${org.id}/updates/${str(ctx.params.id, 20)}.json`;
  const u = await ctx.store.get(key);
  if (!u) fail(404, "Reporting introuvable.");
  if (ctx.body.unpublish) { u.status = "draft"; delete u.frozen; }
  else {
    const months = (await M.list(ctx.store, org.id)).filter((m) => m.month <= u.month).slice(-12);
    u.frozen = months.map((m) => ({ month: m.month, values: Object.fromEntries(u.metricKeys.filter((k) => m.values[k] != null).map((k) => [k, m.values[k]])) }));
    u.status = "published"; u.publishedAt = now();
  }
  await ctx.store.put(key, u);
  return { update: u };
});
route("DELETE", "orgs/:o/updates/:id", async (ctx) => { const { org } = await needOrg(ctx); await ctx.store.del(`orgs/${org.id}/updates/${str(ctx.params.id, 20)}.json`); return { ok: true }; });

// Data room
route("GET", "orgs/:o/room", async (ctx) => { const { org } = await needOrg(ctx); return { docs: (await ctx.store.getAll(`orgs/${org.id}/room/`)).sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name)) }; });
route("POST", "orgs/:o/room/upload", async (ctx) => {
  const { org } = await needOrg(ctx);
  const buf = await readBody(ctx.req, true);
  if (!buf.length) fail(400, "Fichier vide.");
  if (buf.length > MAX_UPLOAD) fail(413, "Fichier trop lourd (4 Mo maximum). Pour les gros fichiers, passe par Google Drive.");
  const doc = { id: sec.id(8), kind: "file", name: str(ctx.query.name, 160) || "document", folder: str(ctx.query.folder, 80) || "Documents", mime: str(ctx.req.headers["content-type"], 100) || "application/octet-stream", size: buf.length, createdAt: now(), modifiedTime: now() };
  await ctx.store.putBuffer(`orgs/${org.id}/files/${doc.id}`, buf, doc.mime);
  await ctx.store.put(`orgs/${org.id}/room/${doc.id}.json`, doc);
  return { doc };
});
route("POST", "orgs/:o/room/link", async (ctx) => {
  const { org } = await needOrg(ctx);
  const url = str(ctx.body.url, 500);
  if (!/^https:\/\//.test(url)) fail(400, "Le lien doit commencer par https://");
  const doc = { id: sec.id(8), kind: "link", name: str(ctx.body.name, 160) || url, folder: str(ctx.body.folder, 80) || "Documents", url, createdAt: now(), modifiedTime: now() };
  await ctx.store.put(`orgs/${org.id}/room/${doc.id}.json`, doc);
  return { doc };
});
route("PUT", "orgs/:o/room/:id", async (ctx) => {
  const { org } = await needOrg(ctx);
  const key = `orgs/${org.id}/room/${str(ctx.params.id, 20)}.json`;
  const doc = await ctx.store.get(key);
  if (!doc) fail(404, "Document introuvable.");
  if (doc.kind !== "drive") { if (ctx.body.name) doc.name = str(ctx.body.name, 160); if (ctx.body.folder) doc.folder = str(ctx.body.folder, 80); }
  await ctx.store.put(key, doc);
  return { doc };
});
route("DELETE", "orgs/:o/room/:id", async (ctx) => {
  const { org } = await needOrg(ctx);
  const id = str(ctx.params.id, 20);
  await ctx.store.del([`orgs/${org.id}/room/${id}.json`, `orgs/${org.id}/files/${id}`]);
  return { ok: true };
});
route("GET", "orgs/:o/room/:id/file", async (ctx) => {
  const { org } = await needOrg(ctx);
  const doc = await ctx.store.get(`orgs/${org.id}/room/${str(ctx.params.id, 20)}.json`);
  if (!doc) fail(404, "Document introuvable.");
  return streamDoc(ctx, org, doc);
});

// Accès investisseurs
route("GET", "orgs/:o/access", async (ctx) => { const { org } = await needOrg(ctx); return { access: (await ctx.store.getAll(`orgs/${org.id}/access/`)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }; });
route("POST", "orgs/:o/access", async (ctx) => {
  const { org } = await needOrg(ctx);
  const b = ctx.body;
  const a = { id: sec.id(8), token: sec.id(18), investorId: str(b.investorId, 20) || null, name: str(b.name, 120), firm: str(b.firm, 120), email: email(b.email), room: b.room !== false, updates: b.updates !== false, metrics: b.metrics !== false, folders: Array.isArray(b.folders) ? b.folders.map((f) => str(f, 80)) : "all", requireLogin: !!b.requireLogin, userId: null, createdAt: now() };
  if (!a.name && !a.firm) fail(400, "Indique le nom de l'investisseur.");
  await ctx.store.put(`orgs/${org.id}/access/${a.id}.json`, a);
  await ctx.store.put(`tokens/${a.token}.json`, { orgId: org.id, accessId: a.id });
  return { access: a };
});
route("PUT", "orgs/:o/access/:id", async (ctx) => {
  const { org } = await needOrg(ctx);
  const key = `orgs/${org.id}/access/${str(ctx.params.id, 20)}.json`;
  const a = await ctx.store.get(key);
  if (!a) fail(404, "Accès introuvable.");
  const b = ctx.body;
  for (const k of ["room", "updates", "metrics", "requireLogin"]) if (b[k] !== undefined) a[k] = !!b[k];
  if (b.folders !== undefined) a.folders = Array.isArray(b.folders) ? b.folders.map((f) => str(f, 80)) : "all";
  if (b.revoke) { a.revokedAt = now(); await ctx.store.del(`tokens/${a.token}.json`); }
  if (b.regenerate) { await ctx.store.del(`tokens/${a.token}.json`); a.token = sec.id(18); delete a.revokedAt; await ctx.store.put(`tokens/${a.token}.json`, { orgId: org.id, accessId: a.id }); }
  await ctx.store.put(key, a);
  return { access: a };
});
route("GET", "orgs/:o/views", async (ctx) => {
  const { org } = await needOrg(ctx);
  const items = (await ctx.store.list(`orgs/${org.id}/views/`)).sort((a, b) => b.key.localeCompare(a.key)).slice(0, 1500);
  const views = [];
  for (let i = 0; i < items.length; i += 30) views.push(...(await Promise.all(items.slice(i, i + 30).map((x) => ctx.store.get(x.key)))).filter(Boolean));
  return { views };
});

// Espace investisseur (lien privé)
route("GET", "v/:t", async (ctx) => {
  const { access, org } = await accessFromToken(ctx);
  const [updates, docs, months] = await Promise.all([
    access.updates ? ctx.store.getAll(`orgs/${org.id}/updates/`) : [],
    access.room ? ctx.store.getAll(`orgs/${org.id}/room/`) : [],
    access.metrics ? M.list(ctx.store, org.id) : [],
  ]);
  if (ctx.query.track !== "0") await logView(ctx.store, org.id, access, "open");
  const u = await currentUser(ctx);
  return {
    org: { name: org.name, pitch: org.pitch, website: org.website, sector: org.sector, stage: org.stage, round: org.round, lastSync: org.lastSync || null },
    access: { name: access.name, firm: access.firm, requireLogin: access.requireLogin, claimed: !!access.userId, mine: !!(u && u.id === access.userId) },
    user: u ? publicUser(u) : null,
    defs: M.METRICS,
    metrics: months.slice(-13),
    updates: updates.filter((x) => canSeeUpdate(access, x)).sort((a, b) => b.month.localeCompare(a.month)).map((x) => ({ id: x.id, month: x.month, title: x.title, publishedAt: x.publishedAt })),
    docs: docs.filter((d) => canSeeDoc(access, d)).sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name)).map((d) => ({ id: d.id, name: d.name, folder: d.folder, kind: d.kind, size: d.size, modifiedTime: d.modifiedTime, mime: d.mime })),
  };
});
route("GET", "v/:t/updates/:id", async (ctx) => {
  const { access, org } = await accessFromToken(ctx);
  const u = await ctx.store.get(`orgs/${org.id}/updates/${str(ctx.params.id, 20)}.json`);
  if (!u || !canSeeUpdate(access, u)) fail(404, "Reporting introuvable.");
  await logView(ctx.store, org.id, access, "update", u.id, u.title);
  return { update: { id: u.id, month: u.month, title: u.title, intro: u.intro, sections: u.sections.filter((s) => s.body), metricKeys: u.metricKeys, frozen: u.frozen || [], publishedAt: u.publishedAt }, defs: M.METRICS, org: { name: org.name } };
});
route("GET", "v/:t/docs/:id", async (ctx) => {
  const { access, org } = await accessFromToken(ctx);
  const doc = await ctx.store.get(`orgs/${org.id}/room/${str(ctx.params.id, 20)}.json`);
  if (!doc || !canSeeDoc(access, doc)) fail(404, "Document introuvable.");
  await logView(ctx.store, org.id, access, "doc", doc.id, doc.name);
  return streamDoc(ctx, org, doc);
});
route("POST", "v/:t/account", async (ctx) => {
  const t = await ctx.store.get(`tokens/${str(ctx.params.t, 80)}.json`);
  if (!t) fail(404, "Ce lien n'existe pas ou a été désactivé.");
  const key = `orgs/${t.orgId}/access/${t.accessId}.json`;
  const access = await ctx.store.get(key);
  if (!access || access.revokedAt) fail(404, "Ce lien n'existe pas ou a été désactivé.");
  let u = await currentUser(ctx);
  const b = ctx.body;
  if (!u) {
    const e = email(b.email);
    const existing = e && (await findUserByEmail(ctx.store, e));
    if (existing) { if (!sec.checkPassword(b.password, existing.pw)) fail(401, "Email ou mot de passe incorrect."); u = existing; }
    else u = await createUser(ctx.store, { name: b.name || access.name, email: e, password: b.password });
  }
  if (access.userId && access.userId !== u.id) fail(403, "Cet espace est déjà rattaché à un autre compte.");
  access.userId = u.id; if (!access.email) access.email = u.email;
  await ctx.store.put(key, access);
  if (!(u.access || []).some((x) => x.accessId === access.id)) { u.access = [...(u.access || []), { orgId: t.orgId, accessId: access.id }]; await ctx.store.put(`users/${u.id}.json`, u); }
  setSession(ctx.req, ctx.res, u.id);
  return { ok: true };
});
route("GET", "portal", async (ctx) => {
  const u = await needUser(ctx);
  const spaces = [];
  for (const x of u.access || []) {
    const a = await ctx.store.get(`orgs/${x.orgId}/access/${x.accessId}.json`);
    const o = a && !a.revokedAt && (await ctx.store.get(`orgs/${x.orgId}/org.json`));
    if (o) spaces.push({ token: a.token, org: o.name, pitch: o.pitch, sector: o.sector, stage: o.stage, lastSync: o.lastSync || null });
  }
  return { user: publicUser(u), spaces };
});

// ---------- Point d'entrée ----------
function match(method, path) {
  const parts = path.split("/").filter(Boolean);
  for (const r of R) {
    if (r.method !== method || r.parts.length !== parts.length) continue;
    const params = {}; let ok = true;
    for (let i = 0; i < parts.length; i++) {
      if (r.parts[i].startsWith(":")) params[r.parts[i].slice(1)] = decodeURIComponent(parts[i]);
      else if (r.parts[i] !== parts[i]) { ok = false; break; }
    }
    if (ok) return { fn: r.fn, params };
  }
  return null;
}

async function handler(req, res) {
  const url = new URL(req.url, "http://x");
  const path = (url.searchParams.get("route") || url.pathname.replace(/^\/api\/?/, "")).replace(/^\/+|\/+$/g, "");
  const m = match(req.method, path);
  if (!m) return send(res, 404, { error: "Route inconnue." });
  if (req.method !== "GET" && req.method !== "HEAD") {
    const o = req.headers.origin;
    if (o && o !== origin(req)) return send(res, 403, { error: "Origine refusée." });
  }
  const query = Object.fromEntries(url.searchParams);
  const ctx = { req, res, params: m.params, query, store: createStore(req) };
  try {
    const isUpload = path.endsWith("/room/upload");
    ctx.body = req.method === "POST" || req.method === "PUT" ? (isUpload ? null : await readBody(req)) : {};
    const out = await m.fn(ctx);
    if (!res.writableEnded) send(res, 200, out === undefined ? { ok: true } : out);
  } catch (e) {
    if (res.writableEnded) return;
    if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...(e.extra || {}) });
    console.error("[api]", path, e);
    send(res, 500, { error: "Erreur serveur : " + String(e.message || e).slice(0, 200) });
  }
}

module.exports = { handler, syncDrive, STATUSES };
