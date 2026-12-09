// Connexions de la data room : Google Drive (compte de service), Stripe (clé restreinte en lecture),
// Notion (intégration interne). Chaque fonction lève une erreur lisible en français.
const crypto = require("crypto");

async function j(r, what) {
  const t = await r.text();
  let o; try { o = JSON.parse(t); } catch (e) { o = null; }
  if (!r.ok) {
    const msg = (o && (o.error && (o.error.message || o.error_description || o.error) || o.message)) || t.slice(0, 160);
    throw new Error(`${what} : ${typeof msg === "string" ? msg : JSON.stringify(msg)}`);
  }
  return o;
}

/* ---------- Google Drive ---------- */
function serviceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try { const o = JSON.parse(raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8")); return o.client_email && o.private_key ? o : null; } catch (e) { return null; }
}
let gTok = null;
async function googleToken() {
  if (gTok && gTok.exp > Date.now() + 60e3) return gTok.v;
  const sa = serviceAccount();
  if (!sa) throw new Error("Google Drive n'est pas encore activé sur ce serveur (GOOGLE_SERVICE_ACCOUNT_JSON).");
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = enc({ alg: "RS256", typ: "JWT" }) + "." + enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const sig = crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + sig }) });
  const o = await j(r, "Google");
  gTok = { v: o.access_token, exp: Date.now() + o.expires_in * 1000 };
  return gTok.v;
}
function driveFolderId(input) {
  const s = String(input || "").trim();
  const m = s.match(/folders\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || s.match(/^([A-Za-z0-9_-]{10,})$/);
  return m ? m[1] : null;
}
const FOLDER = "application/vnd.google-apps.folder";
async function driveChildren(tok, id) {
  const out = []; let page = "";
  do {
    const q = new URLSearchParams({ q: `'${id}' in parents and trashed = false`, fields: "nextPageToken,files(id,name,mimeType,modifiedTime,size)", pageSize: "200", orderBy: "folder,name", supportsAllDrives: "true", includeItemsFromAllDrives: "true", ...(page ? { pageToken: page } : {}) });
    const o = await j(await fetch("https://www.googleapis.com/drive/v3/files?" + q, { headers: { Authorization: "Bearer " + tok } }), "Google Drive");
    out.push(...o.files); page = o.nextPageToken || "";
  } while (page && out.length < 1000);
  return out;
}
// Dossier racine → fichiers groupés par sous-dossier (deux niveaux).
async function driveList(folderId) {
  const tok = await googleToken();
  const files = [];
  const walk = async (id, section, depth) => {
    for (const f of await driveChildren(tok, id)) {
      if (f.mimeType === FOLDER) { if (depth < 2) await walk(f.id, section ? section + " / " + f.name : f.name, depth + 1); }
      else files.push({ id: f.id, name: f.name, mime: f.mimeType, modified: f.modifiedTime, size: f.size ? Number(f.size) : null, section: section || "Documents" });
    }
  };
  await walk(folderId, "", 0);
  return files;
}
const EXPORT = { "application/vnd.google-apps.document": "application/pdf", "application/vnd.google-apps.spreadsheet": "application/pdf", "application/vnd.google-apps.presentation": "application/pdf", "application/vnd.google-apps.drawing": "application/pdf" };
async function driveDownload(file) {
  const tok = await googleToken();
  const exp = EXPORT[file.mime];
  const url = exp ? `https://www.googleapis.com/drive/v3/files/${file.id}/export?mimeType=${encodeURIComponent(exp)}` : `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media&supportsAllDrives=true`;
  const r = await fetch(url, { headers: { Authorization: "Bearer " + tok } });
  if (!r.ok) throw new Error("Google Drive : fichier illisible (" + r.status + ")");
  return { response: r, mime: exp || file.mime, name: exp ? file.name.replace(/\.[a-z0-9]{2,5}$/i, "") + ".pdf" : file.name };
}

/* ---------- Stripe ---------- */
async function stripeList(key, path, params, maxPages = 25) {
  const out = []; let after = null;
  for (let i = 0; i < maxPages; i++) {
    const q = new URLSearchParams({ limit: "100", ...params, ...(after ? { starting_after: after } : {}) });
    const o = await j(await fetch(`https://api.stripe.com/v1/${path}?${q}`, { headers: { Authorization: "Bearer " + key } }), "Stripe");
    out.push(...o.data);
    if (!o.has_more || !o.data.length) break;
    after = o.data[o.data.length - 1].id;
  }
  return out;
}
const monthly = (price, qty) => {
  const r = price && price.recurring; if (!r || price.unit_amount == null) return 0;
  const a = price.unit_amount * (qty || 1), n = r.interval_count || 1;
  return r.interval === "month" ? a / n : r.interval === "year" ? a / 12 / n : r.interval === "week" ? (a * 52) / 12 / n : r.interval === "day" ? (a * 365) / 12 / n : 0;
};
async function stripeMetrics(key) {
  if (!/^(rk|sk)_(live|test)_/.test(key || "")) throw new Error("Stripe : clé invalide (attendu rk_live_… en lecture seule).");
  const subs = await stripeList(key, "subscriptions", { status: "active" });
  const cur = {}; let mrrC = 0; const customers = new Set();
  for (const s of subs) {
    const c = s.currency || "eur"; cur[c] = (cur[c] || 0) + 1;
    for (const it of (s.items && s.items.data) || []) mrrC += monthly(it.price, it.quantity);
    customers.add(typeof s.customer === "string" ? s.customer : s.customer && s.customer.id);
  }
  const since = Math.floor(new Date(new Date().getFullYear(), new Date().getMonth() - 12, 1).getTime() / 1000);
  const charges = await stripeList(key, "charges", { "created[gte]": String(since) }, 40);
  const byMonth = {};
  for (const ch of charges) {
    if (ch.status !== "succeeded" || !ch.paid) continue;
    const ym = new Date(ch.created * 1000).toISOString().slice(0, 7);
    byMonth[ym] = (byMonth[ym] || 0) + ((ch.amount_captured ?? ch.amount) - (ch.amount_refunded || 0));
  }
  const currency = Object.entries(cur).sort((a, b) => b[1] - a[1])[0]?.[0] || (charges[0] && charges[0].currency) || "eur";
  const eur = (c) => Math.round(c) / 100;
  return { currency: currency.toUpperCase(), mrr: eur(mrrC), arr: eur(mrrC * 12), active_subscriptions: subs.length, paying_customers: customers.size, revenue_by_month: Object.fromEntries(Object.entries(byMonth).sort().map(([k, v]) => [k, eur(v)])), partial: charges.length >= 4000 };
}

/* ---------- Notion ---------- */
const NV = "2022-06-28";
const nh = (tok) => ({ Authorization: "Bearer " + tok, "Notion-Version": NV, "Content-Type": "application/json" });
const plain = (rt) => (rt || []).map((t) => t.plain_text).join("");
function pageTitle(p) {
  for (const v of Object.values(p.properties || {})) if (v.type === "title") return plain(v.title) || "Sans titre";
  return "Sans titre";
}
async function notionPages(tok) {
  if (!/^(secret_|ntn_)/.test(tok || "")) throw new Error("Notion : jeton invalide (attendu ntn_… ou secret_…).");
  const out = []; let cursor;
  for (let i = 0; i < 5; i++) {
    const o = await j(await fetch("https://api.notion.com/v1/search", { method: "POST", headers: nh(tok), body: JSON.stringify({ filter: { property: "object", value: "page" }, sort: { direction: "descending", timestamp: "last_edited_time" }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) }), "Notion");
    out.push(...o.results.filter((p) => !p.archived && !p.in_trash).map((p) => ({ id: p.id, title: pageTitle(p), icon: p.icon && p.icon.type === "emoji" ? p.icon.emoji : null, edited: p.last_edited_time, parent: p.parent && p.parent.type })));
    if (!o.has_more) break; cursor = o.next_cursor;
  }
  return out;
}
async function notionBlocks(tok, id, depth = 0, budget = { n: 0 }) {
  const out = []; let cursor;
  do {
    const q = cursor ? `&start_cursor=${cursor}` : "";
    const o = await j(await fetch(`https://api.notion.com/v1/blocks/${id}/children?page_size=100${q}`, { headers: nh(tok) }), "Notion");
    for (const b of o.results) {
      budget.n++;
      if (b.has_children && depth < 2 && budget.n < 400 && b.type !== "child_page" && b.type !== "child_database") b.children = await notionBlocks(tok, b.id, depth + 1, budget);
      out.push(b);
    }
    cursor = o.has_more ? o.next_cursor : null;
  } while (cursor && budget.n < 400);
  return out;
}
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? esc(u) : null);
function rich(rt) {
  return (rt || []).map((t) => {
    let s = esc(t.plain_text).replace(/\n/g, "<br>");
    const a = t.annotations || {};
    if (a.code) s = `<code>${s}</code>`;
    if (a.bold) s = `<strong>${s}</strong>`;
    if (a.italic) s = `<em>${s}</em>`;
    if (a.strikethrough) s = `<s>${s}</s>`;
    const href = t.href && safeUrl(t.href);
    return href ? `<a href="${href}" target="_blank" rel="noopener">${s}</a>` : s;
  }).join("");
}
function renderBlocks(blocks) {
  let html = "", list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const b of blocks) {
    const d = b[b.type] || {};
    const kids = b.children ? renderBlocks(b.children) : "";
    const li = b.type === "bulleted_list_item" ? "ul" : b.type === "numbered_list_item" ? "ol" : null;
    if (li) { if (list !== li) { close(); html += `<${li}>`; list = li; } html += `<li>${rich(d.rich_text)}${kids}</li>`; continue; }
    close();
    switch (b.type) {
      case "paragraph": html += `<p>${rich(d.rich_text) || "&nbsp;"}</p>${kids}`; break;
      case "heading_1": html += `<h2>${rich(d.rich_text)}</h2>${kids}`; break;
      case "heading_2": html += `<h3>${rich(d.rich_text)}</h3>${kids}`; break;
      case "heading_3": html += `<h4>${rich(d.rich_text)}</h4>${kids}`; break;
      case "to_do": html += `<p class="todo">${d.checked ? "☑" : "☐"} ${rich(d.rich_text)}</p>${kids}`; break;
      case "quote": html += `<blockquote>${rich(d.rich_text)}${kids}</blockquote>`; break;
      case "callout": html += `<div class="callout">${d.icon && d.icon.emoji ? esc(d.icon.emoji) + " " : ""}${rich(d.rich_text)}${kids}</div>`; break;
      case "toggle": html += `<details><summary>${rich(d.rich_text)}</summary>${kids}</details>`; break;
      case "code": html += `<pre><code>${esc(plain(d.rich_text))}</code></pre>`; break;
      case "divider": html += "<hr>"; break;
      case "image": { const u = safeUrl(d.type === "external" ? d.external.url : d.file && d.file.url); if (u) html += `<figure><img src="${u}" alt="" loading="lazy">${d.caption && d.caption.length ? `<figcaption>${rich(d.caption)}</figcaption>` : ""}</figure>`; break; }
      case "bookmark": case "embed": case "link_preview": { const u = safeUrl(d.url); if (u) html += `<p><a href="${u}" target="_blank" rel="noopener">${u}</a></p>`; break; }
      case "table": html += `<table>${(b.children || []).map((r, i) => `<tr>${(r.table_row.cells || []).map((c) => (i === 0 && d.has_column_header ? `<th>${rich(c)}</th>` : `<td>${rich(c)}</td>`)).join("")}</tr>`).join("")}</table>`; break;
      case "column_list": html += `<div class="cols">${kids}</div>`; break;
      case "column": html += `<div>${kids}</div>`; break;
      case "child_page": html += `<p class="muted">Sous-page : ${esc(d.title)}</p>`; break;
      default: if (kids) html += kids;
    }
  }
  close();
  return html;
}
async function notionPageHtml(tok, id) { return renderBlocks(await notionBlocks(tok, id)); }

module.exports = { serviceAccount, driveFolderId, driveList, driveDownload, stripeMetrics, notionPages, notionPageHtml, renderBlocks };
