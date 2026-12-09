// Sessions signées, liens magiques, chiffrement des clés d'intégration.
const crypto = require("crypto");
const store = require("./store");

const PROD = process.env.VERCEL_ENV === "production";
function secret() {
  const s = process.env.APP_SECRET;
  if (s && s.length >= 32) return s;
  if (PROD) throw new Error("APP_SECRET manquant");
  return "dev-secret-not-for-production-use-0000";
}

const b64u = (b) => Buffer.from(b).toString("base64url");
const hash = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const token = (n = 32) => crypto.randomBytes(n).toString("base64url");
const normEmail = (e) => String(e || "").trim().toLowerCase();
const validEmail = (e) => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(e) && e.length <= 200;

function hmac(s) { return crypto.createHmac("sha256", secret()).update(s).digest("base64url"); }
function sign(payload) { const p = b64u(JSON.stringify(payload)); return p + "." + hmac(p); }
function verify(v) {
  if (!v || typeof v !== "string" || !v.includes(".")) return null;
  const [p, s] = v.split(".");
  const want = hmac(p);
  if (s.length !== want.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want))) return null;
  try { const o = JSON.parse(Buffer.from(p, "base64url").toString("utf8")); return o.exp && o.exp > Date.now() ? o : null; } catch (e) { return null; }
}

function cookies(req) {
  const out = {};
  String(req.headers.cookie || "").split(/;\s*/).forEach((c) => { const i = c.indexOf("="); if (i > 0) out[c.slice(0, i)] = decodeURIComponent(c.slice(i + 1)); });
  return out;
}
function setCookie(res, name, value, maxAgeSec) {
  const secure = PROD || process.env.VERCEL ? "; Secure" : "";
  const c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
  const prev = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", prev ? [].concat(prev, c) : c);
}

// Fondateur : cookie « s ». Investisseur : cookie « dr_<slug> », limité à une data room.
const FOUNDER_DAYS = 30, INVESTOR_DAYS = 30;
function founder(req) { const s = verify(cookies(req).s); return s && s.k === "f" ? s : null; }
function investor(req, slug) { const s = verify(cookies(req)["dr_" + slug]); return s && s.k === "i" && s.slug === slug ? s : null; }
function startFounder(res, email) { setCookie(res, "s", sign({ k: "f", e: email, exp: Date.now() + FOUNDER_DAYS * 864e5 }), FOUNDER_DAYS * 86400); }
function startInvestor(res, slug, email) { setCookie(res, "dr_" + slug, sign({ k: "i", e: email, slug, exp: Date.now() + INVESTOR_DAYS * 864e5 }), INVESTOR_DAYS * 86400); }

// Liens magiques : jeton aléatoire, seul son hash est stocké, usage unique, 20 minutes.
async function createMagic(email, data) {
  const t = token();
  await store.putJSON(`tokens/${hash(t)}.json`, { email, ...data, exp: Date.now() + 20 * 60e3 });
  return t;
}
async function consumeMagic(t) {
  if (!t || !/^[A-Za-z0-9_-]{20,80}$/.test(t)) return null;
  const key = `tokens/${hash(t)}.json`;
  const { data } = await store.getJSON(key);
  if (!data) return null;
  await store.del(key);
  return data.exp > Date.now() ? data : null;
}

// Limite d'envoi : 6 liens par adresse et par heure.
async function rateLimit(email, max = 6) {
  let ok = true;
  await store.update(`rl/${hash(email)}.json`, (d) => {
    const now = Date.now();
    d.t = (d.t || []).filter((x) => now - x < 3600e3);
    if (d.t.length >= max) { ok = false; return null; }
    d.t.push(now);
  }, { t: [] });
  return ok;
}

function key() { return crypto.createHash("sha256").update("enc:" + secret()).digest(); }
function encrypt(text) {
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}
function decrypt(v) {
  if (!v) return null;
  try {
    const [iv, tag, enc] = v.split(".").map((x) => Buffer.from(x, "base64url"));
    const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
  } catch (e) { return null; }
}

// Mots de passe : scrypt, sel aléatoire, comparaison à temps constant.
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
  return { alg: "scrypt", salt: salt.toString("base64url"), hash: h.toString("base64url") };
}
function checkPassword(pw, rec) {
  if (!rec || rec.alg !== "scrypt") return false;
  const h = crypto.scryptSync(String(pw), Buffer.from(rec.salt, "base64url"), 32, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(rec.hash, "base64url");
  return h.length === want.length && crypto.timingSafeEqual(h, want);
}
const isGuest = (e) => /@sans-compte\.invalid$/.test(e || "");

module.exports = { hashPassword, checkPassword, isGuest, sign, verify, hash, token, normEmail, validEmail, cookies, setCookie, founder, investor, startFounder, startInvestor, createMagic, consumeMagic, rateLimit, encrypt, decrypt, PROD };
