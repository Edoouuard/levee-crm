// Lecture d'un pitch deck : le navigateur extrait le texte et des images des pages (pdf.js),
// un modèle de vision (Vercel AI Gateway) en tire le profil de la levée. Sans modèle disponible,
// une lecture par mots-clés du texte prend le relais.
const { SECTORS, STAGES } = require("./intel");

const GW = "https://ai-gateway.vercel.sh/v1/chat/completions";
const MODEL = () => process.env.DECK_MODEL || "google/gemini-2.5-flash";

const PROMPT = `Tu analyses le pitch deck d'une startup pour préparer sa levée de fonds. Réponds uniquement par un objet JSON, en français, avec ces clés :
- "company" : nom de la startup
- "one_liner" : ce que fait la startup, en une phrase claire (25 mots maximum)
- "sector" : le secteur principal, exactement une valeur de cette liste : ${SECTORS.join(", ")}
- "other_sectors" : 0 à 3 autres secteurs de la même liste qui s'appliquent aussi
- "stage" : le tour en préparation, exactement une valeur parmi : ${STAGES.join(", ")} (déduis-le du montant, de la traction et des tours passés si ce n'est pas écrit)
- "amount_eur_m" : montant recherché en millions d'euros (nombre), null si absent
- "use_of_funds" : utilisation des fonds, une phrase
- "business_model" : modèle économique (ex. SaaS B2B, marketplace, hardware, licence)
- "customers" : clients cibles
- "traction" : chiffres clés de traction (revenus, ARR, clients, croissance, pilotes), une ou deux phrases
- "revenue_eur" : chiffre d'affaires ou ARR annuel en euros (nombre), null si absent
- "team" : liste des fondateurs sous la forme "Prénom Nom, rôle"
- "founded" : année de création (nombre) ou null
- "city" : ville du siège ; "region" : région française si en France ; "country" : pays
- "existing_investors" : investisseurs déjà au capital cités dans le deck (fonds ou business angels)
- "competitors" : concurrents cités
- "keywords" : 5 à 10 mots-clés techniques ou de marché, en français ou en anglais
- "investor_fit" : en une phrase, le profil d'investisseur idéal pour ce tour
N'invente rien : mets null ou une liste vide quand l'information n'est pas dans le deck.`;

const str = (v, n) => (v == null ? "" : String(v).replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n));
const arr = (v, n, m) => (Array.isArray(v) ? v.map((x) => str(x, m)).filter(Boolean).slice(0, n) : []);
const num = (v, max) => { const x = typeof v === "number" ? v : parseFloat(String(v || "").replace(",", ".")); return Number.isFinite(x) && x >= 0 && x <= max ? Math.round(x * 100) / 100 : null; };
const pick = (v, list) => list.find((x) => x.toLowerCase() === String(v || "").toLowerCase()) || null;

function clean(p = {}) {
  const sector = pick(p.sector, SECTORS);
  return {
    company: str(p.company, 80), one_liner: str(p.one_liner, 300), sector,
    other_sectors: (Array.isArray(p.other_sectors) ? p.other_sectors : []).map((x) => pick(x, SECTORS)).filter((x) => x && x !== sector).slice(0, 3),
    stage: pick(p.stage, STAGES), amount_eur_m: num(p.amount_eur_m, 2000), use_of_funds: str(p.use_of_funds, 300),
    business_model: str(p.business_model, 120), customers: str(p.customers, 200), traction: str(p.traction, 400), revenue_eur: num(p.revenue_eur, 1e10),
    team: arr(p.team, 8, 100), founded: num(p.founded, 2100) && p.founded > 1950 ? Math.round(p.founded) : null,
    city: str(p.city, 60), region: str(p.region, 60), country: str(p.country, 40) || "France",
    existing_investors: arr(p.existing_investors, 20, 80), competitors: arr(p.competitors, 10, 60), keywords: arr(p.keywords, 12, 40), investor_fit: str(p.investor_fit, 300),
  };
}

// Lecture par mots-clés (repli).
const KW = [
  ["IA", /\b(ia|ai|intelligence artificielle|machine learning|deep learning|llm|genai|agent)\b/],
  ["SaaS", /\b(saas|logiciel|software|plateforme b2b)\b/], ["FinTech", /\b(fintech|paiement|payment|banque|neobank|credit|assurance|crypto)\b/],
  ["MedTech", /\b(medtech|dispositif medical|medical device|marquage ce|diagnostic)\b/], ["Biotech", /\b(biotech|therapie|therapeutique|molecule|preclinique|clinique|anticorps)\b/],
  ["HealthTech", /\b(sante|patient|healthtech|hopital|soignant|e-sante)\b/], ["GreenTech", /\b(climat|carbone|decarbonation|greentech|recyclage|circulaire)\b/],
  ["Energy", /\b(energie|energy|solaire|hydrogene|batterie|stockage d energie)\b/], ["Mobility", /\b(mobilite|mobility|vehicule|logistique urbaine)\b/],
  ["E-commerce", /\b(e-commerce|ecommerce|retail|marque dnvb|d2c)\b/], ["Industry 4.0", /\b(industrie|industriel|usine|manufacturing)\b/],
  ["Cybersécurité", /\b(cyber|securite informatique|cybersecurity)\b/], ["FoodTech", /\b(foodtech|alimentaire|food)\b/], ["AgriTech", /\b(agri|agriculture|agricole)\b/],
  ["PropTech", /\b(immobilier|proptech|real estate|batiment)\b/], ["HRTech", /\b(rh|recrutement|hr tech|ressources humaines)\b/], ["EdTech", /\b(edtech|education|formation|apprentissage)\b/],
  ["DeepTech", /\b(deeptech|deep tech|quantique|photonique|semi-conducteur|materiaux)\b/], ["SpaceTech", /\b(spatial|satellite|space)\b/], ["Defense", /\b(defense|dual use|militaire)\b/],
  ["Robotics", /\b(robot|robotique|robotics|drone)\b/], ["LegalTech", /\b(juridique|legaltech|avocat)\b/], ["InsurTech", /\b(insurtech|assureur)\b/],
];
function heuristic(text) {
  const t = String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  // IA et SaaS sont transverses : un secteur métier cité aussi souvent passe devant.
  const scores = KW.map(([s, re]) => [s, (t.match(new RegExp(re.source, "g")) || []).length * (s === "IA" || s === "SaaS" ? 0.6 : 1)]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]);
  const stage = /pre[- ]?seed|pre[- ]?amorcage/.test(t) ? "Pre-seed" : /\bseed\b|amorcage/.test(t) ? "Seed" : /serie a|series a/.test(t) ? "Série A" : /serie b|series b/.test(t) ? "Série B" : /serie c|series c/.test(t) ? "Série C" : null;
  let amount = null;
  const m = t.match(/(?:lev(?:ee|er|ons|e)|raise|raising|round|tour|recherchons|besoin de)[^.\n]{0,80}?(\d+(?:[.,]\d+)?)\s?(?:m€|m ?eur|millions?|m\$|mds?|m\b)/) || t.match(/€\s?(\d+(?:[.,]\d+)?)\s?m\b/);
  if (m) amount = parseFloat(m[1].replace(",", "."));
  // Première page : nom (premier mot) et accroche (première phrase).
  const p1 = (String(text || "").match(/\[page 1\]([^\n]*)/) || [])[1] || "";
  const words = p1.trim().split(/\s+/);
  const company = words[0] && /^[A-Z0-9]/.test(words[0]) ? words[0].replace(/[^\p{L}\p{N}&.-]/gu, "") : "";
  const one = p1.trim().slice(company.length).trim().split(/(?<=[.!?])\s/)[0];
  return clean({ company, one_liner: one && one.length > 15 ? one : "", sector: scores[0] && scores[0][0], other_sectors: scores.slice(1, 3).map((x) => x[0]), stage, amount_eur_m: amount });
}

async function analyze(req, { text, images }) {
  const tok = process.env.AI_GATEWAY_API_KEY || (req.headers && req.headers["x-vercel-oidc-token"]) || process.env.VERCEL_OIDC_TOKEN;
  if (!tok) return { profile: heuristic(text), source: "mots-clés", note: "Lecture par mots-clés : le modèle d'analyse n'est pas disponible ici." };
  const content = [{ type: "text", text: PROMPT + (text ? "\n\nTexte extrait du deck :\n" + String(text).slice(0, 60000) : "\n\nLe deck est fourni sous forme d'images de pages.") }];
  for (const u of (images || []).slice(0, 16)) content.push({ type: "image_url", image_url: { url: u } });
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 55000);
  try {
    const r = await fetch(GW, { method: "POST", signal: ctrl.signal, headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" },
      body: JSON.stringify({ model: MODEL(), messages: [{ role: "user", content }], response_format: { type: "json_object" }, temperature: 0.1, max_tokens: 3000 }) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error((j && j.error && (j.error.message || j.error)) || "AI Gateway " + r.status);
    let out = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (Array.isArray(out)) out = out.map((x) => x.text || "").join("");
    const raw = JSON.parse(String(out).replace(/^```(?:json)?\s*|\s*```$/g, ""));
    const profile = clean(raw);
    if (!profile.sector) { const h = heuristic(text); profile.sector = h.sector; if (!profile.other_sectors.length) profile.other_sectors = h.other_sectors; }
    return { profile, source: "modèle" };
  } catch (e) {
    console.error("[deck]", e.message);
    return { profile: heuristic(text), source: "mots-clés", note: "Le modèle d'analyse n'a pas répondu (" + String(e.message).slice(0, 120) + "). Lecture par mots-clés." };
  } finally { clearTimeout(timer); }
}

module.exports = { analyze, clean, heuristic };
