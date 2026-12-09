// Client du serveur MCP public d'Insights French Tech (investisseurs, levées, aides non dilutives).
const ENDPOINT = process.env.INSIGHTS_MCP_URL || "https://www.insights-french-tech.com/mcp";

async function call(name, args) {
  const r = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args || {} } }),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(`Insights French Tech : ${r.status}`);
  let msg = null;
  if (/^\s*\{/.test(txt)) msg = JSON.parse(txt);
  else for (const line of txt.split("\n")) if (line.startsWith("data:")) { try { const j = JSON.parse(line.slice(5)); if (j.id === 1) msg = j; } catch (e) {} }
  if (!msg || msg.error) throw new Error("Insights French Tech : " + (msg && msg.error ? msg.error.message : "réponse vide"));
  const res = msg.result || {};
  if (res.structuredContent) return res.structuredContent;
  const t = (res.content || []).find((c) => c.type === "text");
  try { return t ? JSON.parse(t.text) : null; } catch (e) { return t ? { text: t.text } : null; }
}

// Secteurs et stades tels que le serveur les comprend.
const SECTORS = ["SaaS", "IA", "FinTech", "Santé", "Biotech", "MedTech", "GreenTech", "Energy", "DeepTech", "Industrie", "Cybersécurité", "E-commerce", "EdTech", "FoodTech", "AgriTech", "MobilityTech", "SpaceTech", "DefenseTech", "Crypto & Web3"];
const STAGES = ["Pre-seed", "Seed", "Série A", "Série B", "Série C", "Growth"];

module.exports = { call, SECTORS, STAGES };
