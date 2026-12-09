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

async function suggest(ws) {
  const { M, ND, latest } = await data();
  const funds = M.findInvestors({ sector: ws.sector, stage: ws.stage, amount_eur_m: ws.amount_m || undefined, description: ws.pitch || undefined })
    .slice(0, 60).map((r) => ({ score: r.score, ...r.investor, reasons: r.reasons, examples: r.example_deals }));
  let aides = [];
  if (ND) aides = ND.search({ stage: ND_STAGE[ws.stage], sector: ND_SECTOR[ws.sector] }).slice(0, 30)
    .map((a) => ({ id: a.id, name: a.name, category: a.category, operator: a.operator, amount: a.amount, max_eur: a.max_eur, delay: a.delay, eligibility: a.eligibility, url: a.official_source, page: a.page }));
  // Comparables : tours du même stade et secteur sur 24 mois.
  const since = new Date(Date.now() - 730 * 864e5).toISOString().slice(0, 7);
  const list = M.searchDeals({ sector: ws.sector, stage: ws.stage, since }).slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const amts = list.map((d) => d.amount_eur_m).filter((x) => x != null);
  const comps = { count: list.length, median_eur_m: median(amts), p25: median(amts.slice().sort((a, b) => a - b).slice(0, Math.ceil(amts.length / 2))), p75: median(amts.slice().sort((a, b) => a - b).slice(Math.floor(amts.length / 2))), recent: list.slice(0, 8).map((d) => ({ company: d.company, date: d.date, amount_eur_m: d.amount_eur_m, investors: (d.investors || []).slice(0, 4) })) };
  return { funds, aides, comps, data_month: latest };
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
