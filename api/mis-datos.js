// El link para que cada uno actualice sus datos (convocatorias.show-bs.com/mis-datos).
//
// La persona pone su CUIL; si está inscripta, le llega un link a la casilla
// que dejó al inscribirse. Con el CUIL solo no alcanza para cambiar nada: si
// alcanzara, cualquiera podría cambiarle el CBU a otro. El link vence en 24
// horas y la base guarda sólo su huella (ver mis-datos.sql).
//
// Desde el panel, un admin también se lo puede mandar a alguien (por ejemplo,
// para que complete la fecha de nacimiento o los estudios): misma página,
// otro texto en el mail.
//
// Pedir el link necesita la clave de servidor de Supabase (la función que lo
// crea no la puede llamar nadie más) y la de Resend, para mandar el mail. Las
// dos van como variables de entorno en Vercel, nunca en el código.

import { manejarVacaciones } from './_lib/vacaciones.js';
import { manejarIngreso } from './_lib/ingreso.js';
import { armarMail as armarMailSBS } from './_lib/mail-sbs.js';

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SB_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rbW1pZnl6bGlpaW1tdGx6ZXFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExMjM0MTAsImV4cCI6MjA5NjY5OTQxMH0.QU5JBRH_rbTzUu12oeWmCDmJv6B3UUVKPA5HyeuuzSg';
const SITIO = 'https://convocatorias.show-bs.com';
const ROLES_ADMIN = ['admin', 'admin_movistar', 'admin_externos'];

// Para invitar desde el panel: logueado y con ficha de admin.
async function verificarAdmin(req) {
  const token = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { ok: false, status: 401, error: 'Falta sesión de admin' };
  try {
    const userRes = await fetch(`${SB_URL}/auth/v1/user`, { headers: { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY } });
    if (!userRes.ok) return { ok: false, status: 401, error: 'Sesión inválida o vencida' };
    const user = await userRes.json();
    const perfilRes = await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(user.id)}&select=rol`,
      { headers: { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY } });
    if (!perfilRes.ok) return { ok: false, status: 403, error: 'No se pudo verificar el permiso' };
    const perfil = await perfilRes.json();
    const rol = Array.isArray(perfil) && perfil[0] ? perfil[0].rol : null;
    if (!ROLES_ADMIN.includes(rol)) return { ok: false, status: 403, error: 'Tu usuario no tiene permiso para mandar este link' };
    return { ok: true, user };
  } catch (_) {
    return { ok: false, status: 401, error: 'No se pudo validar la sesión' };
  }
}

// "maria.perez@gmail.com" → "ma***@gmail.com": que sepa a dónde fue, sin mostrar la casilla entera.
export function enmascarar(email) {
  const [u, dom] = String(email || '').split('@');
  if (!dom) return '';
  return u.slice(0, Math.min(2, u.length)) + '***@' + dom;
}


// El mail: corto, con el botón y la aclaración de que vence.
// motivo (sólo desde el panel, "Revisar los CBU"): 'cbu' si el que tenemos no es válido; 'cbu_falta' si no hay.
export function armarMail({ nombre, link, invitado, inscripciones, motivo }) {
  const hola = nombre ? `Hola, ${String(nombre).trim().split(/\s+/)[0]}` : 'Hola';
  const cbu = invitado && (motivo === 'cbu' || motivo === 'cbu_falta') ? motivo : '';
  const intro = cbu === 'cbu'
    ? 'Revisamos tu CBU y no es válido: los números no dan o es de una billetera virtual, y así no te podemos pagar. Entrá desde este link y cargá el CBU de una cuenta bancaria a tu nombre (son 22 números). Te lleva un minuto.'
    : cbu === 'cbu_falta'
    ? 'No tenemos el CBU de tu cuenta bancaria y sin él no te podemos pagar. Entrá desde este link y cargalo (son 22 números, de una cuenta a tu nombre). Te lleva un minuto.'
    : invitado
    ? 'Necesitamos que revises y completes tus datos (la fecha de nacimiento, los estudios, la cuenta para pagarte…). Te lleva un par de minutos.'
    : inscripciones
      ? 'Pediste ver tus inscripciones. Desde este link ves dónde estás anotado/a, podés darte de baja y actualizar tus datos.'
      : 'Pediste ver tus datos. Desde este link los actualizás o, si todavía no te inscribiste, completás tu inscripción.';
  const text = `${hola}:\n\n${intro}\n\n${link}\n\nEl link es personal y vence en 24 horas. Si no lo pediste vos, ignorá este mail: tus datos no cambian.\n\nShow Business Solutions`;
  const html = armarMailSBS({
    titulo: cbu === 'cbu' ? 'Revisá tu CBU' : cbu === 'cbu_falta' ? 'Cargá tu CBU' : invitado ? 'Actualizá tus datos' : inscripciones ? 'Tus inscripciones' : 'Tus datos',
    hola, parrafos: [intro], boton: inscripciones ? 'Ver mis inscripciones' : 'Actualizar mis datos', link,
    pie: 'El link es personal y vence en 24 horas. Si no lo pediste vos, ignorá este mail: tus datos no cambian.', instagram: true }).html;
  return { subject: cbu === 'cbu' ? 'Revisá tu CBU — Show Business Solutions' : cbu === 'cbu_falta' ? 'Cargá tu CBU — Show Business Solutions' : invitado ? 'Actualizá tus datos — Show Business Solutions' : inscripciones ? 'Tu link para ver tus inscripciones' : 'Tu link para actualizar tus datos', text, html };
}

// Si Resend contestó 429 por velocidad ("rate_limit_exceeded"): no por el tope diario o mensual.
async function resendPideEsperar(respuesta) {
  if (!respuesta || respuesta.ok || respuesta.status !== 429 || typeof respuesta.json !== 'function') return false;
  const cuerpo = await respuesta.json().catch(() => null);
  return /rate_limit|too many requests/i.test(JSON.stringify(cuerpo || {}));
}
// Cuánto esperar antes de reintentar: lo que pida su cabecera retry-after, entre 1 y 3 segundos.
function esperaResend(respuesta) {
  const s = Number(respuesta.headers && typeof respuesta.headers.get === 'function' ? respuesta.headers.get('retry-after') : 0);
  return Math.min(3000, Math.max(1000, (s > 0 ? s : 0) * 1000));
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Método no permitido' }); }
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '', resend = process.env.RESEND_API_KEY || '';
  const cuerpo = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  if (!servicio || !resend) {
    // El detalle (qué variable falta) sólo para el panel; a la persona, un mensaje que entienda.
    const faltan = [!servicio && 'SUPABASE_SERVICE_ROLE_KEY', !resend && 'RESEND_API_KEY'].filter(Boolean);
    return res.status(500).json({ error: cuerpo.invitar ? 'Falta configurar en Vercel: ' + faltan.join(' y ') + '.' : 'Ahora no podemos mandarte el link. Probá de nuevo más tarde.' });
  }
  // La solicitud de vacaciones del personal corporativo (24-nov): el código para entrar y los avisos de cada paso.
  // Va acá porque Vercel está en el tope de funciones; la lógica está en _lib/vacaciones.js.
  if (cuerpo.vacaciones) return manejarVacaciones(cuerpo, res, { servicio, resend });
  // El código por mail para entrar al panel desde un aparato nuevo (15-dic): _lib/ingreso.js.
  if (cuerpo.ingreso) return manejarIngreso(req, cuerpo, res, { servicio, resend, anon: SB_ANON_KEY });

  const cuit = String(cuerpo.cuit || '').replace(/\D/g, '');
  if (cuit.length !== 11) return res.status(400).json({ error: 'El CUIL tiene que tener 11 números.' });
  const invitado = !!cuerpo.invitar;
  let pedidoPor = 'persona';
  if (invitado) {
    const auth = await verificarAdmin(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    pedidoPor = auth.user.email || 'admin';
  }

  // El link (lo crea la base; esta función sólo la puede usar el servidor).
  let r;
  try {
    const resp = await fetch(`${SB_URL}/rest/v1/rpc/mis_datos_link`, {
      method: 'POST',
      headers: { 'apikey': servicio, 'Authorization': `Bearer ${servicio}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_cuit: cuit, p_pedido_por: pedidoPor })
    });
    r = await resp.json();
    if (!resp.ok) return res.status(500).json({ error: 'No se pudo crear el link' + (r && r.message ? ': ' + r.message : '') });
  } catch (err) {
    return res.status(500).json({ error: 'No se pudo crear el link' });
  }
  if (!r || !r.ok) {
    const m = r && r.motivo;
    if (m === 'no_encontrado') return res.status(404).json({ error: invitado ? 'Esa persona no tiene un mail cargado.' : 'No encontramos una inscripción con ese CUIL. Revisá los números o inscribite en el formulario.' });
    // 8-dic (seguridad-mis-datos-8dic.sql): está en la nómina sin mail y la inscripción con mail es posterior
    // (la pudo mandar otra persona con su CUIL): el link no sale hasta que RR. HH. le cargue el mail en la ficha.
    if (m === 'confirmar_mail') return res.status(409).json({ error: invitado ? 'Esa persona no tiene un mail confirmado en la nómina: cargalo en su ficha y volvé a mandarlo.' : 'Para cuidar tus datos, primero RR. HH. tiene que confirmar tu mail. Escribinos y te lo cargamos; después pedí el link de nuevo.' });
    if (m === 'muchos') return res.status(429).json({ error: `Ya te mandamos varios links en la última hora a ${enmascarar(r.email)}. Revisá tu casilla (y el correo no deseado) o probá más tarde.` });
    if (m === 'ocupado') return res.status(429).json({ error: 'Estamos recibiendo muchos pedidos. Probá de nuevo en un rato.' });
    return res.status(400).json({ error: 'Revisá el CUIL.' });
  }

  // El mail, desde la casilla del área.
  const link = `${SITIO}/mis-datos?t=${encodeURIComponent(r.token)}`;
  const mail = armarMail({ nombre: r.nombre, link, invitado, inscripciones: !invitado && cuerpo.para === 'inscripciones', motivo: cuerpo.motivo });
  const from = r.area === 'movistar_arena' ? 'convocatorias.arena@show-bs.com' : 'convocatorias.externos@show-bs.com';
  try {
    let envio;
    for (let intento = 0; ; intento++) {
      envio = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${resend}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [r.email], subject: mail.subject, text: mail.text, html: mail.html })
      });
      // Resend admite 2 pedidos por segundo para toda la cuenta. Si pide ir más
      // despacio, se espera lo que dice (1 a 3 s) y se prueba una vez más.
      if (intento === 0 && (await resendPideEsperar(envio))) { await new Promise(r => setTimeout(r, esperaResend(envio))); continue; }
      break;
    }
    if (!envio.ok) return res.status(502).json({ error: 'No se pudo mandar el mail. Probá de nuevo en un rato.' });
  } catch (_) {
    return res.status(502).json({ error: 'No se pudo mandar el mail. Probá de nuevo en un rato.' });
  }
  return res.status(200).json({ ok: true, email: enmascarar(r.email) });
}
