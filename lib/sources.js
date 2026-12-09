// Connecteurs de données : Stripe (revenus), Qonto et Pennylane (trésorerie), Google Drive (documents).
// Chaque connecteur renvoie des valeurs par mois « AAAA-MM » : { "2026-11": { mrr: 12000, ... } }.

const monthOf = (d) => new Date(d).toISOString().slice(0, 7);
function lastMonths(n) {
  const out = [], d = new Date();
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return out;
}
const round = (x) => Math.round(x * 100) / 100;

async function getJSON(url, headers, what) {
  const r = await fetch(url, { headers });
  const txt = await r.text();
  let j = null; try { j = JSON.parse(txt); } catch (e) {}
  if (!r.ok) {
    const msg = (j && (j.error && (j.error.message || j.error) || j.message || (j.errors && JSON.stringify(j.errors)))) || txt.slice(0, 160);
    const err = new Error(`${what} : ${r.status} ${typeof msg === "string" ? msg : JSON.stringify(msg)}`);
    err.status = r.status;
    throw err;
  }
  return j;
}

// ---------- Stripe ----------
// Clé restreinte en lecture seule conseillée (rk_live_…) avec accès Subscriptions, Invoices, Customers.
const PER_MONTH = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 };
async function stripe({ key }) {
  const H = { Authorization: `Bearer ${key}` };
  const api = "https://api.stripe.com/v1/";
  const all = async (path, params) => {
    const out = []; let after = null;
    for (let i = 0; i < 50; i++) {
      const q = new URLSearchParams({ limit: "100", ...params }); if (after) q.set("starting_after", after);
      const j = await getJSON(api + path + "?" + q, H, "Stripe");
      out.push(...j.data);
      if (!j.has_more || !j.data.length) break;
      after = j.data[j.data.length - 1].id;
    }
    return out;
  };
  const subs = await all("subscriptions", { status: "active" });
  let mrr = 0; const customers = new Set(); const currencies = {};
  for (const s of subs) {
    customers.add(s.customer);
    for (const it of (s.items && s.items.data) || []) {
      const p = it.price || it.plan || {};
      const rec = p.recurring || { interval: p.interval, interval_count: p.interval_count };
      const unit = p.unit_amount != null ? p.unit_amount : (p.amount || 0);
      const per = (PER_MONTH[rec.interval] || 1) / (rec.interval_count || 1);
      const v = (unit / 100) * (it.quantity || 1) * per;
      mrr += v; currencies[p.currency] = (currencies[p.currency] || 0) + v;
    }
  }
  const months = lastMonths(12);
  const since = Math.floor(Date.UTC(+months[0].slice(0, 4), +months[0].slice(5) - 1, 1) / 1000);
  const invoices = await all("invoices", { status: "paid", "created[gte]": String(since) });
  const byMonth = {};
  for (const m of months) byMonth[m] = {};
  for (const inv of invoices) {
    const m = monthOf((inv.status_transitions && inv.status_transitions.paid_at || inv.created) * 1000);
    if (!byMonth[m]) continue;
    byMonth[m].revenue = round((byMonth[m].revenue || 0) + (inv.amount_paid || 0) / 100);
  }
  const cur = months[months.length - 1];
  byMonth[cur].mrr = round(mrr);
  byMonth[cur].customers = customers.size;
  const currency = Object.keys(currencies).sort((a, b) => currencies[b] - currencies[a])[0] || "eur";
  return { values: byMonth, info: `${subs.length} abonnements actifs, devise ${currency.toUpperCase()}` };
}

// ---------- Qonto ----------
// Identifiant + clé secrète : Qonto → Paramètres → Intégrations & partenariats → Clé API.
async function qonto({ login, secret }) {
  const H = { Authorization: `${login}:${secret}` };
  const base = "https://thirdparty.qonto.com/v2/";
  const org = await getJSON(base + "organization", H, "Qonto");
  const accounts = ((org.organization || org).bank_accounts || []).filter((a) => a.status !== "closed");
  const cash = accounts.reduce((s, a) => s + (Number(a.balance) || Number(a.balance_cents) / 100 || 0), 0);
  const months = lastMonths(12);
  const from = months[0] + "-01T00:00:00.000Z";
  const byMonth = {}; for (const m of months) byMonth[m] = { _in: 0, _out: 0 };
  for (const a of accounts) {
    for (let page = 1; page < 200; page++) {
      const q = new URLSearchParams({ bank_account_id: a.id, settled_at_from: from, per_page: "100", current_page: String(page) });
      q.append("status[]", "completed");
      const j = await getJSON(base + "transactions?" + q, H, "Qonto");
      for (const t of j.transactions || []) {
        const m = monthOf(t.settled_at || t.emitted_at);
        if (!byMonth[m]) continue;
        const amt = Number(t.amount) || 0;
        // Les virements entre comptes de la même entreprise ne comptent pas.
        if (t.operation_type === "transfer" && /interne|internal/i.test(t.label || "")) continue;
        if (t.side === "credit") byMonth[m]._in += amt; else byMonth[m]._out += amt;
      }
      const meta = j.meta || {};
      if (!meta.next_page) break;
    }
  }
  for (const m of months) finishFlows(byMonth[m]);
  byMonth[months[months.length - 1]].cash = round(cash);
  return { values: byMonth, info: `${accounts.length} compte(s) bancaire(s)` };
}

// ---------- Pennylane ----------
// Jeton d'API v2 (Paramètres → Connectivité → Développeurs), droits « transactions » en lecture.
async function pennylane({ token }) {
  const H = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  const base = "https://app.pennylane.com/api/external/v2/";
  const months = lastMonths(12);
  const byMonth = {}; for (const m of months) byMonth[m] = { _in: 0, _out: 0 };
  const filter = JSON.stringify([{ field: "date", operator: "gteq", value: months[0] + "-01" }]);
  let cursor = null, n = 0;
  for (let i = 0; i < 200; i++) {
    const q = new URLSearchParams({ limit: "100", filter }); if (cursor) q.set("cursor", cursor);
    const j = await getJSON(base + "transactions?" + q, H, "Pennylane");
    for (const t of j.items || []) {
      const m = String(t.date || "").slice(0, 7);
      if (!byMonth[m]) continue;
      const amt = Number(t.amount) || 0; n++;
      if (amt >= 0) byMonth[m]._in += amt; else byMonth[m]._out += -amt;
    }
    if (!j.has_more || !j.next_cursor) break;
    cursor = j.next_cursor;
  }
  for (const m of months) finishFlows(byMonth[m]);
  return { values: byMonth, info: `${n} transactions bancaires sur 12 mois` };
}

function finishFlows(v) {
  v.cash_in = round(v._in); v.cash_out = round(v._out);
  v.burn = round(Math.max(0, v._out - v._in));
  delete v._in; delete v._out;
}

// ---------- Google Drive ----------
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
function googleConfigured() { return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET); }
function googleAuthUrl(redirect, state) {
  const q = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: "code", scope: GOOGLE_SCOPE, access_type: "offline", prompt: "consent", state });
  return "https://accounts.google.com/o/oauth2/v2/auth?" + q;
}
async function googleToken(params) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, ...params }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Google : " + (j.error_description || j.error || r.status));
  return j;
}
const driveAccess = async (refresh) => (await googleToken({ grant_type: "refresh_token", refresh_token: refresh })).access_token;
const folderIdFrom = (s) => { const m = String(s || "").match(/folders\/([\w-]{10,})/) || String(s || "").match(/[?&]id=([\w-]{10,})/) || String(s || "").match(/^([\w-]{20,})$/); return m ? m[1] : null; };

async function driveList(refresh, rootId) {
  const tok = await driveAccess(refresh);
  const H = { Authorization: `Bearer ${tok}` };
  const files = [];
  const walk = async (fid, folder, depth) => {
    let pageToken = null;
    do {
      const q = new URLSearchParams({ q: `'${fid}' in parents and trashed=false`, fields: "nextPageToken,files(id,name,mimeType,modifiedTime,size,webViewLink)", pageSize: "200", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
      if (pageToken) q.set("pageToken", pageToken);
      const j = await getJSON("https://www.googleapis.com/drive/v3/files?" + q, H, "Google Drive");
      for (const f of j.files || []) {
        if (f.mimeType === "application/vnd.google-apps.folder") { if (depth < 3) await walk(f.id, folder ? folder + " / " + f.name : f.name, depth + 1); }
        else files.push({ ...f, folder: folder || "Documents" });
      }
      pageToken = j.nextPageToken;
    } while (pageToken);
  };
  await walk(rootId, "", 0);
  return files;
}

const EXPORT = { "application/vnd.google-apps.document": "application/pdf", "application/vnd.google-apps.spreadsheet": "application/pdf", "application/vnd.google-apps.presentation": "application/pdf", "application/vnd.google-apps.drawing": "application/pdf" };
async function driveFile(refresh, fileId, mime) {
  const tok = await driveAccess(refresh);
  const H = { Authorization: `Bearer ${tok}` };
  const url = EXPORT[mime]
    ? `https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=${encodeURIComponent(EXPORT[mime])}`
    : `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`;
  const r = await fetch(url, { headers: H });
  if (!r.ok) throw new Error("Google Drive : " + r.status);
  return { buf: Buffer.from(await r.arrayBuffer()), type: EXPORT[mime] || r.headers.get("content-type") || "application/octet-stream" };
}

module.exports = { stripe, qonto, pennylane, lastMonths, googleConfigured, googleAuthUrl, googleToken, driveList, driveFile, folderIdFrom };
