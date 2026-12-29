import { subirImagenMail, adjuntoDeImagen } from './_lib/mail-imagen.js';

// Misma anon key pública que usa el cliente (admin.html) — no es secreta,
// el acceso real está protegido por RLS en Supabase. Se usa acá solo para
// validar, contra Supabase Auth, que quien llama a este endpoint tiene una
// sesión de admin logueada (evita que cualquiera que conozca esta URL
// pueda mandar mail con la cuenta de Resend de la organización).
const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SB_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rbW1pZnl6bGlpaW1tdGx6ZXFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExMjM0MTAsImV4cCI6MjA5NjY5OTQxMH0.QU5JBRH_rbTzUu12oeWmCDmJv6B3UUVKPA5HyeuuzSg';

// Sólo se puede enviar DESDE estas casillas. Sin esta lista, cualquiera con una
// sesión válida puede mandar correo haciéndose pasar por la empresa.
const REMITENTES_PERMITIDOS = [
  'convocatorias.arena@show-bs.com',
  'convocatorias.externos@show-bs.com'
];
// La casilla general de RR. HH. (29-dic): los documentos para firmar del Corporativo (Legajos). Sólo con «Todo el panel»
// (el rol admin), como el Corporativo; los mails de vacaciones salen de la misma casilla, desde el servidor.
const REMITENTE_RRHH = 'rrhh@show-bs.com';
const remitenteOk = (from, rol) => REMITENTES_PERMITIDOS.includes(casillaDe(from)) || (casillaDe(from) === REMITENTE_RRHH && rol === 'admin');
// Tope de destinatarios por llamada: el panel manda de a uno (incluso en el envío
// masivo, que itera). Un pedido con más es señal de abuso, no de uso normal.
const MAX_DESTINATARIOS = 5;
// Copia y copia oculta (9-dic): el panel manda la copia oculta en tandas de hasta 45; Resend acepta 50 por mail en total.
const MAX_CC = 10, MAX_TOTAL = 50;
const MAIL_OK = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;
// Roles que pueden enviar correo. Los supervisores no: sólo ven sus convocatorias.
const ROLES_PERMITIDOS = ['admin', 'admin_movistar', 'admin_externos'];

// Acepta 'casilla@dominio' o 'Nombre <casilla@dominio>'.
function casillaDe(remitente) {
  const m = String(remitente || '').match(/<([^>]+)>\s*$/);
  return (m ? m[1] : String(remitente || '')).trim().toLowerCase();
}

// Quien llama tiene que estar logueado Y tener ficha de admin en user_profiles.
// El panel decide el rol en el navegador, y ahí no se puede confiar.
async function verificarAdmin(req) {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) return { ok: false, status: 401, error: 'Falta sesión de admin (Authorization)' };
  try {
    const userRes = await fetch(`${SB_URL}/auth/v1/user`, {
      headers: { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY }
    });
    if (!userRes.ok) return { ok: false, status: 401, error: 'Sesión inválida o vencida' };
    const user = await userRes.json();

    const perfilRes = await fetch(
      `${SB_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(user.id)}&select=rol`,
      { headers: { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY } }
    );
    if (!perfilRes.ok) return { ok: false, status: 403, error: 'No se pudo verificar el permiso' };
    const perfil = await perfilRes.json();
    const rol = Array.isArray(perfil) && perfil[0] ? perfil[0].rol : null;
    if (!ROLES_PERMITIDOS.includes(rol)) {
      return { ok: false, status: 403, error: 'Tu usuario no tiene permiso para enviar correo' };
    }
    return { ok: true, user, rol };
  } catch (_) {
    return { ok: false, status: 401, error: 'No se pudo validar la sesión' };
  }
}

// Los topes de Resend. En el plan gratis son 100 mails por día (el contador se
// reinicia a la medianoche UTC) y 3.000 por mes; en los planes pagos no hay tope
// diario. En todos, 2 pedidos por segundo. Se devuelven con nombre ("cuota") para
// que el panel frene un envío masivo y diga cuántos faltan y cuándo retomar, en
// vez de seguir fallando uno por uno.
function topeDe(cuerpo, status) {
  const n = String(cuerpo && cuerpo.name || '').toLowerCase(), m = String(cuerpo && cuerpo.message || '');
  if (n === 'daily_quota_exceeded' || /daily email sending quota/i.test(m)) {
    return { cuota: 'diaria', reinicio: proximaMedianocheUTC(), error: 'Resend llegó al tope diario de mails del plan (en el gratis, 100 por día; el contador se reinicia a la medianoche UTC). Para sacar el tope hay que pasar a un plan pago en Resend.' };
  }
  if (n === 'monthly_quota_exceeded' || /monthly email sending quota/i.test(m)) {
    return { cuota: 'mensual', error: 'Resend llegó al tope mensual de mails del plan (en el gratis, 3.000). Hay que pasar a un plan pago en Resend o esperar al mes que viene.' };
  }
  if (n === 'rate_limit_exceeded' || (status === 429 && /too many requests/i.test(m))) {
    return { cuota: 'velocidad', error: 'Resend pidió ir más despacio (más de 2 envíos por segundo). Esperá unos segundos y volvé a intentar.' };
  }
  return null;
}
// Cuánto esperar antes de reintentar: lo que pida su cabecera retry-after, entre 1 y 3 segundos.
function esperaResend(respuesta) {
  const s = Number(respuesta.headers && typeof respuesta.headers.get === 'function' ? respuesta.headers.get('retry-after') : 0);
  return Math.min(3000, Math.max(1000, (s > 0 ? s : 0) * 1000));
}
function proximaMedianocheUTC() {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

// Una clave con permiso "Sending access" sirve para mandar pero no para
// consultar dominios: Resend contesta 401 con este nombre. No es un error.
function esClaveRestringida(cuerpo) {
  const n = (cuerpo && cuerpo.name) || '';
  const m = (cuerpo && cuerpo.message) || '';
  return n === 'restricted_api_key' || /restricted/i.test(m);
}

// ── Diagnóstico ───────────────────────────────────────────────
// Dice por qué no salen los mails sin exponer la clave. Son tres causas
// posibles y cada una se arregla en un lugar distinto; sin esto hay que
// adivinar entre las tres.
async function diagnostico(res) {
  const clave = process.env.RESEND_API_KEY || '';
  if (!clave) {
    res.status(200).json({
      estado: 'sin_clave',
      titulo: 'No hay clave de Resend configurada',
      detalle: 'En Vercel falta la variable de entorno RESEND_API_KEY. Hay que crearla y volver a desplegar.'
    });
    return;
  }
  if (!clave.startsWith('re_')) {
    res.status(200).json({
      estado: 'clave_rara',
      titulo: 'La clave configurada no parece de Resend',
      detalle: 'El valor de RESEND_API_KEY no empieza con "re_". Puede haber quedado un espacio, comillas o un valor pegado de otro lado.'
    });
    return;
  }
  try {
    const r = await fetch('https://api.resend.com/domains', {
      headers: { 'Authorization': `Bearer ${clave}` }
    });
    const cuerpo = await r.json().catch(() => ({}));

    if (r.status === 401 || r.status === 403) {
      if (esClaveRestringida(cuerpo)) {
        res.status(200).json({
          estado: 'ok',
          titulo: 'La clave funciona',
          detalle: 'Es una clave de sólo envío, así que no se puede verificar el dominio desde acá. Si un envío falla, el error va a decir el motivo.'
        });
        return;
      }
      res.status(200).json({
        estado: 'clave_invalida',
        titulo: 'Resend rechaza la clave',
        detalle: 'La clave que hay en Vercel fue revocada o está mal copiada. Hay que generar una nueva en Resend, reemplazarla en Vercel y volver a desplegar.'
      });
      return;
    }

    const dominios = (cuerpo.data || []).map(d => ({ nombre: d.name, estado: d.status }));
    const verificado = dominios.find(d => /show-bs\.com$/i.test(d.nombre || '') && d.estado === 'verified');
    if (verificado) {
      res.status(200).json({ estado: 'ok', titulo: 'El envío de mails está funcionando', dominios });
      return;
    }
    const existe = dominios.find(d => /show-bs\.com$/i.test(d.nombre || ''));
    res.status(200).json({
      estado: existe ? 'dominio_sin_verificar' : 'sin_dominio',
      titulo: existe ? 'El dominio show-bs.com no está verificado' : 'show-bs.com no está cargado en esta cuenta de Resend',
      detalle: existe
        ? `Figura como "${existe.estado}". Hasta que Resend verifique los registros DNS, no deja enviar desde @show-bs.com.`
        : 'La clave es válida pero pertenece a una cuenta de Resend donde no está dado de alta el dominio show-bs.com.',
      dominios
    });
  } catch (err) {
    res.status(200).json({ estado: 'error', titulo: 'No se pudo consultar a Resend', detalle: err.message });
  }
}

// ── Envío por tandas (9-dic, Mercedes: «que salga para todos, no que nosotros difundamos el link») ──
// La dispo del mes a toda la nómina: el panel manda el texto y el html una sola vez, con {{saludo}}, y hasta 100
// destinatarios; acá se arma el mail de cada uno y sale en una sola llamada a Resend (POST /emails/batch, hasta 100 por
// llamada, sin adjuntos), así no se choca con los 2 pedidos por segundo. Las direcciones mal escritas se saltean
// (Resend rechaza la tanda entera si hay una) y vuelven en «malos».
const MAX_LOTE = 100;
const escHtml = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function enviarLote(res, lote) {
  const { from, subject, text, html } = lote || {};
  const dest = Array.isArray(lote && lote.destinatarios) ? lote.destinatarios : [];
  if (!from || !subject || !text || !dest.length) { res.status(400).json({ error: 'Faltan campos requeridos' }); return; }
  if (!REMITENTES_PERMITIDOS.includes(casillaDe(from))) { res.status(403).json({ error: 'Remitente no permitido' }); return; }
  if (dest.length > MAX_LOTE) { res.status(400).json({ error: `Hasta ${MAX_LOTE} destinatarios por tanda` }); return; }
  if (!process.env.RESEND_API_KEY) { res.status(500).json({ error: 'El servidor no tiene configurada la clave de Resend (RESEND_API_KEY en Vercel).' }); return; }
  const validos = [], malos = [];
  dest.forEach((d, i) => {
    const to = String((d && d.to) || '').trim(), saludo = String((d && d.saludo) || 'Hola').replace(/[\r\n]+/g, ' ').trim().slice(0, 80) || 'Hola';
    (MAIL_OK.test(to) ? validos : malos).push({ i, to, saludo });
  });
  if (!validos.length) { res.status(200).json({ enviados: 0, malos: malos.map(x => x.i) }); return; }
  const cuerpo = validos.map(d => ({
    from, to: [d.to], subject: String(subject).slice(0, 200),
    text: String(text).split('{{saludo}}').join(d.saludo),
    ...(html ? { html: String(html).split('{{saludo}}').join(escHtml(d.saludo)) } : {})
  }));
  try {
    let response, data;
    for (let intento = 0; ; intento++) {
      response = await fetch('https://api.resend.com/emails/batch', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo)
      });
      data = await response.json().catch(() => ({}));
      if (!response.ok && intento === 0 && (topeDe(data, response.status) || {}).cuota === 'velocidad') { await new Promise(r => setTimeout(r, esperaResend(response))); continue; }
      break;
    }
    if (!response.ok) {
      const tope = topeDe(data, response.status);
      if (tope) { res.status(response.status).json({ ...tope, resend: data }); return; }
      const mensaje = String((data && data.message) || '');
      // 422: Resend no aceptó algún dato de la tanda; el panel la manda de a uno para que salgan los demás.
      res.status(response.status).json({ error: 'Resend no aceptó la tanda' + (mensaje ? ': ' + mensaje : '') + '.', validacion: response.status === 422, resend: data });
      return;
    }
    res.status(200).json({ enviados: Array.isArray(data && data.data) ? data.data.length : validos.length, malos: malos.map(x => x.i) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── El estado de los mails (9-dic, Thomas: «sumar estado del mail, enviado, no enviado, etc.») ──
// El panel guarda el id que devuelve Resend al enviar; acá se le pregunta a Resend cómo siguió cada uno (entregado,
// rebotó, demorado…). Se recorre su lista de enviados, de a 100 y de los más nuevos hacia atrás, hasta «desde» o hasta
// encontrarlos todos; si no alcanza en una llamada, vuelve «sigue» y el panel pide la siguiente. Con «para» también
// devuelve los mails a esas direcciones (para recuperar los envíos de antes de que se guardara el registro).
// Sólo vuelven los mails pedidos (por id o por destinatario), nunca la lista entera.
const PAGINAS_ESTADO = 6;
const fechaResend = t => { const n = Date.parse(String(t || '').replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/\+00(:00)?$/, 'Z')); return isNaN(n) ? 0 : n; };
// Para consultar hace falta una clave de Resend con acceso completo; la de envío (RESEND_API_KEY) es sólo de envío y no se
// toca. Va aparte, en RESEND_API_KEY_CONSULTA (17-dic), y se usa únicamente para leer; sin ella, se prueba con la de envío.
const claveConsulta = () => String(process.env.RESEND_API_KEY_CONSULTA || process.env.RESEND_API_KEY || '').trim();
// Por qué no se puede leer, para que el aviso diga qué arreglar: «falta» (el sitio no tiene la de consulta), «igual» (es la
// misma de envío) o «envio» (es otra, pero de sólo envío). Nunca vuelve nada de la clave.
const motivoConsulta = () => { const c = String(process.env.RESEND_API_KEY_CONSULTA || '').trim(); return !c ? 'falta' : c === String(process.env.RESEND_API_KEY || '').trim() ? 'igual' : 'envio'; };
// Una consulta a Resend; si pide ir más despacio, espera y prueba una vez más.
async function pedirResend(clave, ruta) {
  for (let intento = 0; ; intento++) {
    const r = await fetch('https://api.resend.com' + ruta, { headers: { 'Authorization': `Bearer ${clave}` } });
    const data = await r.json().catch(() => ({}));
    if (r.status === 429 && intento === 0) { await new Promise(x => setTimeout(x, esperaResend(r))); continue; }
    return { r, data };
  }
}
// Los códigos (para entrar, para firmar, de vacaciones) van en el asunto: nunca vuelven al panel (17-dic).
const asuntoTapado = s => { const t = String(s || '').slice(0, 200); return /c[oó]digo/i.test(t) ? t.replace(/\d[\d\s.-]*\d/g, '······') : t; };
async function estadoMails(res, pedido) {
  const clave = claveConsulta();
  if (!clave) { res.status(500).json({ error: 'El servidor no tiene configurada la clave de Resend (RESEND_API_KEY en Vercel).' }); return; }
  const ids = new Set((Array.isArray(pedido && pedido.ids) ? pedido.ids : []).slice(0, 1000).map(x => String(x || '').trim()).filter(Boolean));
  const para = new Set((Array.isArray(pedido && pedido.para) ? pedido.para : []).slice(0, 1000).map(x => String(x || '').trim().toLowerCase()).filter(x => MAIL_OK.test(x)));
  if (!ids.size && !para.size) { res.status(200).json({ mails: [], sigue: null }); return; }
  const desde = Date.parse(String((pedido && pedido.desde) || '')) || 0;
  let after = /^[\w-]{8,64}$/.test(String((pedido && pedido.after) || '')) ? String(pedido.after) : '';
  const mails = [], faltan = new Set(ids);
  try {
    for (let pag = 0; pag < PAGINAS_ESTADO; pag++) {
      const { r, data } = await pedirResend(clave, '/emails?limit=100' + (after ? '&after=' + encodeURIComponent(after) : ''));
      if (!r.ok) {
        // Una clave de sólo envío no puede consultar: el panel lo dice una vez y sigue mostrando «Enviado».
        if ((r.status === 401 || r.status === 403) && esClaveRestringida(data)) { res.status(200).json({ restringida: true, mails: [], sigue: null }); return; }
        res.status(200).json({ error: 'Resend no dejó consultar el estado' + (data && data.message ? ': ' + data.message : '') + '.', mails, sigue: null }); return;
      }
      const items = Array.isArray(data && data.data) ? data.data : [];
      for (const it of items) {
        const a = (Array.isArray(it.to) ? it.to : [it.to]).map(x => String(x || '').trim().toLowerCase()).filter(Boolean);
        const porId = ids.has(it.id), quien = a.find(x => para.has(x));
        if (!porId && !quien) continue;
        faltan.delete(it.id);
        mails.push({ id: it.id, to: quien || a[0] || '', subject: asuntoTapado(it.subject), fecha: fechaResend(it.created_at) ? new Date(fechaResend(it.created_at)).toISOString() : null, estado: String(it.last_event || '') });
      }
      const ultimo = items[items.length - 1];
      after = ultimo && data.has_more ? String(ultimo.id || '') : '';
      if (!after) break;
      if (desde && fechaResend(ultimo.created_at) && fechaResend(ultimo.created_at) < desde) { after = ''; break; }
      if (!para.size && !faltan.size) { after = ''; break; }
      if (pag < PAGINAS_ESTADO - 1) await new Promise(x => setTimeout(x, 550));
    }
    res.status(200).json({ mails, sigue: after || null });
  } catch (err) {
    res.status(200).json({ error: 'No se pudo consultar a Resend: ' + String((err && err.message) || err).slice(0, 160), mails, sigue: null });
  }
}

// ── Mails enviados (17-dic, Thomas: «¿hay una posibilidad de ver todos los mails enviados? y su detalle») ──
// La lista de Resend (guarda 30 días), de los más nuevos hacia atrás, de a 500 por llamada; el panel pide la siguiente con
// «after». Va más despacio que lo que Resend permite, para no frenar los mails que estén saliendo. Con «id», un mail entero
// como salió, sin los links: los botones de confirmar y de firmar son de la persona. Los que llevan un código o una
// contraseña no se muestran. Sólo para el admin.
const PAGINAS_ENVIADOS = 5, PAUSA_ENVIADOS = 900;
const CON_SECRETO = /c[oó]digo|contrase[nñ]a|tu acceso/i;
const listaDir = v => (Array.isArray(v) ? v : v ? [v] : []).map(x => casillaDe(x)).filter(Boolean);
const fechaISO = t => { const n = fechaResend(t); return n ? new Date(n).toISOString() : null; };
const resumenMail = it => ({ id: String(it.id || ''), de: casillaDe(it.from), para: listaDir(it.to), cc: listaDir(it.cc), cco: listaDir(it.bcc), asunto: asuntoTapado(it.subject), fecha: fechaISO(it.created_at), estado: String(it.last_event || '') });
const sinLinks = h => String(h || '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<a\b[^>]*>/gi, a => a.replace(/\s(href|target|onclick)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ''));
async function mailsEnviados(res, pedido) {
  const clave = claveConsulta();
  if (!clave) { res.status(500).json({ error: 'El servidor no tiene configurada la clave de Resend (RESEND_API_KEY en Vercel).' }); return; }
  const ID = /^[\w-]{8,64}$/, mal = (r, data) => (r.status === 401 || r.status === 403) && esClaveRestringida(data) ? { restringida: true, motivo: motivoConsulta() } : { error: 'Resend no dejó consultar' + (data && data.message ? ': ' + String(data.message).slice(0, 160) : '') + '.' };
  try {
    if (pedido.id) {
      if (!ID.test(String(pedido.id))) { res.status(400).json({ error: 'Mail inválido' }); return; }
      const { r, data } = await pedirResend(clave, '/emails/' + encodeURIComponent(pedido.id));
      if (!r.ok) { res.status(200).json(mal(r, data)); return; }
      const tapado = CON_SECRETO.test(String(data.subject || ''));
      res.status(200).json({ mail: Object.assign(resumenMail(data), { tapado, html: tapado ? '' : sinLinks(data.html), texto: tapado || data.html ? '' : String(data.text || '').replace(/(https?:\/\/[^\s?]+)\?\S+/g, '$1…') }) });
      return;
    }
    const desde = Date.parse(String(pedido.desde || '')) || 0, mails = [];
    let after = ID.test(String(pedido.after || '')) ? String(pedido.after) : '', error = null;
    for (let pag = 0; pag < PAGINAS_ENVIADOS; pag++) {
      if (pag) await new Promise(x => setTimeout(x, PAUSA_ENVIADOS));
      const { r, data } = await pedirResend(clave, '/emails?limit=100' + (after ? '&after=' + encodeURIComponent(after) : ''));
      if (!r.ok) { const m = mal(r, data); if (m.restringida) { res.status(200).json(Object.assign(m, { mails: [], sigue: null })); return; } error = m.error; break; }
      const items = Array.isArray(data && data.data) ? data.data : [], ultimo = items[items.length - 1];
      items.forEach(it => mails.push(resumenMail(it)));
      after = ultimo && data.has_more ? String(ultimo.id || '') : '';
      if (!after || (desde && fechaResend(ultimo.created_at) && fechaResend(ultimo.created_at) < desde)) break;
    }
    res.status(200).json(Object.assign({ mails, sigue: after || null }, error ? { error } : {}));
  } catch (err) {
    res.status(200).json({ error: 'No se pudo consultar a Resend: ' + String((err && err.message) || err).slice(0, 160), mails: [], sigue: null });
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST' && req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' }); return;
  }

  const chk = await verificarAdmin(req);
  if (!chk.ok) { res.status(chk.status).json({ error: chk.error }); return; }

  if (req.method === 'GET') { await diagnostico(res); return; }

  // La imagen de referencia de un puesto (9-dic): se guarda en Storage y vuelve el link (api/_lib/mail-imagen.js).
  if (req.body && req.body.subir_imagen) {
    const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!servicio) { res.status(500).json({ error: 'Falta configurar en Vercel la clave de Supabase' }); return; }
    try { res.status(200).json(await subirImagenMail(servicio, req.body.subir_imagen)); }
    catch (err) { res.status(400).json({ error: String((err && err.message) || err).slice(0, 200) }); }
    return;
  }

  // El estado de los mails enviados (9-dic): sólo consulta.
  if (req.body && req.body.estado_mails) { await estadoMails(res, req.body.estado_mails); return; }

  // Todos los mails enviados y el detalle de uno (17-dic): sólo consulta, y sólo el admin.
  if (req.body && req.body.enviados) {
    if (chk.rol !== 'admin') { res.status(403).json({ error: 'Los mails enviados los ve sólo el administrador' }); return; }
    await mailsEnviados(res, req.body.enviados); return;
  }

  // La dispo del mes a toda la nómina (9-dic): de a 100 por llamada.
  if (req.body && req.body.lote) { await enviarLote(res, req.body.lote); return; }

  const { from, to, subject, text, html, attachments } = req.body;
  if (!from || !to || !subject || !text) {
    res.status(400).json({ error: 'Faltan campos requeridos' }); return;
  }

  if (!remitenteOk(from, chk.rol)) {
    res.status(403).json({ error: 'Remitente no permitido' }); return;
  }
  const destinatarios = Array.isArray(to) ? to : [to];
  if (!destinatarios.length || destinatarios.length > MAX_DESTINATARIOS) {
    res.status(400).json({ error: `Cantidad de destinatarios inválida (máximo ${MAX_DESTINATARIOS})` }); return;
  }
  // Copia (9-dic, Mercedes: «un campo de CC fijo por convocatoria», Operaciones y RR. HH. ven las respuestas) y copia
  // oculta («un solo mail con todas en BCC, como en Gmail»). Resend acepta hasta 50 en total por mail.
  const lista = v => (Array.isArray(v) ? v : v ? [v] : []).map(x => String(x || '').trim()).filter(Boolean);
  const cc = lista(req.body.cc), bcc = lista(req.body.bcc);
  if ([...destinatarios, ...cc, ...bcc].some(x => !MAIL_OK.test(casillaDe(x)))) {
    res.status(400).json({ error: 'Hay una dirección de mail mal escrita (en Para, CC o CCO)' }); return;
  }
  if (cc.length > MAX_CC || destinatarios.length + cc.length + bcc.length > MAX_TOTAL) {
    res.status(400).json({ error: `Demasiados destinatarios en un mail (hasta ${MAX_CC} en copia y ${MAX_TOTAL} en total)` }); return;
  }
  // Los adjuntos: los PDF que arma el panel (content) y las imágenes de los puestos (url de la carpeta de imágenes).
  let adjuntos = [];
  for (const a of (Array.isArray(attachments) ? attachments : [])) {
    if (a && a.url) { const x = await adjuntoDeImagen(a); if (x) adjuntos.push(x); }
    else if (a && a.content) adjuntos.push(a);
  }

  if (!process.env.RESEND_API_KEY) {
    res.status(500).json({ error: 'El servidor no tiene configurada la clave de Resend (RESEND_API_KEY en Vercel).' });
    return;
  }

  try {
    let response, data;
    for (let intento = 0; ; intento++) {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from, to, subject, text,
          ...(cc.length ? { cc } : {}),
          ...(bcc.length ? { bcc } : {}),
          ...(html ? { html } : {}),
          ...(adjuntos.length ? { attachments: adjuntos } : {})
        })
      });
      data = await response.json();
      // Si Resend pide ir más despacio (más de 2 pedidos por segundo), se espera un
      // segundo y se prueba una vez más antes de darlo por fallado.
      if (!response.ok && intento === 0 && (topeDe(data, response.status) || {}).cuota === 'velocidad') { await new Promise(r => setTimeout(r, esperaResend(response))); continue; }
      break;
    }
    if (!response.ok) {
      const tope = topeDe(data, response.status);
      if (tope) { res.status(response.status).json({ ...tope, resend: data }); return; }
      // Resend devuelve 401/403 para cosas muy distintas: clave inválida,
      // dominio sin verificar, remitente no permitido. Antes se decía
      // "rechazó la clave" para todas, y se mandaba a cambiar una clave que
      // estaba bien. Se traduce cada caso y, si no se reconoce, se muestra
      // lo que dijo Resend tal cual.
      const nombre = String(data && data.name || '').toLowerCase();
      const mensaje = String(data && data.message || '');
      let explicacion;
      if (/domain is not verified|not verified/i.test(mensaje)) {
        explicacion = 'El dominio show-bs.com no está verificado en la cuenta de Resend de esa clave. Hay que verificarlo en Resend → Domains (registros DNS), o usar una clave de la cuenta donde ya está verificado.';
      } else if (/domain|not found/i.test(mensaje) && response.status === 403) {
        explicacion = 'La cuenta de Resend de esa clave no tiene dado de alta el dominio show-bs.com. La clave tiene que ser de la cuenta donde está el dominio.';
      } else if (nombre === 'invalid_api_key' || /api key is invalid/i.test(mensaje)) {
        explicacion = 'Resend no reconoce la clave: hay que generar una nueva en Resend → API Keys y cargarla en Vercel como RESEND_API_KEY.';
      } else if (nombre === 'restricted_api_key' || /restricted/i.test(mensaje)) {
        explicacion = 'La clave está restringida a otro dominio o a otro permiso. En Resend → API Keys, generá una con "Sending access" y dominio show-bs.com.';
      } else {
        explicacion = 'Resend no aceptó el envío' + (mensaje ? ': ' + mensaje : '') + '.';
      }
      res.status(response.status).json({ error: explicacion, resend: data });
      return;
    }
    res.status(200).json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
