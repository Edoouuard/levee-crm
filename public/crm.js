import { html, api, useState, useEffect, useMemo, Field, Modal, Empty, Err, toast, eur, dateLabel, ago, parseCSV, norm, go } from "./ui.js";

const today = () => new Date().toISOString().slice(0, 10);

// ---------- Données partagées ----------
export function useInvestors(orgId) {
  const [list, setList] = useState(null);
  const [err, setErr] = useState(null);
  const load = () => api(`orgs/${orgId}/investors`).then((r) => setList(r.investors)).catch(setErr);
  useEffect(() => { load(); }, [orgId]);
  const save = async (inv) => {
    const r = inv.id ? await api(`orgs/${orgId}/investors/${inv.id}`, { method: "PUT", body: inv }) : await api(`orgs/${orgId}/investors`, { method: "POST", body: inv });
    setList((l) => { const x = (l || []).filter((i) => i.id !== r.investor.id); return [...x, r.investor]; });
    return r.investor;
  };
  const remove = async (id) => { await api(`orgs/${orgId}/investors/${id}`, { method: "DELETE" }); setList((l) => l.filter((i) => i.id !== id)); };
  const replace = (inv) => setList((l) => l.map((i) => (i.id === inv.id ? inv : i)));
  return { list, err, load, save, remove, replace };
}

// ---------- Synthèse du tour ----------
function RoundBar({ org, list }) {
  const target = org.round && org.round.target;
  const committed = list.filter((i) => i.status === "engage").reduce((s, i) => s + (i.committed || i.amount || 0), 0);
  const ts = list.filter((i) => i.status === "term_sheet").reduce((s, i) => s + (i.amount || 0), 0);
  const active = list.filter((i) => ["contacte", "rdv", "dd"].includes(i.status)).length;
  const due = list.filter((i) => i.nextDate && i.nextDate <= today() && !["engage", "passe"].includes(i.status));
  const pct = target ? Math.min(100, (committed / target) * 100) : 0;
  const pctTs = target ? Math.min(100 - pct, (ts / target) * 100) : 0;
  return html`<section class="roundbar">
    <div class="kpis">
      <div><span class="k">Objectif ${org.round && org.round.stage ? "· " + org.round.stage : ""}</span><strong>${target ? eur(target, true) : html`<a href=${`/app/${org.id}/reglages`}>à définir</a>`}</strong></div>
      <div><span class="k">Engagé</span><strong>${eur(committed, true)}</strong></div>
      <div><span class="k">En term sheet</span><strong>${eur(ts, true)}</strong></div>
      <div><span class="k">Discussions actives</span><strong>${active}</strong></div>
      <div><span class="k">À relancer aujourd'hui</span><strong class=${due.length ? "warn" : ""}>${due.length}</strong></div>
    </div>
    ${target ? html`<div class="progress" title=${`${Math.round(pct)} % engagé`}><span style=${`width:${pct}%`}></span><span class="ts" style=${`width:${pctTs}%`}></span></div>` : null}
  </section>`;
}

// ---------- Pipeline (kanban) ----------
export function Pipeline({ org, statuses }) {
  const inv = useInvestors(org.id);
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(null);
  const [drag, setDrag] = useState(null);
  const [q, setQ] = useState("");
  if (inv.err) return html`<${Err} e=${inv.err} />`;
  if (!inv.list) return html`<p class="muted">Chargement…</p>`;
  const list = inv.list.filter((i) => !q || norm(i.name + " " + (i.contacts || []).map((c) => c.name).join(" ")).includes(norm(q)));
  const move = async (id, status) => {
    const i = inv.list.find((x) => x.id === id);
    if (!i || i.status === status) return;
    inv.replace({ ...i, status });
    try { await inv.save({ ...i, status }); } catch (e) { toast(e.message, "bad"); inv.load(); }
  };
  return html`
    <div class="pagehead"><h1>Pipeline</h1>
      <div class="actions"><input type="search" placeholder="Rechercher" value=${q} onInput=${(e) => setQ(e.target.value)} />
      <button class="primary" onClick=${() => setAdding("a_contacter")}>Ajouter un investisseur</button></div></div>
    <${RoundBar} org=${org} list=${inv.list} />
    ${inv.list.length === 0 ? html`<${Empty} title="Ton pipeline est vide.">Ajoute tes premiers fonds à la main, importe un fichier, ou pars des <a href=${`/app/${org.id}/suggestions`}>suggestions tirées de la base Insights</a>, classées pour ton secteur et ton stade.</${Empty}>` : null}
    <div class="board">
      ${statuses.map((s) => {
        const col = list.filter((i) => i.status === s.key).sort((a, b) => (a.priority || 2) - (b.priority || 2) || (b.amount || 0) - (a.amount || 0));
        const sum = col.reduce((t, i) => t + (s.key === "engage" ? i.committed || i.amount || 0 : i.amount || 0), 0);
        return html`<div class=${"col" + (drag ? " droppable" : "")} key=${s.key}
          onDragOver=${(e) => e.preventDefault()} onDrop=${(e) => { e.preventDefault(); move(e.dataTransfer.getData("text/plain"), s.key); setDrag(null); }}>
          <header><span>${s.label}</span><span class="count">${col.length}${sum ? " · " + eur(sum, true) : ""}</span></header>
          ${col.map((i) => html`<${Card} key=${i.id} i=${i} onOpen=${() => setOpen(i.id)} onDrag=${setDrag} />`)}
          <button class="add" onClick=${() => setAdding(s.key)}>+ Ajouter</button>
        </div>`;
      })}
    </div>
    ${open && html`<${InvestorPanel} org=${org} statuses=${statuses} inv=${inv} id=${open} onClose=${() => setOpen(null)} />`}
    ${adding && html`<${NewInvestor} statuses=${statuses} status=${adding} onClose=${() => setAdding(null)} onSave=${async (x) => { const r = await inv.save(x); setAdding(null); setOpen(r.id); }} />`}
  `;
}

function Card({ i, onOpen, onDrag }) {
  const late = i.nextDate && i.nextDate <= today() && !["engage", "passe"].includes(i.status);
  const contact = (i.contacts || [])[0];
  return html`<article class=${"card p" + (i.priority || 2)} draggable="true"
    onDragStart=${(e) => { e.dataTransfer.setData("text/plain", i.id); onDrag(i.id); }} onDragEnd=${() => onDrag(null)} onClick=${onOpen}>
    <div class="row"><strong>${i.name}</strong>${i.lead ? html`<span class="tag">lead</span>` : null}</div>
    ${contact ? html`<div class="sub">${contact.name}${contact.role ? " · " + contact.role : ""}</div>` : null}
    <div class="row meta">
      <span>${i.status === "engage" && i.committed ? eur(i.committed, true) : i.amount ? eur(i.amount, true) : ""}</span>
      ${i.nextDate ? html`<span class=${late ? "late" : ""}>${late ? "Relance " : ""}${dateLabel(i.nextDate)}</span>` : null}
    </div>
    ${i.nextStep ? html`<div class="next">${i.nextStep}</div>` : null}
  </article>`;
}

function NewInvestor({ statuses, status, onClose, onSave }) {
  const [f, setF] = useState({ name: "", type: "Fonds VC", status, amount: "", contact: "", email: "" });
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    try { await onSave({ name: f.name, type: f.type, status: f.status, amount: f.amount, contacts: f.contact || f.email ? [{ name: f.contact, email: f.email }] : [] }); }
    catch (x) { setErr(x); }
  };
  return html`<${Modal} title="Nouvel investisseur" onClose=${onClose}>
    <form class="grid2" onSubmit=${submit}>
      <${Field} label="Fonds ou investisseur" wide><input required autofocus value=${f.name} onInput=${set("name")} placeholder="Ex. Isai, Kima Ventures" /></${Field}>
      <${Field} label="Type"><select value=${f.type} onChange=${set("type")}>${["Fonds VC", "Business angel", "CVC", "Family office", "Non dilutif", "Banque", "Autre"].map((t) => html`<option>${t}</option>`)}</select></${Field}>
      <${Field} label="Étape"><select value=${f.status} onChange=${set("status")}>${statuses.map((s) => html`<option value=${s.key}>${s.label}</option>`)}</select></${Field}>
      <${Field} label="Ticket envisagé (€)"><input inputmode="decimal" value=${f.amount} onInput=${set("amount")} placeholder="500000" /></${Field}>
      <${Field} label="Contact"><input value=${f.contact} onInput=${set("contact")} placeholder="Prénom Nom" /></${Field}>
      <${Field} label="Email du contact" wide><input type="email" value=${f.email} onInput=${set("email")} /></${Field}>
      <${Err} e=${err} />
      <div class="buttons wide"><button type="button" onClick=${onClose}>Annuler</button><button class="primary">Ajouter</button></div>
    </form></${Modal}>`;
}

// ---------- Fiche investisseur ----------
export function InvestorPanel({ org, statuses, inv, id, onClose }) {
  const i = inv.list.find((x) => x.id === id);
  const [f, setF] = useState(i);
  const [note, setNote] = useState({ kind: "note", text: "", date: today() });
  const [dirty, setDirty] = useState(false);
  const [ins, setIns] = useState(null);
  useEffect(() => { setF(i); setDirty(false); }, [id]);
  if (!i || !f) return null;
  const set = (k, v) => { setF({ ...f, [k]: v }); setDirty(true); };
  const setC = (n, k, v) => { const c = [...(f.contacts || [])]; c[n] = { ...c[n], [k]: v }; set("contacts", c); };
  const save = async () => { try { const r = await inv.save(f); setF(r); setDirty(false); toast("Enregistré"); } catch (e) { toast(e.message, "bad"); } };
  const addNote = async (e) => {
    e.preventDefault();
    if (!note.text.trim()) return;
    try { const r = await api(`orgs/${org.id}/investors/${i.id}/activity`, { method: "POST", body: note }); inv.replace(r.investor); setF({ ...f, activity: r.investor.activity, lastContact: r.investor.lastContact }); setNote({ ...note, text: "" }); }
    catch (x) { toast(x.message, "bad"); }
  };
  const delNote = async (a) => { const r = await api(`orgs/${org.id}/investors/${i.id}/activity/${a}`, { method: "DELETE" }); inv.replace(r.investor); setF({ ...f, activity: r.investor.activity }); };
  const lookup = async () => { setIns("…"); try { setIns((await api("insights/investor?name=" + encodeURIComponent(i.name))).investor); } catch (e) { setIns({ error: e.message }); } };
  return html`<div class="overlay side" onClick=${(e) => e.target === e.currentTarget && (!dirty || confirm("Fermer sans enregistrer ?")) && onClose()}>
    <aside class="panel">
      <header>
        <input class="title" value=${f.name} onInput=${(e) => set("name", e.target.value)} aria-label="Nom" />
        <button class="x" onClick=${() => (!dirty || confirm("Fermer sans enregistrer ?")) && onClose()} aria-label="Fermer">×</button>
      </header>
      <div class="grid2">
        <${Field} label="Étape"><select value=${f.status} onChange=${(e) => set("status", e.target.value)}>${statuses.map((s) => html`<option value=${s.key}>${s.label}</option>`)}</select></${Field}>
        <${Field} label="Priorité"><select value=${f.priority || 2} onChange=${(e) => set("priority", Number(e.target.value))}><option value="1">Haute</option><option value="2">Normale</option><option value="3">Basse</option></select></${Field}>
        <${Field} label="Ticket envisagé (€)"><input inputmode="decimal" value=${f.amount ?? ""} onInput=${(e) => set("amount", e.target.value)} /></${Field}>
        <${Field} label="Montant engagé (€)"><input inputmode="decimal" value=${f.committed ?? ""} onInput=${(e) => set("committed", e.target.value)} /></${Field}>
        <${Field} label="Type"><input value=${f.type || ""} onInput=${(e) => set("type", e.target.value)} /></${Field}>
        <${Field} label="Site"><input value=${f.website || ""} onInput=${(e) => set("website", e.target.value)} placeholder="https://" /></${Field}>
        <${Field} label="Prochaine étape" wide><input value=${f.nextStep || ""} onInput=${(e) => set("nextStep", e.target.value)} placeholder="Envoyer le deck, caler le 2e rendez-vous…" /></${Field}>
        <${Field} label="Date de relance"><input type="date" value=${f.nextDate || ""} onInput=${(e) => set("nextDate", e.target.value)} /></${Field}>
        <label class="check"><input type="checkbox" checked=${!!f.lead} onChange=${(e) => set("lead", e.target.checked)} /> Lead du tour</label>
      </div>

      <h3>Contacts</h3>
      ${(f.contacts || []).map((c, n) => html`<div class="contact">
        <input placeholder="Nom" value=${c.name} onInput=${(e) => setC(n, "name", e.target.value)} />
        <input placeholder="Rôle" value=${c.role} onInput=${(e) => setC(n, "role", e.target.value)} />
        <input placeholder="Email" value=${c.email} onInput=${(e) => setC(n, "email", e.target.value)} />
        <input placeholder="LinkedIn" value=${c.linkedin} onInput=${(e) => setC(n, "linkedin", e.target.value)} />
        <button class="ghost" onClick=${() => set("contacts", f.contacts.filter((_, k) => k !== n))} aria-label="Retirer">×</button>
      </div>`)}
      <button class="ghost" onClick=${() => set("contacts", [...(f.contacts || []), { name: "", role: "", email: "", linkedin: "" }])}>+ Contact</button>

      <div class="savebar ${dirty ? "on" : ""}">
        <button class="primary" disabled=${!dirty} onClick=${save}>Enregistrer</button>
        <button class="ghost" onClick=${() => go(`/app/${org.id}/acces?investisseur=${i.id}`)}>Ouvrir un accès investisseur</button>
        <button class="ghost danger" onClick=${async () => { if (confirm(`Supprimer ${i.name} du pipeline ?`)) { await inv.remove(i.id); onClose(); } }}>Supprimer</button>
      </div>

      ${f.insights ? html`<div class="insights"><h3>Pourquoi ce fonds <span class="score">${f.insights.score}/100</span></h3>
        <p class="muted">${f.insights.stages} · ticket ${f.insights.ticket} M€ · ${f.insights.deals12m} deals sur 12 mois</p>
        <ul>${f.insights.reasons.map((r) => html`<li>${r}</li>`)}</ul>
        ${f.insights.examples && f.insights.examples.length ? html`<p class="muted">Derniers deals : ${f.insights.examples.join(" ; ")}</p>` : null}</div>` : null}
      <div class="insights">
        ${!ins ? html`<button class="ghost" onClick=${lookup}>Voir la fiche du fonds (base Insights)</button>` : ins === "…" ? html`<p class="muted">Recherche…</p>` : ins.error ? html`<p class="muted">Pas de fiche trouvée pour ce nom.</p>` : html`<${InsightsFiche} x=${ins} />`}
      </div>

      <h3>Historique</h3>
      <form class="note" onSubmit=${addNote}>
        <select value=${note.kind} onChange=${(e) => setNote({ ...note, kind: e.target.value })}><option value="note">Note</option><option value="appel">Appel</option><option value="email">Email</option><option value="rdv">Rendez-vous</option></select>
        <input type="date" value=${note.date} onInput=${(e) => setNote({ ...note, date: e.target.value })} />
        <textarea rows="3" placeholder="Ce qui s'est dit, les objections, ce qu'ils attendent…" value=${note.text} onInput=${(e) => setNote({ ...note, text: e.target.value })}></textarea>
        <button class="primary">Ajouter</button>
      </form>
      <ol class="timeline">${(f.activity || []).map((a) => html`<li class=${a.kind}>
        <div class="when">${dateLabel(a.date)} · ${KIND[a.kind] || a.kind}${a.by ? " · " + a.by : ""}${a.kind !== "system" ? html` <button class="link" onClick=${() => delNote(a.id)}>supprimer</button>` : null}</div>
        <div class="what">${a.text}</div></li>`)}</ol>
    </aside></div>`;
}
const KIND = { note: "Note", appel: "Appel", email: "Email", rdv: "Rendez-vous", system: "Suivi" };

function InsightsFiche({ x }) {
  const th = x.thesis || {};
  const declared = Array.isArray(th.declared) ? th.declared.join(" ; ") : th.declared;
  const obs = th.observed || {};
  const team = (x.deploying_funds || []).flatMap((f) => (f.team || []).map((t) => t.name)).filter(Boolean);
  return html`<div class="fiche">
    <h3>${x.name}</h3>
    <p class="muted">${[x.type, x.stages, x.ticket_eur_m ? "ticket " + x.ticket_eur_m + " M€" : "", x.deals_last_12m != null ? x.deals_last_12m + " deals sur 12 mois" : ""].filter(Boolean).join(" · ")}</p>
    ${declared ? html`<p><strong>Thèse :</strong> ${declared}</p>` : null}
    ${obs.main_sectors ? html`<p><strong>Observé :</strong> ${obs.main_sectors.map((s) => `${s.name} ${s.share_pct} %`).join(", ")}${obs.median_round_eur_m ? ` · tour médian ${obs.median_round_eur_m} M€` : ""}</p>` : null}
    ${(x.deploying_vehicles || []).length ? html`<p><strong>En déploiement :</strong> ${x.deploying_vehicles.join(", ")}</p>` : null}
    ${team.length ? html`<p><strong>Équipe :</strong> ${team.join(", ")}</p>` : null}
    ${(x.recent_deals || []).length ? html`<p><strong>Derniers deals :</strong> ${x.recent_deals.slice(0, 6).map((d) => `${d.company} (${[d.stage, d.amount_eur_m ? d.amount_eur_m + " M€" : "", d.date].filter(Boolean).join(", ")})`).join(" ; ")}</p>` : null}
    ${(x.frequent_coinvestors || []).length ? html`<p><strong>Co-investit souvent avec :</strong> ${x.frequent_coinvestors.slice(0, 6).map((c) => c.name).join(", ")}</p>` : null}
  </div>`;
}

// ---------- Liste des investisseurs ----------
export function Investors({ org, statuses }) {
  const inv = useInvestors(org.id);
  const [open, setOpen] = useState(null);
  const [q, setQ] = useState(""); const [st, setSt] = useState("");
  const [sort, setSort] = useState("name");
  const [importing, setImporting] = useState(false);
  if (!inv.list) return html`<p class="muted">Chargement…</p>`;
  const lab = Object.fromEntries(statuses.map((s) => [s.key, s.label]));
  const order = Object.fromEntries(statuses.map((s, i) => [s.key, i]));
  let list = inv.list.filter((i) => (!st || i.status === st) && (!q || norm(i.name + " " + (i.contacts || []).map((c) => c.name + " " + c.email).join(" ") + " " + (i.tags || []).join(" ")).includes(norm(q))));
  const cmp = { name: (a, b) => a.name.localeCompare(b.name), status: (a, b) => order[a.status] - order[b.status], amount: (a, b) => (b.amount || 0) - (a.amount || 0), next: (a, b) => (a.nextDate || "9").localeCompare(b.nextDate || "9"), last: (a, b) => (b.lastContact || "").localeCompare(a.lastContact || "") }[sort];
  list = list.slice().sort(cmp);
  const exportCSV = () => {
    const rows = [["Nom", "Type", "Étape", "Ticket", "Engagé", "Contact", "Email", "Prochaine étape", "Relance", "Dernier contact"]];
    for (const i of list) { const c = (i.contacts || [])[0] || {}; rows.push([i.name, i.type, lab[i.status], i.amount ?? "", i.committed ?? "", c.name || "", c.email || "", i.nextStep || "", i.nextDate || "", (i.lastContact || "").slice(0, 10)]); }
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" })); a.download = `investisseurs-${org.name}.csv`; a.click();
  };
  const th = (k, t) => html`<th><button class=${"sort" + (sort === k ? " on" : "")} onClick=${() => setSort(k)}>${t}</button></th>`;
  return html`
    <div class="pagehead"><h1>Investisseurs <span class="muted">${inv.list.length}</span></h1>
      <div class="actions">
        <input type="search" placeholder="Nom, contact, tag" value=${q} onInput=${(e) => setQ(e.target.value)} />
        <select value=${st} onChange=${(e) => setSt(e.target.value)}><option value="">Toutes les étapes</option>${statuses.map((s) => html`<option value=${s.key}>${s.label}</option>`)}</select>
        <button onClick=${() => setImporting(true)}>Importer</button>
        <button onClick=${exportCSV}>Exporter</button>
      </div></div>
    <div class="tablewrap"><table class="table">
      <thead><tr>${th("name", "Investisseur")}${th("status", "Étape")}${th("amount", "Ticket")}<th>Contact</th>${th("next", "Prochaine étape")}${th("last", "Dernier contact")}</tr></thead>
      <tbody>${list.map((i) => { const c = (i.contacts || [])[0]; return html`<tr key=${i.id} onClick=${() => setOpen(i.id)} class="click">
        <td><strong>${i.name}</strong>${i.lead ? html` <span class="tag">lead</span>` : null}<div class="sub">${i.type || ""}</div></td>
        <td><span class=${"pill s-" + i.status}>${lab[i.status]}</span></td>
        <td class="num">${i.status === "engage" && i.committed ? eur(i.committed, true) : eur(i.amount, true)}</td>
        <td>${c ? html`${c.name}<div class="sub">${c.email}</div>` : ""}</td>
        <td>${i.nextStep || ""}<div class=${"sub" + (i.nextDate && i.nextDate <= today() ? " late" : "")}>${i.nextDate ? dateLabel(i.nextDate) : ""}</div></td>
        <td class="sub">${i.lastContact ? ago(i.lastContact) : "—"}</td></tr>`; })}</tbody>
    </table></div>
    ${list.length === 0 ? html`<${Empty} title="Aucun investisseur ici.">Change les filtres, ou ajoute des fonds depuis le pipeline ou les suggestions.</${Empty}>` : null}
    ${open && html`<${InvestorPanel} org=${org} statuses=${statuses} inv=${inv} id=${open} onClose=${() => setOpen(null)} />`}
    ${importing && html`<${ImportInvestors} org=${org} onClose=${() => setImporting(false)} onDone=${() => { setImporting(false); inv.load(); }} />`}
  `;
}

const COLS = { name: ["nom", "investisseur", "fonds", "name", "fund", "societe", "company"], type: ["type"], contact: ["contact", "personne", "partner", "associe"], email: ["email", "mail", "e mail"], role: ["role", "poste", "titre"], amount: ["ticket", "montant", "amount"], notes: ["notes", "note", "commentaire", "commentaires"], status: ["statut", "etape", "status", "stage"] };
const STATUS_GUESS = [["engag", "engage"], ["term", "term_sheet"], ["dd", "dd"], ["diligence", "dd"], ["rdv", "rdv"], ["rendez", "rdv"], ["meeting", "rdv"], ["contact", "contacte"], ["pass", "passe"], ["refus", "passe"], ["no", "passe"]];
function ImportInvestors({ org, onClose, onDone }) {
  const [rows, setRows] = useState(null); const [map, setMap] = useState({}); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const read = async (file) => {
    const text = await file.text();
    const r = parseCSV(text);
    if (!r.length) return setErr(new Error("Fichier vide ou illisible. Enregistre ta feuille au format CSV."));
    const m = {};
    for (const h of Object.keys(r[0])) for (const [k, alts] of Object.entries(COLS)) if (!m[k] && alts.some((a) => norm(h) === a || norm(h).startsWith(a))) m[k] = h;
    setMap(m); setRows(r); setErr(null);
  };
  const go2 = async () => {
    if (!map.name) return setErr(new Error("Choisis la colonne qui contient le nom du fonds."));
    setBusy(true);
    const out = rows.map((r) => {
      const st = norm(r[map.status] || ""); const g = STATUS_GUESS.find(([k]) => st.includes(k));
      return { name: r[map.name], type: r[map.type] || "Fonds VC", contact: r[map.contact], email: r[map.email], role: r[map.role], amount: r[map.amount], notes: r[map.notes], status: g ? g[1] : "a_contacter" };
    }).filter((x) => x.name);
    try { const r = await api(`orgs/${org.id}/investors/import`, { method: "POST", body: { rows: out } }); toast(`${r.added} investisseurs importés${r.skipped ? `, ${r.skipped} déjà présents` : ""}`); onDone(); }
    catch (e) { setErr(e); setBusy(false); }
  };
  const heads = rows ? Object.keys(rows[0]) : [];
  return html`<${Modal} title="Importer des investisseurs" onClose=${onClose}>
    <p class="muted">Un fichier CSV exporté d'Excel, Google Sheets, Notion ou d'un autre CRM. Une ligne par fonds.</p>
    <input type="file" accept=".csv,text/csv" onChange=${(e) => e.target.files[0] && read(e.target.files[0])} />
    ${rows && html`<p>${rows.length} lignes. Vérifie les colonnes :</p>
      <div class="grid2">${Object.entries({ name: "Nom du fonds", type: "Type", contact: "Contact", email: "Email", role: "Rôle", amount: "Ticket", status: "Étape", notes: "Notes" }).map(([k, l]) => html`<${Field} label=${l}><select value=${map[k] || ""} onChange=${(e) => setMap({ ...map, [k]: e.target.value })}><option value="">—</option>${heads.map((h) => html`<option>${h}</option>`)}</select></${Field}>`)}</div>`}
    <${Err} e=${err} />
    <div class="buttons"><button onClick=${onClose}>Annuler</button><button class="primary" disabled=${!rows || busy} onClick=${go2}>${busy ? "Import…" : "Importer"}</button></div>
  </${Modal}>`;
}

// ---------- Suggestions (base Insights French Tech) ----------
export function Suggestions({ org, statuses }) {
  const [data, setData] = useState(null); const [err, setErr] = useState(null);
  const [deploying, setDeploying] = useState(false);
  const [nd, setNd] = useState(null);
  const [added, setAdded] = useState({});
  const load = () => { setData(null); setErr(null); api(`orgs/${org.id}/suggestions${deploying ? "?deploying=1" : ""}`).then(setData).catch(setErr); };
  useEffect(load, [deploying]);
  useEffect(() => { api(`orgs/${org.id}/non-dilutif`).then(setNd).catch(() => setNd({ funding: [] })); }, []);
  const add = async (x) => {
    const v = x.investor;
    try {
      await api(`orgs/${org.id}/investors`, { method: "POST", body: { name: v.name, type: v.type || "Fonds VC", status: "a_contacter", source: "insights", insights: { score: x.score, reasons: x.reasons, stages: v.stages, ticket: v.ticket_eur_m, deals12m: v.deals_last_12m, examples: x.example_deals } } });
      setAdded({ ...added, [v.name]: true }); toast(`${v.name} ajouté au pipeline`);
    } catch (e) { toast(e.message, "bad"); }
  };
  const addAid = async (a) => {
    try { await api(`orgs/${org.id}/investors`, { method: "POST", body: { name: a.name, type: "Non dilutif · " + a.operator, status: "a_contacter", source: "insights", website: a.official_source, nextStep: a.amount } }); setAdded({ ...added, ["nd:" + a.id]: true }); toast("Ajouté au suivi"); }
    catch (e) { toast(e.message, "bad"); }
  };
  const missing = !org.sector || !(org.round && org.round.target);
  return html`
    <div class="pagehead"><h1>Suggestions</h1>
      <div class="actions"><label class="check"><input type="checkbox" checked=${deploying} onChange=${(e) => setDeploying(e.target.checked)} /> Fonds en cours de déploiement seulement</label></div></div>
    <p class="muted lede">Fonds classés sur les levées françaises suivies par Insights French Tech : deals récents dans ton secteur, à ton stade, rythme d'investissement, ticket, fonds en déploiement.
      ${missing ? html` <a href=${`/app/${org.id}/reglages`}>Renseigne ton secteur et ton objectif de levée</a> pour un classement plus juste.` : ""}</p>
    <${Err} e=${err} />
    ${!data && !err ? html`<p class="muted">Classement en cours…</p>` : null}
    ${data && html`<p class="muted small">${data.total} investisseurs candidats · critères : ${[data.criteria.sector, data.criteria.stage, data.criteria.amount_eur_m ? data.criteria.amount_eur_m + " M€" : ""].filter(Boolean).join(", ") || "aucun"}</p>
      <div class="suggest">${data.items.map((x) => html`<article key=${x.investor.name}>
        <div class="row"><strong>${x.investor.name}</strong><span class="score">${x.score}</span></div>
        <div class="sub">${[x.investor.type, x.investor.stages, x.investor.ticket_eur_m ? x.investor.ticket_eur_m + " M€" : ""].filter(Boolean).join(" · ")}</div>
        <ul>${x.reasons.slice(0, 4).map((r) => html`<li>${r}</li>`)}</ul>
        ${x.example_deals && x.example_deals.length ? html`<div class="sub">${x.example_deals.slice(0, 2).join(" ; ")}</div>` : null}
        ${x.inPipeline || added[x.investor.name] ? html`<span class="done">Dans ton pipeline</span>` : html`<button onClick=${() => add(x)}>Ajouter au pipeline</button>`}
      </article>`)}</div>`}
    <h2 class="sec">Financements non dilutifs pour ton stade</h2>
    ${!nd ? html`<p class="muted">Chargement…</p>` : html`<div class="suggest">${(nd.funding || []).map((a) => html`<article key=${a.id}>
      <div class="row"><strong>${a.name}</strong><span class="tag">${a.category}</span></div>
      <div class="sub">${a.operator} · ${a.amount}${a.delay ? " · " + a.delay : ""}</div>
      <p class="small">${a.description}</p>
      <div class="row"><a href=${a.page || a.official_source} target="_blank" rel="noopener">Conditions</a>
      ${added["nd:" + a.id] ? html`<span class="done">Suivi</span>` : html`<button onClick=${() => addAid(a)}>Suivre dans le pipeline</button>`}</div>
    </article>`)}</div>`}
  `;
}
