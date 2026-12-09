// Espaces de travail (une startup = un espace) : données, membres, synchronisation, traces de lecture.
const store = require("./store");
const A = require("./auth");
const I = require("./integrations");

const STAGES = [
  { id: "a_contacter", label: "À contacter", p: 5 },
  { id: "contacte", label: "Contacté", p: 10 },
  { id: "rdv", label: "Rendez-vous", p: 20 },
  { id: "dd", label: "Due diligence", p: 40 },
  { id: "term_sheet", label: "Term sheet", p: 75 },
  { id: "signe", label: "Signé", p: 100 },
  { id: "perdu", label: "Perdu", p: 0 },
];
const STAGE_IDS = STAGES.map((s) => s.id);

const K = {
  user: (email) => `users/${A.hash(email)}.json`,
  meta: (id) => `ws/${id}/meta.json`,
  crm: (id) => `ws/${id}/crm.json`,
  reports: (id) => `ws/${id}/reports.json`,
  dr: (id) => `ws/${id}/dataroom.json`,
  cache: (id) => `ws/${id}/cache.json`,
  views: (id) => `ws/${id}/views.json`,
  file: (id, fid) => `ws/${id}/files/${fid}`,
  slug: (slug) => `dr/${slug}.json`,
  share: (t) => `share/${t}.json`,
};

const newId = () => A.token(9).replace(/[^A-Za-z0-9]/g, "x").slice(0, 12);
const now = () => new Date().toISOString();
const str = (v, max = 500) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
const num = (v) => { if (v === "" || v == null) return null; const n = Number(String(v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const W_str = (v) => str(v, 20);
const slugify = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "startup";

async function userWorkspaces(email) { const { data } = await store.getJSON(K.user(email)); return (data && data.workspaces) || []; }
async function addUserWs(email, id) { await store.update(K.user(email), (u) => { u.email = email; u.workspaces = [...new Set([...(u.workspaces || []), id])]; }, { workspaces: [] }); }
async function removeUserWs(email, id) { await store.update(K.user(email), (u) => { u.workspaces = (u.workspaces || []).filter((x) => x !== id); }, { workspaces: [] }); }

async function meta(id) { if (!/^[A-Za-z0-9]{8,16}$/.test(id || "")) return null; return (await store.getJSON(K.meta(id))).data; }
async function member(id, email) { const m = await meta(id); return m && m.members.some((x) => x.email === email) ? m : null; }

async function create(email, b) {
  const id = newId();
  let slug = slugify(b.name) + "-" + A.token(4).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5);
  await store.putJSON(K.slug(slug), { ws: id }, { create: true });
  const m = { id, name: str(b.name, 80) || "Ma startup", website: str(b.website, 200), sector: str(b.sector, 40), stage: str(b.stage, 20), amount_m: num(b.amount_m), pitch: str(b.pitch, 400), closing_target: str(b.closing_target, 10),
    members: [{ email, role: "owner", added: now() }], slug, created: now(), integrations: {},
    ...(b.deckProfile ? { deck: { profile: require("./deck").clean(b.deckProfile), source: W_str(b.deckSource), fileName: str(b.deckFile, 160), at: now() } } : {}) };
  await store.putJSON(K.meta(id), m, { create: true });
  await store.putJSON(K.crm(id), { investors: [], activities: [] });
  await store.putJSON(K.reports(id), { months: {}, kpis: defaultKpis() });
  await store.putJSON(K.dr(id), { title: m.name, intro: "", sections: { metrics: true, reports: true, drive: true, notion: true, files: true }, requestAccess: true, access: [], requests: [], files: [] });
  await addUserWs(email, id);
  return m;
}

function defaultKpis() {
  return [
    { id: "mrr", label: "MRR", unit: "€", source: "stripe" },
    { id: "revenue", label: "Chiffre d'affaires du mois", unit: "€", source: "stripe" },
    { id: "cash", label: "Trésorerie fin de mois", unit: "€" },
    { id: "burn", label: "Burn mensuel net", unit: "€" },
    { id: "customers", label: "Clients payants", unit: "", source: "stripe" },
    { id: "headcount", label: "Équipe", unit: "personnes" },
  ];
}

// Ce que voit le navigateur du fondateur : jamais les clés, seulement leur présence.
function publicMeta(m) {
  const g = m.integrations || {};
  return { ...m, integrations: { stripe: !!g.stripe, notion: !!g.notion, drive: g.drive ? { folder: g.drive.folder } : null } };
}

async function patchMeta(id, b) {
  return store.update(K.meta(id), (m) => {
    for (const f of ["name", "website", "sector", "stage", "pitch", "closing_target"]) if (b[f] !== undefined) m[f] = str(b[f], f === "pitch" ? 400 : 200);
    if (b.amount_m !== undefined) m.amount_m = num(b.amount_m);
    if (b.deckProfile !== undefined) { const D = require("./deck"); m.deck = { ...(m.deck || {}), profile: D.clean(b.deckProfile), edited: now() }; }
    m.integrations = m.integrations || {};
    if (b.stripeKey !== undefined) m.integrations.stripe = b.stripeKey ? A.encrypt(str(b.stripeKey, 300)) : null;
    if (b.notionToken !== undefined) m.integrations.notion = b.notionToken ? A.encrypt(str(b.notionToken, 300)) : null;
    if (b.driveFolder !== undefined) {
      if (!b.driveFolder) m.integrations.drive = null;
      else { const f = I.driveFolderId(b.driveFolder); if (!f) throw Object.assign(new Error("Lien de dossier Google Drive non reconnu."), { status: 400 }); m.integrations.drive = { folder: f }; }
    }
  });
}

/* ---------- Synchronisation des sources de la data room ---------- */
const STALE = 10 * 60e3;
async function refresh(id, { force = false, only } = {}) {
  const m = await meta(id);
  if (!m) return null;
  const g = m.integrations || {};
  const { data: c0 } = await store.getJSON(K.cache(id));
  const c = c0 || {};
  const jobs = [];
  const due = (k) => (!only || only === k) && (force || !c[k] || !c[k].at || Date.now() - Date.parse(c[k].at) > STALE);
  const res = {};
  if (g.stripe && due("stripe")) jobs.push(I.stripeMetrics(A.decrypt(g.stripe)).then((v) => (res.stripe = { at: now(), metrics: v, error: null })).catch((e) => (res.stripe = { at: now(), error: e.message })));
  if (g.notion && due("notion")) jobs.push(I.notionPages(A.decrypt(g.notion)).then((v) => (res.notion = { at: now(), pages: v, error: null })).catch((e) => (res.notion = { at: now(), error: e.message })));
  if (g.drive && due("drive")) jobs.push(I.driveList(g.drive.folder).then((v) => (res.drive = { at: now(), files: v, error: null })).catch((e) => (res.drive = { at: now(), error: e.message })));
  if (!jobs.length) return c;
  await Promise.all(jobs);
  return store.update(K.cache(id), (cur) => {
    for (const [k, v] of Object.entries(res)) {
      const prev = cur[k] || {};
      // En cas d'erreur, on garde les dernières données bonnes et on note l'erreur.
      cur[k] = v.error ? { ...prev, at: v.at, error: v.error } : { ...prev, ...v };
    }
    if (res.stripe && res.stripe.metrics) {
      const ym = now().slice(0, 7);
      cur.stripe.mrr_history = { ...(cur.stripe.mrr_history || {}), [ym]: res.stripe.metrics.mrr };
      cur.stripe.customers_history = { ...(cur.stripe.customers_history || {}), [ym]: res.stripe.metrics.paying_customers };
    }
    // Déconnexion : on retire les données d'une source qui n'est plus configurée.
    if (!g.stripe) delete cur.stripe; if (!g.notion) delete cur.notion; if (!g.drive) delete cur.drive;
  }, {});
}
async function cache(id) { return (await store.getJSON(K.cache(id))).data || {}; }

/* ---------- Traces de lecture (data room, reportings) ---------- */
async function logView(id, email, what, label) {
  let addActivity = false;
  await store.update(K.views(id), (v) => {
    v.log = v.log || [];
    const last = v.log.filter((x) => x.email === email).slice(-1)[0];
    addActivity = !last || Date.now() - Date.parse(last.at) > 30 * 60e3;
    v.log.push({ email, what, label: str(label, 160), at: now() });
    if (v.log.length > 3000) v.log = v.log.slice(-3000);
  }, { log: [] });
  if (addActivity) {
    await store.update(K.crm(id), (c) => {
      const inv = c.investors.find((x) => x.contact && x.contact.email === email);
      if (!inv) return null;
      c.activities.push({ id: newId(), investorId: inv.id, type: what === "report" ? "report" : "dataroom", text: what === "report" ? `A ouvert le reporting « ${str(label, 80)} »` : `A ouvert la data room (${str(label, 80)})`, at: now(), by: "system" });
      inv.lastSeenAt = now();
    }, { investors: [], activities: [] });
  }
}

module.exports = { K, STAGES, STAGE_IDS, newId, now, str, num, slugify, userWorkspaces, addUserWs, removeUserWs, meta, member, create, publicMeta, patchMeta, refresh, cache, logView, defaultKpis };
