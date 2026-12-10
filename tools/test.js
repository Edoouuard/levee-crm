// Parcours complet contre le serveur local (node tools/dev.js) : fondateur, CRM, reporting, data room, isolation.
const B = process.env.BASE || "http://localhost:3000";
const assert = (c, m) => { if (!c) { console.error("ÉCHEC :", m); process.exit(1); } console.log("ok ·", m); };
function client() {
  const jar = {};
  return async (method, path, body, raw) => {
    const r = await fetch(B + path, { method, headers: { "Content-Type": "application/json", "x-levee": "1", Cookie: Object.entries(jar).map(([k, v]) => k + "=" + v).join("; ") }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
    for (const c of r.headers.getSetCookie ? r.headers.getSetCookie() : []) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    if (raw) return r;
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
    return { s: r.status, j };
  };
}
const tok = (link) => link.split("/auth/")[1];
(async () => {
  const f = client(), g = client(), inv = client(), anon = client();
  let r = await f("POST", "/api/auth/request", { email: "Fondatrice@Startup.fr" });
  assert(r.s === 200 && r.j.devLink, "lien magique fondateur");
  r = await f("POST", "/api/auth/verify", { t: tok(r.j.devLink) });
  assert(r.s === 200 && r.j.redirect === "/app", "connexion fondateur");
  r = await f("POST", "/api/auth/verify", { t: "x".repeat(43) });
  assert(r.s === 400, "jeton inconnu refusé");
  r = await f("GET", "/api/me"); assert(r.j.email === "fondatrice@startup.fr" && r.j.workspaces.length === 0, "profil");
  r = await f("POST", "/api/ws", { name: "Cardiolab", sector: "MedTech", stage: "Seed", amount_m: 2.5 }); const id = r.j.id; assert(id, "espace créé");
  r = await anon("GET", "/api/ws/" + id); assert(r.s === 401, "anonyme refusé");
  r = await g("POST", "/api/auth/request", { email: "autre@x.fr" }); await g("POST", "/api/auth/verify", { t: tok(r.j.devLink) });
  r = await g("GET", "/api/ws/" + id + "/crm"); assert(r.s === 404, "autre fondateur isolé");
  r = await fetch(B + "/api/ws/" + id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" }); assert(r.status === 403, "sans en-tête anti-CSRF refusé");
  r = await f("GET", `/api/ws/${id}/intel/suggest`); assert(r.s === 200 && r.j.funds.length > 100 && r.j.aides.length && r.j.counts.eu, "listing complet (" + r.j.funds.length + " investisseurs, " + JSON.stringify(r.j.counts) + ")");
  const top = r.j.funds[0];
  r = await f("POST", `/api/ws/${id}/crm/investors`, { name: top.name, insightsName: top.name, kind: "fonds", contact: { name: "Jean VC", email: "jean@fonds.vc" }, ticket_k: 500 });
  const iid = r.j.id; assert(iid && r.j.probability === 5, "investisseur ajouté");
  r = await f("POST", `/api/ws/${id}/crm/investors`, { name: top.name, insightsName: top.name }); assert(r.s === 409, "doublon refusé");
  r = await f("PATCH", `/api/ws/${id}/crm/investors/${iid}`, { stage: "dd", nextStep: "Envoyer le BP", nextDate: "2026-12-15" }); assert(r.j.stage === "dd" && r.j.probability === 40, "changement d'étape");
  r = await f("POST", `/api/ws/${id}/crm/activities`, { investorId: iid, type: "call", text: "Bon call, ils veulent la cohorte" }); assert(r.s === 200, "activité");
  r = await f("POST", `/api/ws/${id}/crm/import`, { rows: [{ name: "Serena", email: "a@serena.vc", stage: "contacte" }, { name: "Serena" }, { name: "Bad", email: "pasunemail" }] }); assert(r.j.added === 1 && r.j.skipped === 2, "import CSV");
  r = await f("GET", `/api/ws/${id}/crm`); assert(r.j.investors.length === 2 && r.j.activities.length >= 3, "CRM relu");
  r = await f("POST", `/api/ws/${id}/deck`, { text: "[page 1] Cardiolab Le patch connecté qui détecte les arythmies cardiaques. Dispositif médical, IA.\n[page 5] Nous levons 3 M€ en seed.", images: [], pages: 5, fileName: "deck.pdf" });
  assert(r.s === 200 && r.j.profile.sector === "MedTech" && r.j.profile.amount_eur_m === 3 && r.j.profile.stage === "Seed", "deck lu (secteur, tour, montant)");
  r = await f("GET", `/api/ws/${id}`); assert(r.j.deck && r.j.deck.profile.company === "Cardiolab", "profil du deck enregistré");
  r = await f("GET", `/api/ws/${id}/intel/investor?name=` + encodeURIComponent(top.name)); assert(r.s === 200 && r.j.recent_deals.length, "fiche investisseur");
  r = await f("PUT", `/api/ws/${id}/reports/2026-11`, { values: { cash: 900000, burn: 60000, headcount: 7, mrr: 12000 }, highlights: "Premier hôpital signé", asks: "Intro DSI CHU" });
  r = await f("GET", `/api/ws/${id}/reports`); assert(r.j.months["2026-11"].values.runway === 15, "runway calculé");
  r = await f("POST", `/api/ws/${id}/reports/2026-11/send`, { emails: ["jean@fonds.vc"] }); assert(r.j.sent === 1 || (r.j.links && r.j.links.length === 1), "reporting envoyé (ou liens personnels sans email)");
  const share = r.j.url.split("/r/")[1];
  r = await anon("GET", "/api/r/" + share); assert(r.s === 200 && r.j.values.cash === 900000, "reporting partagé lisible");
  r = await f("POST", `/api/ws/${id}/reports/2026-11/share`, { enabled: false }); r = await anon("GET", "/api/r/" + share); assert(r.s === 404, "partage coupé");
  r = await f("POST", `/api/ws/${id}/dataroom/files`, { name: "deck.pdf", mime: "application/pdf", section: "Pitch", data: Buffer.from("%PDF-1.4 test").toString("base64") }); const fid = r.j.id; assert(fid, "fichier importé");
  r = await f("POST", `/api/ws/${id}/dataroom/files`, { name: "x.html", mime: "text/html", data: Buffer.from("<script>alert(1)</script>").toString("base64") }); const hid = r.j.id;
  r = await f("GET", `/api/ws/${id}/dataroom`); const slug = r.j.slug; assert(slug, "data room : " + r.j.url);
  r = await inv("GET", `/api/dr/${slug}/content`); assert(r.s === 401, "data room fermée sans accès");
  r = await inv("POST", `/api/dr/${slug}/request`, { email: "jean@fonds.vc" }); assert(r.s === 200 && !r.j.devLink, "demande d'accès sans autorisation : pas de lien");
  r = await f("GET", `/api/ws/${id}/dataroom`); assert(r.j.requests.some((x) => x.email === "jean@fonds.vc"), "demande reçue");
  r = await f("POST", `/api/ws/${id}/dataroom/access`, { email: "jean@fonds.vc" }); assert(r.j.link, "accès accordé avec lien à copier");
  r = await inv("POST", "/api/auth/verify", { t: tok(r.j.link) }); assert(r.j.redirect === "/dr/" + slug, "investisseur connecté");
  r = await inv("GET", `/api/dr/${slug}/content`); assert(r.s === 200 && r.j.files.length === 2 && r.j.reports.length === 1, "contenu data room");
  r = await inv("GET", `/api/dr/${slug}/file/upload/${fid}`, null, true); assert(r.status === 200 && r.headers.get("content-type") === "application/pdf", "PDF servi en ligne");
  r = await inv("GET", `/api/dr/${slug}/file/upload/${hid}`, null, true); assert(/attachment/.test(r.headers.get("content-disposition")) && r.headers.get("content-type") === "application/octet-stream", "HTML forcé en téléchargement");
  r = await inv("GET", `/api/dr/${slug}/report/2026-11`); assert(r.s === 200, "reporting dans la data room");
  r = await inv("GET", `/api/ws/${id}/crm`); assert(r.s === 401, "investisseur sans accès au CRM");
  r = await f("GET", `/api/ws/${id}/crm`); assert(r.j.views["jean@fonds.vc"] && r.j.activities.some((a) => a.type === "dataroom" && /ouvert la data room/.test(a.text)), "lecture remontée dans le CRM");
  r = await f("DELETE", `/api/ws/${id}/dataroom/access/` + encodeURIComponent("jean@fonds.vc"));
  r = await inv("GET", `/api/dr/${slug}/content`); assert(r.s === 403, "accès retiré immédiatement");
  r = await f("POST", `/api/ws/${id}/members`, { email: "autre@x.fr" }); r = await g("GET", `/api/ws/${id}/crm`); assert(r.s === 200, "membre invité voit l'espace");
  r = await f("PATCH", `/api/ws/${id}`, { stripeKey: "rk_test_invalide" }); assert(r.j.integrations.stripe === true && !JSON.stringify(r.j).includes("rk_test"), "clé Stripe chiffrée, jamais renvoyée");
  // Sans compte, puis création du compte avec mot de passe : les données suivent.
  const gu = client(), other = client();
  r = await gu("POST", "/api/auth/guest"); assert(r.s === 200, "essai sans compte");
  r = await gu("GET", "/api/me"); assert(r.j.guest === true, "session invitée");
  r = await gu("POST", "/api/ws", { name: "Essai SAS", sector: "IA", stage: "Seed" }); const gid = r.j.id;
  r = await gu("POST", `/api/ws/${gid}/crm/investors`, { name: "Kima Ventures" });
  r = await gu("POST", "/api/auth/signup", { email: "essai@startup.fr", password: "court" }); assert(r.s === 400, "mot de passe trop court refusé");
  r = await gu("POST", "/api/auth/signup", { email: "essai@startup.fr", password: "un-bon-mot-de-passe" }); assert(r.s === 200, "compte créé depuis l'essai");
  r = await gu("GET", "/api/me"); assert(!r.j.guest && r.j.email === "essai@startup.fr" && r.j.workspaces.some((w) => w.id === gid), "l'espace d'essai est rattaché au compte");
  r = await gu("GET", `/api/ws/${gid}`); assert(r.j.members.length === 1 && r.j.members[0].email === "essai@startup.fr", "membre renommé");
  r = await other("POST", "/api/auth/signup", { email: "essai@startup.fr", password: "autre-mot-de-passe" }); assert(r.s === 409, "inscription en double refusée");
  r = await other("POST", "/api/auth/login", { email: "essai@startup.fr", password: "mauvais-mot-de-passe" }); assert(r.s === 401, "mauvais mot de passe refusé");
  r = await other("POST", "/api/auth/login", { email: "essai@startup.fr", password: "un-bon-mot-de-passe" }); assert(r.s === 200, "connexion par mot de passe");
  r = await other("GET", `/api/ws/${gid}/crm`); assert(r.s === 200 && r.j.investors.length === 1, "données retrouvées sur un autre appareil");
  r = await other("POST", "/api/auth/signup", { email: "autre@x.fr", password: "un-bon-mot-de-passe" }); assert(r.s === 409, "adresse invitée : pas de prise de contrôle par inscription");
  console.log("\nTous les tests passent.");
})().catch((e) => { console.error(e); process.exit(1); });
