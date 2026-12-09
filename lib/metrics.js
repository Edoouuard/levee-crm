// Chiffres mensuels : fusion des sources, valeurs dérivées (ARR, runway, croissance).
const S = require("./sources.js");
const { decrypt } = require("./security.js");

const METRICS = [
  { key: "mrr", label: "MRR", unit: "€" },
  { key: "arr", label: "ARR", unit: "€", derived: true },
  { key: "mrr_growth", label: "Croissance MRR", unit: "%", derived: true },
  { key: "revenue", label: "Chiffre d'affaires encaissé", unit: "€" },
  { key: "customers", label: "Clients", unit: "" },
  { key: "cash", label: "Trésorerie", unit: "€" },
  { key: "burn", label: "Burn net", unit: "€" },
  { key: "cash_in", label: "Encaissements", unit: "€" },
  { key: "cash_out", label: "Décaissements", unit: "€" },
  { key: "runway", label: "Runway", unit: "mois", derived: true },
  { key: "headcount", label: "Effectif", unit: "" },
];
const MANUAL = new Set(["manuel", "csv"]);
const SOURCES = { stripe: S.stripe, qonto: S.qonto, pennylane: S.pennylane };

async function applyValues(store, orgId, source, byMonth) {
  for (const [month, vals] of Object.entries(byMonth)) {
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const key = `orgs/${orgId}/metrics/${month}.json`;
    const cur = (await store.get(key)) || { month, values: {}, sources: {} };
    let changed = false;
    for (const [k, v] of Object.entries(vals)) {
      if (v == null || v === "" || Number.isNaN(Number(v))) continue;
      if (!MANUAL.has(source) && MANUAL.has(cur.sources[k])) continue; // une saisie manuelle prime
      if (cur.values[k] === Number(v) && cur.sources[k] === source) continue;
      cur.values[k] = Number(v); cur.sources[k] = source; changed = true;
    }
    if (changed) { cur.updatedAt = new Date().toISOString(); await store.put(key, cur); }
  }
}

async function list(store, orgId) {
  const rows = (await store.getAll(`orgs/${orgId}/metrics/`)).sort((a, b) => a.month.localeCompare(b.month));
  rows.forEach((r, i) => {
    const v = r.values;
    for (const k of ["arr", "mrr_growth", "runway"]) delete v[k];
    if (v.mrr != null) v.arr = Math.round(v.mrr * 12);
    const prev = rows[i - 1] && rows[i - 1].values;
    if (v.mrr != null && prev && prev.mrr) v.mrr_growth = Math.round(((v.mrr - prev.mrr) / prev.mrr) * 1000) / 10;
    if (v.cash != null) {
      const burns = rows.slice(Math.max(0, i - 2), i + 1).map((x) => x.values.burn).filter((b) => b > 0);
      if (burns.length) v.runway = Math.round((v.cash / (burns.reduce((a, b) => a + b, 0) / burns.length)) * 10) / 10;
    }
  });
  return rows;
}

// Synchronise toutes les sources connectées d'une startup. Renvoie l'état par source.
async function syncOrg(store, org) {
  const status = {};
  for (const [name, fn] of Object.entries(SOURCES)) {
    const integ = org.integrations && org.integrations[name];
    if (!integ || !integ.enc) continue;
    const creds = decrypt(integ.enc);
    if (!creds) { status[name] = { ok: false, error: "Clé illisible : reconnecte la source." }; continue; }
    try {
      const r = await fn(creds);
      await applyValues(store, org.id, name, r.values);
      status[name] = { ok: true, info: r.info, at: new Date().toISOString() };
    } catch (e) {
      status[name] = { ok: false, error: e.message.slice(0, 300), at: new Date().toISOString() };
    }
  }
  return status;
}

module.exports = { METRICS, applyValues, list, syncOrg, SOURCES };
