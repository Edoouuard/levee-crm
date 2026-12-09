// Mots de passe (scrypt), sessions signées (HMAC) et chiffrement des clés d'intégration (AES-256-GCM).
const crypto = require("crypto");

function secret() {
  const env = process.env;
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  const blob = env.BLOB_READ_WRITE_TOKEN || Object.keys(env).filter((k) => /READ_WRITE_TOKEN$|STORE_ID$/.test(k)).map((k) => env[k]).join("|");
  if (blob) return crypto.createHash("sha256").update("levee-crm:" + blob).digest("hex");
  return "dev-secret-local-uniquement";
}

const id = (n = 12) => crypto.randomBytes(n).toString("base64url");
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${h.toString("base64")}`;
}
function checkPassword(pw, stored) {
  const [k, salt, h] = String(stored || "").split("$");
  if (k !== "scrypt" || !salt || !h) return false;
  const a = crypto.scryptSync(String(pw), Buffer.from(salt, "base64"), 32, { N: 16384, r: 8, p: 1 });
  const b = Buffer.from(h, "base64");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const hmac = (s) => crypto.createHmac("sha256", secret()).update(s).digest("base64url");
const DAY = 86400e3;
function signSession(userId, days = 30) {
  const body = `${userId}.${Date.now() + days * DAY}`;
  return `${body}.${hmac(body)}`;
}
function readSession(tok) {
  const p = String(tok || "").split(".");
  if (p.length !== 3) return null;
  const body = `${p[0]}.${p[1]}`, sig = Buffer.from(p[2]), want = Buffer.from(hmac(body));
  if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want)) return null;
  if (Number(p[1]) < Date.now()) return null;
  return p[0];
}

const key = () => crypto.createHash("sha256").update("cle-integrations:" + secret()).digest();
function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}
function decrypt(s) {
  try {
    const [iv, tag, data] = String(s).split(".").map((x) => Buffer.from(x, "base64"));
    const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString("utf8"));
  } catch (e) { return null; }
}

module.exports = { id, sha, hashPassword, checkPassword, signSession, readSession, encrypt, decrypt, hmac };
