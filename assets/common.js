// Outils partagés : échappement, appels API, formats, petits graphiques, rendu d'un reporting.
window.L = (function () {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function api(method, path, body) {
    const r = await fetch("/api/" + path, { method, headers: { "Content-Type": "application/json", "x-levee": "1" }, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" });
    let j = null; try { j = await r.json(); } catch (e) {}
    if (!r.ok) { const e = new Error((j && j.error) || "Erreur " + r.status); e.status = r.status; throw e; }
    return j;
  }
  let tt;
  function toast(msg, err) {
    let el = document.querySelector(".toast");
    if (!el) { el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", "status"); document.body.appendChild(el); }
    el.textContent = msg; el.classList.toggle("err", !!err); el.hidden = false;
    clearTimeout(tt); tt = setTimeout(() => (el.hidden = true), err ? 6000 : 2800);
  }
  const nf = (d) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: d });
  function money(eur) {
    if (eur == null || eur === "") return "—";
    const a = Math.abs(eur);
    if (a >= 1e6) return nf(a >= 1e7 ? 1 : 2).format(eur / 1e6) + " M€";
    if (a >= 1e4) return nf(0).format(eur / 1e3) + " k€";
    return nf(0).format(eur) + " €";
  }
  const kEur = (k) => (k == null || k === "" ? "—" : money(k * 1000));
  function val(v, unit) {
    if (v == null || v === "") return "—";
    if (unit === "€") return money(v);
    return nf(1).format(v) + (unit ? " " + unit : "");
  }
  const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
  const ym = (s) => { const [y, m] = s.split("-").map(Number); return MONTHS[m - 1] + " " + String(y).slice(2); };
  function date(iso) { if (!iso) return ""; const d = new Date(iso); return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" }); }
  function ago(iso) {
    if (!iso) return "";
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 60) return "à l'instant"; if (s < 3600) return `il y a ${Math.round(s / 60)} min`; if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
    if (s < 86400 * 30) return `il y a ${Math.round(s / 86400)} j`; return date(iso);
  }
  // Courbe simple : points [[ym, valeur]], axe des valeurs implicite, dernier point marqué.
  function spark(points, { w = 220, h = 54, unit = "" } = {}) {
    if (!points || points.length < 2) return "";
    const vs = points.map((p) => p[1]); const min = Math.min(...vs, 0), max = Math.max(...vs); const span = max - min || 1;
    const x = (i) => 4 + (i * (w - 8)) / (points.length - 1), y = (v) => h - 14 - ((v - min) / span) * (h - 22);
    const d = points.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p[1]).toFixed(1)).join(" ");
    const last = points[points.length - 1];
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Évolution sur ${points.length} mois">
<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
<circle cx="${x(points.length - 1)}" cy="${y(last[1])}" r="3" fill="currentColor"/>
<text x="4" y="${h - 2}" font-size="9.5" fill="var(--faint)" font-family="var(--f-mono)">${esc(ym(points[0][0]))}</text>
<text x="${w - 4}" y="${h - 2}" font-size="9.5" fill="var(--faint)" font-family="var(--f-mono)" text-anchor="end">${esc(ym(last[0]))}</text></svg>`;
  }
  function delta(cur, prev) {
    if (cur == null || prev == null || prev === 0) return "";
    const p = ((cur - prev) / Math.abs(prev)) * 100;
    if (!isFinite(p) || Math.abs(p) < 0.5) return `<span class="faint small">stable</span>`;
    return `<span class="small" style="color:var(${p > 0 ? "--ok" : "--warn"})">${p > 0 ? "+" : "−"}${nf(0).format(Math.abs(p))} %</span>`;
  }
  // Reporting : bloc de KPIs, courbes, textes. Utilisé par la page partagée, la data room et l'aperçu.
  function report(r) {
    const kpis = r.kpis.filter((k) => r.values[k.id] != null);
    const extra = r.values.runway != null ? [{ id: "runway", label: "Runway", unit: "mois" }] : [];
    const tiles = [...kpis, ...extra].map((k) => `<div class="kpi"><div class="label">${esc(k.label)}</div><div class="kv num">${esc(val(r.values[k.id], k.unit))}</div><div>${k.id === "runway" ? "" : delta(r.values[k.id], r.previous[k.id])}</div>${r.series && r.series[k.id] && r.series[k.id].length > 1 ? `<div class="kspark">${spark(r.series[k.id], { unit: k.unit })}</div>` : ""}</div>`).join("");
    const block = (t, s) => (s ? `<section class="rsec"><h3>${esc(t)}</h3><div class="pre prose">${esc(s)}</div></section>` : "");
    return `<div class="kpis">${tiles || '<p class="muted">Pas encore de chiffres pour ce mois.</p>'}</div>
${block("Faits marquants", r.highlights)}${block("Difficultés", r.lowlights)}${block("Ce dont nous avons besoin", r.asks)}${block("Notes", r.notes)}`;
  }
  // Lecture d'un deck PDF dans le navigateur : texte de chaque page et images des premières pages.
  async function readDeck(file, progress = () => {}) {
    if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) throw new Error("Déposez le deck au format PDF (exportez-le depuis PowerPoint, Keynote, Google Slides ou Canva).");
    if (file.size > 60e6) throw new Error("PDF trop lourd (60 Mo maximum).");
    const pdfjs = await import("/assets/vendor/pdfjs/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "/assets/vendor/pdfjs/pdf.worker.min.mjs";
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
    const pages = doc.numPages, texts = [], images = [];
    let budget = 3.3e6;
    for (let i = 1; i <= pages; i++) {
      progress(`Lecture de la page ${i} sur ${pages}`);
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      texts.push(`[page ${i}] ` + tc.items.map((x) => x.str).join(" ").replace(/\s+/g, " ").trim());
      if (i <= 16 && budget > 0) {
        const v0 = page.getViewport({ scale: 1 });
        const v = page.getViewport({ scale: Math.min(2, 960 / v0.width) });
        const c = document.createElement("canvas"); c.width = Math.round(v.width); c.height = Math.round(v.height);
        const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: v }).promise;
        const url = c.toDataURL("image/jpeg", 0.55);
        if (url.length < 590000 && url.length < budget) { images.push(url); budget -= url.length; }
      }
    }
    return { text: texts.join("\n").slice(0, 120000), images, pages, fileName: file.name };
  }
  const dec = (x, d = 1) => (x == null || x === "" ? "—" : nf(d).format(x));
  return { readDeck, dec, esc, api, toast, money, kEur, val, ym, date, ago, spark, delta, report };
})();
