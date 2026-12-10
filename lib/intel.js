// Intelligence investisseurs : la base Insights French Tech, relue sur le site public
// (mise à jour chaque lundi), mise en cache 6 heures dans la fonction.
const fs = require("fs");
const path = require("path");
const Insights = require("./vendor/insights.js");
const { build } = require("./vendor/model.js");
const { createNonDilutif } = require("./vendor/nondilutif.js");

const SITE = (process.env.INSIGHTS_URL || "https://www.insights-french-tech.com").replace(/\/$/, "");
const TTL = 6 * 3600e3;
let cache = null, loading = null;

async function fetchText(url) {
  const r = await fetch(url, { headers: { "User-Agent": "insights-levee/1.0" } });
  if (!r.ok) throw new Error(url + " : " + r.status);
  return r.text();
}

async function loadFresh() {
  let html, nd, veh;
  if (process.env.INSIGHTS_DIR) {
    const d = process.env.INSIGHTS_DIR;
    html = fs.readFileSync(path.join(d, "index.html"), "utf8");
    nd = fs.readFileSync(path.join(d, "non-dilutif", "data.js"), "utf8");
  } else {
    [html, nd] = await Promise.all([fetchText(SITE + "/"), fetchText(SITE + "/non-dilutif/data.js").catch(() => null)]);
  }
  veh = require("../data/vehicles.json");
  const INS = Insights.parse(html);
  return { M: build(INS, veh), ND: nd ? createNonDilutif(nd) : null, latest: INS.meta.latest_deal_month, at: Date.now() };
}

async function data() {
  if (cache && Date.now() - cache.at < TTL) return cache;
  if (!loading) loading = loadFresh().then((c) => { cache = c; loading = null; return c; }).catch((e) => { loading = null; if (cache) return cache; throw e; });
  return loading;
}

// Libellés proposés dans l'outil → valeurs de la base.
const SECTORS = ["IA", "SaaS", "FinTech", "MedTech", "Biotech", "HealthTech", "DeepTech", "GreenTech", "Energy", "E-commerce", "Mobility", "Industry 4.0", "Cybersécurité", "FoodTech", "PropTech", "HRTech", "AgriTech", "EdTech", "InsurTech", "Defense", "Robotics", "LegalTech", "SpaceTech", "Gaming", "Crypto & Web3"];
const STAGES = ["Pre-seed", "Seed", "Série A", "Série B", "Série C", "Growth"];
const ND_SECTOR = { IA: "numerique", SaaS: "numerique", FinTech: "numerique", "E-commerce": "numerique", HRTech: "numerique", EdTech: "numerique", LegalTech: "numerique", InsurTech: "numerique", Gaming: "numerique", "Crypto & Web3": "numerique", Cybersécurité: "deeptech", MedTech: "sante", Biotech: "sante", HealthTech: "sante", DeepTech: "deeptech", SpaceTech: "deeptech", Defense: "deeptech", Robotics: "industrie", "Industry 4.0": "industrie", GreenTech: "climat", Energy: "climat", Mobility: "climat", AgriTech: "climat", FoodTech: "impact", PropTech: "numerique" };
const ND_STAGE = { "Pre-seed": "amorcage", Seed: "seed", "Série A": "serie a", "Série B": "croissance", "Série C": "croissance", Growth: "croissance" };

const median = (a) => { a = a.filter((x) => x != null).sort((x, y) => x - y); const n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : null; };
const cleanDeal = (d) => ({ company: d.company, date: d.date, stage: d.stage_raw || d.stage, amount_eur_m: d.amount_eur_m, sector: d.sector_raw || d.sector, investors: d.investors, pitch: d.pitch });

const normTxt = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const STOP = new Set(["ventures", "venture", "capital", "partners", "partner", "fund", "funds", "fonds", "vc", "invest", "investissement", "investment", "investments", "gestion", "sas", "sa", "the", "i", "ii", "iii", "iv", "v", "vi", "group", "groupe", "management", "am", "growth", "seed", "early"]);
const coreKey = (n) => normTxt(String(n).replace(/\(.*?\)/g, " ")).split(" ").filter((w) => w && !STOP.has(w)).join(" ");
const catOf = (inv) => (inv.tag === "Business Angel" ? "angel" : /corporate|cvc/i.test(inv.type || "") ? "corporate" : inv.international ? "international" : "vc");
const CATS = { vc: "VC actif en France", eu: "Fonds en déploiement", angel: "Business angel", international: "Fonds international", corporate: "Corporate / CVC" };

// Listing complet : fonds actifs en France (tous secteurs du deck), fonds européens en déploiement,
// thèses déclarées, business angels du secteur, fonds internationaux. Dédoublonné, classé, catégorisé.
async function suggest(ws) {
  const { M, ND, latest } = await data();
  const P = (ws.deck && ws.deck.profile) || {};
  const sectors = [...new Set([ws.sector, ...(P.other_sectors || [])].filter((x) => SECTORS.includes(x)))];
  const desc = [ws.pitch, P.one_liner, (P.keywords || []).join(" ")].filter(Boolean).join(" ");
  const amt = ws.amount_m || undefined, stage = ws.stage;
  const already = new Set((P.existing_investors || []).map(coreKey).filter(Boolean));
  const map = new Map();
  const put = (key, item) => {
    const cur = map.get(key);
    if (!cur) return map.set(key, item);
    cur.score = Math.max(cur.score, item.score);
    for (const r of item.reasons) if (!cur.reasons.includes(r)) cur.reasons.push(r);
    if (!cur.examples.length) cur.examples = item.examples;
    for (const k of ["size", "thesis", "team", "country", "ticket_eur_m"]) if (cur[k] == null && item[k] != null) cur[k] = item[k];
  };
  // A. Investisseurs actifs en France, pour chaque secteur du deck (secteurs secondaires pondérés).
  sectors.forEach((sec, n) => {
    for (const r of M.findInvestors({ sector: sec, stage, amount_eur_m: amt, description: desc })) {
      const inv = r.investor;
      put(coreKey(inv.name), { name: inv.name, insightsName: inv.name, cat: catOf(inv), score: Math.round(r.score * (n ? 0.85 : 1)), type: inv.type, stages: inv.stages, ticket_eur_m: inv.ticket_eur_m, deals_12m: inv.deals_last_12m,
        reasons: n ? r.reasons.map((x) => x) : r.reasons, examples: r.example_deals || [], deploying: inv.deploying_vehicles });
    }
  });
  // B. Fonds européens en cours de déploiement (thèse, taille, ticket, équipe).
  const keys = [...map.keys()];
  for (const f of M.matchEuropeanFunds({ sectors, stage, raise_eur_m: amt, country: P.country || "France", description: desc })) {
    if (f.score < 40) continue;
    const fk = coreKey(f.name);
    const owner = keys.find((k) => k && (fk === k || fk.startsWith(k + " ")));
    const reason = `fonds en déploiement : ${f.name}${f.size ? " (" + f.size + ")" : ""}`;
    if (owner) { const it = map.get(owner); if (!it.reasons.some((r) => r.includes(f.name))) it.reasons.push(reason + (f.thesis ? ", thèse : " + f.thesis : "")); continue; }
    put(fk, { name: f.name, insightsName: f.name, cat: "eu", score: Math.round(f.score * 0.9), type: "Fonds VC", stages: f.stage, ticket_eur_m: f.ticket, size: f.size, country: f.country, thesis: f.thesis, team: (f.team || []).slice(0, 4).map((x) => x.name), reasons: f.reasons, examples: [], flags: f.flags });
  }
  // C. Thèse déclarée compatible, sans deal récent dans le secteur.
  for (const sec of sectors) for (const e of M.listInvestors({ sector: sec, stage })) {
    const k = coreKey(e.name); if (map.has(k)) continue;
    const b = M.entBrief(e);
    put(k, { name: b.name, insightsName: b.name, cat: catOf(b), score: Math.min(55, 25 + Math.min(15, (e.n12 || 0) * 2) + (b.deploying_vehicles.length ? 10 : 0)), type: b.type, stages: b.stages, ticket_eur_m: b.ticket_eur_m, deals_12m: b.deals_last_12m,
      reasons: [`thèse ou portefeuille en ${sec}`, ...(e.n12 ? [`${e.n12} deals sur 12 mois, tous secteurs`] : [])], examples: [], deploying: b.deploying_vehicles });
  }
  // D. Business angels ayant investi dans le secteur.
  const secSet = new Set(sectors);
  for (const a of M.businessAngels({})) {
    const hits = (a.recent_deals || []).filter((d) => secSet.has(d.sector));
    if (!hits.length) continue;
    put(coreKey(a.name), { name: a.name, insightsName: a.name, cat: "angel", score: Math.min(70, 30 + hits.length * 10 + (a.deals_last_12m ? 10 : 0)), type: "Business angel", stages: hits.map((d) => d.stage).filter(Boolean).join(", "), ticket_eur_m: null, deals_12m: a.deals_last_12m,
      reasons: [`${hits.length} investissement${hits.length > 1 ? "s" : ""} en ${[...new Set(hits.map((d) => d.sector))].join(", ")}`], examples: hits.slice(0, 3).map((d) => `${d.company} (${d.stage || "NC"}, ${d.date})`) });
  }
  // E. Fonds internationaux dont le focus couvre le secteur.
  const secWords = sectors.map(normTxt);
  for (const f of M.internationalFunds({})) {
    const txt = normTxt([f.focus, f.stages, f.type].join(" "));
    if (!secWords.some((w) => txt.includes(w.split(" ")[0])) && !/generalist|tous secteurs|sector agnostic/.test(txt)) continue;
    put(coreKey(f.name), { name: f.name, insightsName: f.name, cat: "international", score: Math.min(60, 30 + Math.min(20, (f.french_deals_last_12m || 0) * 4)), type: f.type || "Fonds international", stages: f.stages, ticket_eur_m: null, country: f.country, size: f.aum,
      reasons: [`${f.headquarters || f.country}${f.focus ? " · " + f.focus : ""}`.slice(0, 140), ...(f.french_deals ? [`${f.french_deals} deals en France`] : [])], examples: f.last_french_deal ? [`${f.last_french_deal.company} (${f.last_french_deal.date})`] : [] });
  }
  const funds = [...map.entries()].map(([k, x]) => ({ ...x, catLabel: CATS[x.cat], existing: already.has(k) })).sort((a, b) => b.score - a.score).slice(0, 600);
  const counts = {}; funds.forEach((f) => (counts[f.cat] = (counts[f.cat] || 0) + 1));

  let aides = [];
  if (ND) {
    const seen = new Set();
    for (const sec of sectors.length ? sectors : [undefined]) for (const a of ND.search({ stage: ND_STAGE[stage], sector: ND_SECTOR[sec], region: P.region || undefined })) {
      if (seen.has(a.id)) continue; seen.add(a.id);
      aides.push({ id: a.id, name: a.name, category: a.category, operator: a.operator, amount: a.amount, max_eur: a.max_eur, delay: a.delay, eligibility: a.eligibility, zone: a.zone, url: a.official_source, page: a.page });
    }
  }
  const since = new Date(Date.now() - 730 * 864e5).toISOString().slice(0, 7);
  const list = M.searchDeals({ sector: ws.sector, stage, since }).slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const amts = list.map((d) => d.amount_eur_m).filter((x) => x != null).sort((a, b) => a - b);
  const comps = { count: list.length, median_eur_m: median(amts), p25: median(amts.slice(0, Math.ceil(amts.length / 2))), p75: median(amts.slice(Math.floor(amts.length / 2))), recent: list.slice(0, 8).map((d) => ({ company: d.company, date: d.date, amount_eur_m: d.amount_eur_m, investors: (d.investors || []).slice(0, 4) })) };
  return { funds, counts, cats: CATS, aides, comps, sectors, data_month: latest };
}

async function investor(name) {
  const { M } = await data();
  const r = M.getInvestorFuzzy(name);
  if (!r) return null;
  return { name: r.name, type: r.type, stages: r.stages, ticket_eur_m: r.ticket_eur_m, thesis: r.thesis, focus: r.focus, deals_tracked: r.deals_tracked, deals_last_12m: r.deals_last_12m,
    deploying_funds: (r.deploying_funds || []).map((v) => ({ name: v.name, size: v.size, stage: v.stage, ticket: v.ticket, thesis: v.thesis })),
    recent_deals: (r.recent_deals || []).slice(0, 8).map(cleanDeal), coinvestors: (r.frequent_coinvestors || []).slice(0, 8) };
}

async function searchInvestors(q) {
  const { M } = await data();
  return M.listInvestors({ query: q, sort: "activity" }).slice(0, 12).map((e) => ({ name: e.name, deals: e.nb, n12: e.n12 }));
}

function slugify(s) { return String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }

module.exports = { suggest, investor, searchInvestors, SECTORS, STAGES, data };
