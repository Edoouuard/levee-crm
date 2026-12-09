import { h, render } from "/vendor/preact.mjs";
import { useState, useEffect, useRef, useMemo, useCallback } from "/vendor/hooks.mjs";
import htm from "/vendor/htm.mjs";

export const html = htm.bind(h);
export { h, render, useState, useEffect, useRef, useMemo, useCallback };

// ---------- API ----------
export async function api(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: {}, credentials: "same-origin" };
  if (opts.raw) { init.body = opts.raw; init.headers["Content-Type"] = opts.type || "application/octet-stream"; }
  else if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers["Content-Type"] = "application/json"; }
  const r = await fetch("/api/" + path, init);
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok) { const err = new Error(j.error || "Erreur " + r.status); err.status = r.status; err.data = j; throw err; }
  return j;
}

// ---------- Navigation ----------
let listeners = [];
export function go(path, replace) {
  if (replace) history.replaceState(null, "", path); else history.pushState(null, "", path);
  listeners.forEach((f) => f());
  window.scrollTo(0, 0);
}
window.addEventListener("popstate", () => listeners.forEach((f) => f()));
export function usePath() {
  const [p, setP] = useState(location.pathname + location.search);
  useEffect(() => { const f = () => setP(location.pathname + location.search); listeners.push(f); return () => { listeners = listeners.filter((x) => x !== f); }; }, []);
  return p;
}
export const Link = ({ href, children, class: cls }) => html`<a href=${href} class=${cls} onClick=${(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); go(href); }}>${children}</a>`;

// ---------- Format ----------
const nf = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
export function eur(v, compact) {
  if (v == null || v === "") return "—";
  const n = Number(v);
  if (compact && Math.abs(n) >= 1e6) return nf1.format(n / 1e6) + " M€";
  if (compact && Math.abs(n) >= 1e4) return nf.format(n / 1e3) + " k€";
  return nf.format(n) + " €";
}
export function fmt(v, unit, compact) {
  if (v == null || v === "") return "—";
  if (unit === "€") return eur(v, compact);
  if (unit === "%") return (v > 0 ? "+" : "") + nf1.format(v) + " %";
  if (unit === "mois") return nf1.format(v) + " mois";
  return nf.format(v);
}
const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
export const monthLabel = (m, short) => { if (!m) return ""; const [y, mo] = m.split("-").map(Number); const n = MOIS[mo - 1]; return short ? n.slice(0, 4).replace(/\.$/, "") + ". " + String(y).slice(2) : n + " " + y; };
export const dateLabel = (d) => d ? new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "";
export const ago = (d) => {
  if (!d) return "jamais";
  const s = (Date.now() - new Date(d)) / 1000;
  if (s < 90) return "à l'instant";
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  if (s < 30 * 86400) return `il y a ${Math.round(s / 86400)} j`;
  return dateLabel(d);
};
export const size = (b) => !b ? "" : b > 1e6 ? nf1.format(b / 1e6) + " Mo" : nf.format(Math.max(1, b / 1e3)) + " ko";

// ---------- Composants ----------
export function Field({ label, hint, children, wide }) {
  return html`<label class=${"field" + (wide ? " wide" : "")}><span class="lab">${label}</span>${children}${hint && html`<span class="hint">${hint}</span>`}</label>`;
}
export function Modal({ title, onClose, children, wide }) {
  useEffect(() => { const k = (e) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, []);
  return html`<div class="overlay" onClick=${(e) => e.target === e.currentTarget && onClose()}>
    <div class=${"modal" + (wide ? " wide" : "")} role="dialog" aria-label=${title}>
      <header><h2>${title}</h2><button class="x" aria-label="Fermer" onClick=${onClose}>×</button></header>
      <div class="modal-body">${children}</div>
    </div></div>`;
}
export function Empty({ title, children }) { return html`<div class="empty"><strong>${title}</strong><div>${children}</div></div>`; }
export function Err({ e }) { return e ? html`<p class="error">${e.message || e}</p>` : null; }

let toastSet = null;
export function Toasts() {
  const [items, setItems] = useState([]);
  toastSet = setItems;
  return html`<div class="toasts">${items.map((t) => html`<div class=${"toast " + (t.kind || "")} key=${t.id}>${t.text}</div>`)}</div>`;
}
export function toast(text, kind) {
  if (!toastSet) return;
  const id = Math.random();
  toastSet((x) => [...x, { id, text, kind }]);
  setTimeout(() => toastSet((x) => x.filter((t) => t.id !== id)), 3200);
}

// Petit graphique en ligne (SVG), sans dépendance.
export function LineChart({ points, unit, height = 140 }) {
  const ref = useRef(); const [w, setW] = useState(520);
  useEffect(() => { const ro = new ResizeObserver(([e]) => setW(Math.max(220, e.contentRect.width))); ro.observe(ref.current); return () => ro.disconnect(); }, []);
  const pts = points.filter((p) => p.v != null);
  if (pts.length < 2) return html`<div ref=${ref} class="chart-empty">Pas encore assez de mois pour tracer une courbe.</div>`;
  const pad = { l: 8, r: 8, t: 14, b: 22 };
  const vals = pts.map((p) => p.v), min = Math.min(0, ...vals), max = Math.max(...vals) || 1;
  const x = (i) => pad.l + (i / (points.length - 1)) * (w - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - min) / (max - min || 1)) * (height - pad.t - pad.b);
  const idx = points.map((p, i) => p.v != null ? i : null).filter((i) => i != null);
  const d = idx.map((i, k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(points[i].v).toFixed(1)}`).join(" ");
  const last = idx[idx.length - 1];
  return html`<div ref=${ref} class="chart"><svg width=${w} height=${height} role="img" aria-label="Évolution">
    <line x1=${pad.l} x2=${w - pad.r} y1=${y(min)} y2=${y(min)} class="axis" />
    <path d=${d} class="line" />
    ${idx.map((i) => html`<circle cx=${x(i)} cy=${y(points[i].v)} r=${i === last ? 3.5 : 2} class=${i === last ? "dot last" : "dot"}><title>${monthLabel(points[i].m)} : ${fmt(points[i].v, unit)}</title></circle>`)}
    ${points.map((p, i) => (i === 0 || i === points.length - 1 || (points.length > 6 && i % 3 === 0)) && html`<text x=${x(i)} y=${height - 6} text-anchor=${i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"} class="tick">${monthLabel(p.m, true)}</text>`)}
    <text x=${x(last)} y=${Math.max(11, y(points[last].v) - 8)} text-anchor="end" class="val">${fmt(points[last].v, unit, true)}</text>
  </svg></div>`;
}

// CSV : séparateur , ou ; , guillemets.
export function parseCSV(text) {
  const sep = (text.split("\n")[0].match(/;/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length ? ";" : ",";
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; continue; }
    if (c === '"') q = true;
    else if (c === sep) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter((r) => r.some((x) => x.trim()));
  const head = (clean.shift() || []).map((x) => x.trim());
  return clean.map((r) => Object.fromEntries(head.map((k, i) => [k, (r[i] || "").trim()])));
}
export const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

export function copy(text, msg) { navigator.clipboard.writeText(text).then(() => toast(msg || "Copié")); }
