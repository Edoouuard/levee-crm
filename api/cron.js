// Tâche quotidienne (vercel.json → crons) : resynchronise Stripe, Qonto, Pennylane et Google Drive
// pour chaque startup qui a branché au moins une source.
const { createStore } = require("../lib/store.js");
const M = require("../lib/metrics.js");
const { syncDrive } = require("../lib/app.js");

module.exports = async (req, res) => {
  const want = process.env.CRON_SECRET;
  if (want && req.headers.authorization !== `Bearer ${want}`) { res.statusCode = 401; return res.end("non autorisé"); }
  const store = createStore(req);
  const orgs = (await store.list("index/orgs/")).map((x) => x.key.split("/").pop().replace(".json", ""));
  const report = {};
  for (const id of orgs) {
    const org = await store.get(`orgs/${id}/org.json`);
    if (!org || !Object.keys(org.integrations || {}).length) continue;
    try {
      const status = await M.syncOrg(store, org);
      if (org.integrations.gdrive && org.integrations.gdrive.folder) { try { status.gdrive = await syncDrive(store, org); } catch (e) { status.gdrive = { ok: false, error: e.message }; } }
      for (const [k, v] of Object.entries(status)) if (org.integrations[k]) org.integrations[k].status = v;
      org.lastSync = new Date().toISOString();
      await store.put(`orgs/${id}/org.json`, org);
      report[id] = Object.fromEntries(Object.entries(status).map(([k, v]) => [k, v.ok]));
    } catch (e) { report[id] = { error: e.message }; }
  }
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ synced: Object.keys(report).length, report }));
};
