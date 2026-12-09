// Envoi d'emails par Resend (RESEND_API_KEY, MAIL_FROM).
// Sans clé, hors production : le lien est renvoyé à l'écran pour tester, rien n'est envoyé.
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function configured() { return !!process.env.RESEND_API_KEY; }

async function send({ to, subject, html, text, replyTo }) {
  if (!configured()) {
    if (process.env.VERCEL_ENV === "production") throw new Error("L'envoi d'emails n'est pas encore configuré (RESEND_API_KEY).");
    return { ok: true, dev: true };
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.MAIL_FROM || "Insights Levée <onboarding@resend.dev>", to: [].concat(to), subject, html, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  if (!r.ok) { const t = await r.text(); throw new Error("Envoi refusé par Resend : " + t.slice(0, 200)); }
  return { ok: true };
}

// Gabarit sobre : texte, un bouton, une ligne de pied.
function layout({ title, intro, cta, url, foot }) {
  const html = `<!doctype html><html><body style="margin:0;background:#f3f5f7;padding:32px 12px;font-family:Helvetica,Arial,sans-serif;color:#0a1d30">
<table role="presentation" width="100%" style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
<tr><td><p style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#4f6478;margin:0 0 14px">Insights Levée</p>
<h1 style="font-size:20px;line-height:1.3;margin:0 0 12px">${esc(title)}</h1>
<div style="font-size:15px;line-height:1.55;color:#22384d">${intro}</div>
${url ? `<p style="margin:24px 0"><a href="${esc(url)}" style="display:inline-block;background:#0a1d30;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">${esc(cta)}</a></p>
<p style="font-size:12px;color:#4f6478;word-break:break-all">Ou copiez ce lien : ${esc(url)}</p>` : ""}
${foot ? `<p style="font-size:12px;color:#4f6478;margin-top:20px">${esc(foot)}</p>` : ""}
</td></tr></table></body></html>`;
  const text = `${title}\n\n${intro.replace(/<[^>]+>/g, "")}\n\n${url ? cta + " : " + url : ""}\n\n${foot || ""}`;
  return { html, text };
}

module.exports = { send, layout, esc, configured };
