// Netlify Function: solicitud de colaborador/a comercial (buscamos.linguallogy.com/comercial).
// Orden: 1) guarda en Supabase (tabla comerciales), 2) email completo a info@, 3) aviso corto a Telegram,
// 4) acuse al candidato. Si Supabase falla, la solicitud igualmente llega por email: no se pierde.
// Telegram recibe la solicitud completa (como el email) y el estado de la base y del email.
// Variables de entorno (las mismas que /api/candidatura): SUPABASE_URL, SUPABASE_SERVICE_KEY,
// TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, RESEND_API_KEY, MAIL_FROM, MAIL_TO (opcional)

export const config = { path: "/api/comercial" };

const str = (x, max = 500) => (typeof x === "string" ? x.trim().slice(0, max) : "");
const arr = (x, max = 12) => (Array.isArray(x) ? x.slice(0, max).map((v) => str(v, 80)).filter(Boolean) : []);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const json = (code, body) => new Response(JSON.stringify(body), { status: code, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const sbAuth = (k) => (k.startsWith("sb_") ? { apikey: k } : { apikey: k, Authorization: `Bearer ${k}` });

const ACK = {
  es: { s: "Hemos recibido tu solicitud - Linguallogy",
        b: (n) => `Hola, ${n}:\n\nGracias por tu interés en colaborar con Linguallogy. Hemos recibido tu solicitud.\n\nRevisamos todas las solicitudes con calma. Si tu perfil encaja con lo que buscamos, te escribiremos para hablarlo contigo.\n\nUn saludo,\nEl equipo de Linguallogy\ninfo@linguallogy.com` },
  en: { s: "We've received your application - Linguallogy",
        b: (n) => `Hi ${n},\n\nThank you for your interest in working with Linguallogy. We've received your application.\n\nWe review every application carefully. If your profile is a good fit for what we're looking for, we'll get in touch to arrange a chat.\n\nBest regards,\nThe Linguallogy team\ninfo@linguallogy.com` },
};

export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "method" });
  let c;
  try { c = await req.json(); } catch { return json(400, { error: "json" }); }
  if (!c || typeof c !== "object" || Array.isArray(c)) return json(400, { error: "json" });
  if (str(c.web_hp)) return json(200, { ok: true }); // trampa para bots: fingimos éxito y no guardamos nada

  const vias = arr(c.vias, 2).filter((v) => v === "A" || v === "B");
  const nombre = str(c.nombre, 120), email = str(c.email, 160).toLowerCase();
  const lang = c.lang === "en" ? "en" : "es";
  const errs = [];
  if (!vias.length) errs.push("vias");
  if (!nombre) errs.push("nombre");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errs.push("email");
  if (!str(c.region)) errs.push("region");
  if (!str(c.sector)) errs.push("sector");
  if (c.consent !== true) errs.push("consent");
  // preguntas obligatorias de cada vía (las mismas que exige el formulario)
  if (vias.includes("A")) { if (!arr(c.a_quien).length) errs.push("a_quien"); if (!arr(c.a_relacion).length) errs.push("a_relacion"); }
  if (vias.includes("B")) { if (!arr(c.b_vendido).length) errs.push("b_vendido"); if (!arr(c.b_anos, 3).length) errs.push("b_anos"); if (!arr(c.b_habla).length) errs.push("b_habla"); }
  if (errs.length) return json(400, { error: "fields", fields: errs });

  const row = {
    vias, nombre, email, lang_form: lang,
    region: str(c.region, 160), sector: str(c.sector, 200), zonas: arr(c.zonas, 6),
    a_quien: arr(c.a_quien), a_relacion: arr(c.a_relacion), pregunta_a: str(c.pregunta_a, 500),
    b_vendido: arr(c.b_vendido), b_anos: arr(c.b_anos, 3), b_habla: arr(c.b_habla), pregunta_b: str(c.pregunta_b, 500),
    perfil: str(c.perfil, 300), origen: str(c.origen, 60) || "-", consentimiento: true, estado: "nueva",
  };

  // 1) Supabase
  let id = null, stored = false;
  const SB_URL = String(process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const SB_KEY = String(process.env.SUPABASE_SERVICE_KEY || "").trim();
  if (SB_URL && SB_KEY) {
    // Duplicados: si el mismo email envió una solicitud en los últimos 30 minutos, no la repetimos
    try {
      const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
      const q = await fetch(`${SB_URL}/rest/v1/comerciales?select=id&email=eq.${encodeURIComponent(email)}&created_at=gte.${encodeURIComponent(since)}&order=id.desc&limit=1`, { headers: sbAuth(SB_KEY) });
      if (q.ok) { const [d] = await q.json(); if (d?.id) return json(200, { ok: true, ref: `C-${d.id}`, duplicate: true }); }
    } catch (e) { console.error("supabase: comprobación de duplicados", String(e).slice(0, 200)); }
    try {
      // Clave única en la base: dos envíos simultáneos del mismo email en la misma franja de 30 min no crean dos filas
      const dedupe_key = `${email}|${Math.floor(Date.now() / (30 * 60 * 1000))}`;
      const ins = (body) => fetch(`${SB_URL}/rest/v1/comerciales`, { method: "POST", headers: { ...sbAuth(SB_KEY), "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(body) });
      let r = await ins({ ...row, dedupe_key });
      if (r.status === 409) { // ya existe: devolvemos el número de la primera solicitud, sin segundo email
        const q = await fetch(`${SB_URL}/rest/v1/comerciales?select=id&dedupe_key=eq.${encodeURIComponent(dedupe_key)}&limit=1`, { headers: sbAuth(SB_KEY) });
        const [d] = q.ok ? await q.json() : [];
        return json(200, { ok: true, ref: d?.id ? `C-${d.id}` : "C-?", duplicate: true });
      }
      if (r.status === 400) { // tabla creada con la versión anterior del SQL (sin columna dedupe_key): guardamos igualmente
        const t = await r.text(); console.error("supabase", 400, t.slice(0, 200));
        if (t.includes("dedupe_key")) r = await ins(row);
      }
      if (r.ok) { const [s] = await r.json(); id = s?.id ?? null; stored = true; }
      else if (!r.bodyUsed) console.error("supabase", r.status, (await r.text()).slice(0, 300));
    } catch (e) { console.error("supabase: sin conexión", String(e).slice(0, 200)); }
  } else console.error("config: falta SUPABASE_URL o SUPABASE_SERVICE_KEY");

  const ref = id ? `C-${id}` : `C-${Date.now().toString(36).toUpperCase()}`;
  const L = [
    ["Referencia", ref], ["Vía", vias.join(" + ")], ["Nombre", nombre], ["Email", email], ["País o región", row.region],
    ["Sector o canal", row.sector], ["Zonas", row.zonas.join(", ") || "-"],
  ];
  if (vias.includes("A")) L.push(["A · A quién", row.a_quien.join(", ") || "-"], ["A · Relación", row.a_relacion.join(", ") || "-"], ["A · Tipo de empresa", row.pregunta_a || "-"]);
  if (vias.includes("B")) L.push(["B · Ha vendido", row.b_vendido.join(", ") || "-"], ["B · Años vendiendo B2B", row.b_anos.join(", ") || "-"], ["B · Habla con", row.b_habla.join(", ") || "-"], ["B · Empresas a las que se dirigiría", row.pregunta_b || "-"]);
  L.push(["Perfil", row.perfil || "-"], ["Idioma del formulario", lang], ["Origen", row.origen], ["Protección de datos", "aceptada"], ["Guardada en la base de datos", stored ? "sí" : "NO (revisar Supabase)"]);
  const texto = L.map(([k, v]) => `${k}: ${v}`).join("\n");
  const html = `<h2 style="font-family:sans-serif">Nueva solicitud comercial ${esc(ref)}</h2><table style="font-family:sans-serif;border-collapse:collapse">` +
    L.map(([k, v]) => `<tr><td style="padding:6px 12px;border-bottom:1px solid #ddd;color:#555;vertical-align:top">${esc(k)}</td><td style="padding:6px 12px;border-bottom:1px solid #ddd"><b>${esc(v)}</b></td></tr>`).join("") + "</table>";

  // 2) email completo a info@
  let mailed = false;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.MAIL_FROM, to: [process.env.MAIL_TO || "info@linguallogy.com"], reply_to: email,
        subject: `Solicitud comercial ${ref} - Vía ${vias.join("+")} - ${nombre}`, html, text: texto }),
    });
    mailed = r.ok; if (!r.ok) console.error("mail info", r.status, (await r.text()).slice(0, 200));
  } catch (e) { console.error("mail info", String(e).slice(0, 200)); }

  if (!stored && !mailed) return json(500, { error: "deliver" }); // la página mostrará el plan B (copiar texto / abrir correo)

  // 3) Telegram: la solicitud completa, igual que el email
  try {
    await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, disable_web_page_preview: true,
        text: (() => {
          const lines = L.filter(([k]) => k !== "Guardada en la base de datos" && k !== "Referencia" && k !== "Protección de datos")
            .map(([k, v]) => `${k}: ${String(v).slice(0, 700)}`);
          const t = [`Nueva solicitud comercial ${ref}`, "", ...lines, "",
            `Base de datos: ${stored ? "guardada" : "NO guardada"}`, `Email a info@: ${mailed ? "enviado" : "NO enviado"}`].join("\n");
          return t.length > 4000 ? t.slice(0, 3990) + "\n[...]" : t;
        })() }),
    });
  } catch (e) { console.error("telegram"); }

  // 4) acuse al candidato
  try {
    const m = ACK[lang];
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.MAIL_FROM, to: [email], reply_to: "info@linguallogy.com", subject: m.s, text: m.b(nombre) }),
    });
    if (!r.ok) console.error("mail ack", r.status);
  } catch (e) { console.error("mail ack"); }

  return json(200, { ok: true, ref });
};
