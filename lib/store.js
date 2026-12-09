// Stockage des espaces de travail.
// En production : Vercel Blob privé (lecture sans cache, écritures conditionnelles par ETag).
// En local et dans les tests : dossier STORE_DIR, même interface.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

class Conflict extends Error {}

let reqOidc = "";
function setRequest(req) { reqOidc = (req && req.headers && req.headers["x-vercel-oidc-token"]) || ""; }

function blobOpts() {
  const env = process.env, keys = Object.keys(env);
  if (env.BLOB_READ_WRITE_TOKEN) return { token: env.BLOB_READ_WRITE_TOKEN };
  const k = keys.find((x) => /READ_WRITE_TOKEN$/.test(x) && /^vercel_blob_rw_/.test(env[x] || ""));
  if (k) return { token: env[k] };
  const sid = env.BLOB_STORE_ID ? "BLOB_STORE_ID" : keys.find((x) => /(^|_)STORE_ID$/.test(x) && /^store_/i.test(env[x] || ""));
  if (sid) { const o = reqOidc || env.VERCEL_OIDC_TOKEN || ""; return o ? { storeId: env[sid], oidcToken: o } : { storeId: env[sid] }; }
  return null;
}

const local = () => process.env.STORE_DIR || (!blobOpts() && process.env.VERCEL_ENV !== "production" ? path.join(require("os").tmpdir(), "levee-store") : null);
const safeKey = (k) => { if (!/^[a-z0-9][a-z0-9/_.@-]*$/i.test(k) || k.includes("..")) throw new Error("clé invalide"); return k; };

function configured() { return !!(local() || blobOpts()); }

async function streamToBuffer(stream) {
  const chunks = []; const r = stream.getReader();
  for (;;) { const { done, value } = await r.read(); if (done) break; chunks.push(Buffer.from(value)); }
  return Buffer.concat(chunks);
}

async function getRaw(key) {
  safeKey(key);
  const dir = local();
  if (dir) {
    const f = path.join(dir, key);
    if (!fs.existsSync(f)) return null;
    const buf = fs.readFileSync(f);
    return { buf, etag: crypto.createHash("md5").update(buf).digest("hex") };
  }
  const blob = require("@vercel/blob");
  const r = await blob.get(key, { ...blobOpts(), access: "private", useCache: false });
  if (!r || r.statusCode !== 200) return null;
  return { buf: await streamToBuffer(r.stream), etag: r.blob.etag, contentType: r.blob.contentType };
}

async function getJSON(key) {
  const r = await getRaw(key);
  if (!r) return { data: null, etag: null };
  try { return { data: JSON.parse(r.buf.toString("utf8")), etag: r.etag }; } catch (e) { return { data: null, etag: r.etag }; }
}

async function putRaw(key, body, { etag, create, contentType } = {}) {
  safeKey(key);
  const dir = local();
  if (dir) {
    const f = path.join(dir, key);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (create && fs.existsSync(f)) throw new Conflict("existe déjà");
    if (etag) { const cur = fs.existsSync(f) ? crypto.createHash("md5").update(fs.readFileSync(f)).digest("hex") : null; if (cur !== etag) throw new Conflict("modifié entre-temps"); }
    fs.writeFileSync(f, body);
    return;
  }
  const blob = require("@vercel/blob");
  try {
    await blob.put(key, body, { ...blobOpts(), access: "private", addRandomSuffix: false, allowOverwrite: !create, contentType: contentType || "application/json", cacheControlMaxAge: 60, ...(etag ? { ifMatch: etag } : {}) });
  } catch (e) {
    if (e instanceof blob.BlobPreconditionFailedError || /precondition|already exists|412|409/i.test(e.message || "")) throw new Conflict(e.message);
    throw e;
  }
}

const putJSON = (key, data, o) => putRaw(key, JSON.stringify(data), o);

// Lecture, modification, écriture conditionnelle ; recommence si quelqu'un a écrit entre-temps.
async function update(key, fn, init) {
  for (let i = 0; i < 5; i++) {
    const { data, etag } = await getJSON(key);
    const cur = data == null ? (typeof init === "function" ? init() : JSON.parse(JSON.stringify(init == null ? {} : init))) : data;
    const out = await fn(cur);
    const next = out === undefined ? cur : out;
    if (next === null) return cur; // rien à écrire
    try { await putJSON(key, next, etag ? { etag } : { create: true }); return next; }
    catch (e) { if (!(e instanceof Conflict)) throw e; await new Promise((r) => setTimeout(r, 60 + Math.random() * 200)); }
  }
  throw new Error("Écriture concurrente : réessayez.");
}

async function del(key) {
  safeKey(key);
  const dir = local();
  if (dir) { const f = path.join(dir, key); if (fs.existsSync(f)) fs.unlinkSync(f); return; }
  const blob = require("@vercel/blob");
  try { await blob.del(key, blobOpts()); } catch (e) { /* déjà absent */ }
}

async function list(prefix) {
  safeKey(prefix);
  const dir = local();
  if (dir) {
    const base = path.join(dir, prefix);
    const out = [];
    const walk = (d) => { if (!fs.existsSync(d)) return; for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else out.push(path.relative(dir, f).split(path.sep).join("/")); } };
    walk(fs.existsSync(base) && fs.statSync(base).isDirectory() ? base : path.dirname(base));
    return out.filter((k) => k.startsWith(prefix));
  }
  const blob = require("@vercel/blob");
  const out = []; let cursor;
  do { const r = await blob.list({ ...blobOpts(), prefix, cursor, limit: 1000 }); r.blobs.forEach((b) => out.push(b.pathname)); cursor = r.hasMore ? r.cursor : null; } while (cursor);
  return out;
}

module.exports = { getJSON, putJSON, getRaw, putRaw, update, del, list, setRequest, configured, Conflict, blobOpts };
