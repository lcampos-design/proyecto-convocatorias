// Recordatorios de disponibilidad y la consulta de Operaciones (28-dic-2026).
//
// Mercedes (RR. HH.): «cuando queremos enviar un recordatorio únicamente a quienes no completaron la disponibilidad,
// tenemos que armar un grupo nuevo, modificar los destinatarios de la disponibilidad original, realizar el envío y después
// volver a configurar los grupos anteriores… Poder programar recordatorios automáticos, actualizando los pendientes al
// momento de cada envío… Contar con un acceso de consulta para Operaciones, desde donde puedan visualizar las respuestas
// actualizadas sin tener permisos de edición o envío».
//
// El panel guarda en config.dispo_seguimiento {id de la disponibilidad: {clave, area, ids, auto, mail}}: ids son las fichas
// habilitadas hoy (las de su selección, sin los OUT ni los sacados; el panel las pone al día cuando cambia la nómina), auto
// es lo programado y mail, el recordatorio como sale del panel (con {{saludo}}).
//
// pasadaDispo: la llama api/recordatorios.js en la vuelta de los back-ups (el script de Google, cada 5 minutos; no hubo que
// tocar el script). En cada disponibilidad con los automáticos prendidos, si es la hora de uno (y hasta 3 horas después),
// manda el recordatorio a los habilitados que en ese momento todavía no respondieron, sin los OUT, sin mail, ni quien
// recibió un mail de esa disponibilidad en las últimas 20 horas (en una privada, tampoco a quien no tiene CUIL en la ficha).
// Cada uno se reclama en la base justo antes de mandarle (dispo_reclamar, dispo-recordatorios.sql), de a uno por
// disponibilidad y con el mismo reclamo que el de a mano del panel: dos pasadas a la vez, o el panel y el servidor a la vez,
// no le mandan dos. A Resend va con Idempotency-Key ('dispo-' + la fila). Sin el SQL no manda nada. Sólo de 9 a 21, el link
// abierto y la disponibilidad sin archivar. Todo lo que lee de la base, de a mil (Supabase no da más por pedido).
//
// La consulta de Operaciones: un link por disponibilidad (/consulta?t=…), firmado con PRESENTES_CLAVE como los informes,
// que se regenera desde el panel (el anterior deja de andar) o se quita. Muestra el nombre, la posición y los días y turnos
// de cada uno, armados acá con lo mínimo: sin CUIL, mail, teléfono ni CBU, y sin nada que cambie la base.
import crypto from 'crypto';
import { esFijo } from './areas.js';

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SITIO = 'https://convocatorias.show-bs.com';
const TZ = 'America/Argentina/Buenos_Aires';
export const TOPE = 15, RECIENTE_H = 20, VENTANA_H = 3;
const CASILLAS = ['convocatorias.arena@show-bs.com', 'convocatorias.externos@show-bs.com'];
export const MAIL_OK = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ── Documento y nombre (los mismos que el panel: normDoc, docNucleo, nombrePropio) ──
export function docNucleo(v) {
  const s = String(v || ''), u = s.toUpperCase().replace(/[^0-9A-Z]/g, '');
  const t = /^[XYZ]?\d{7,8}[A-Z]$/.test(u) ? u : s.replace(/\D/g, '');
  if (!t || /[A-Z]/.test(t)) return t;
  if (t.length === 11) return t.slice(2, 10).replace(/^0+/, '');
  if (t.length === 7 || t.length === 8) return t.replace(/^0+/, '');
  return t;
}
const MINUS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'da', 'do', 'dos', 'das', 'van', 'von', 'di']);
export function nombreLindo(v) {
  return String(v || '').trim().toLowerCase().split(/(\s+|-)/).map((p, i) => !p || /^(\s+|-)$/.test(p) ? p : i > 0 && MINUS.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)).join('');
}
const pelar = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const saludoDe = nombre => { const n = nombreLindo(String(nombre || '').trim().split(/\s+/)[0] || ''); return n ? 'Hola ' + n : 'Hola'; };

// ── Fechas (Argentina, UTC-3 todo el año) ──
const diaAR = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const horaAR = d => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(d));
const esDia = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const esSlot = v => /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(String(v || ''));
export const msDeSlot = s => Date.parse(s.slice(0, 10) + 'T' + s.slice(11, 13) + ':00:00-03:00');
const masDias = (dia, n) => { const d = new Date(dia + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const fechasDe = conv => String((conv && conv.fecha) || '').split(',').map(x => x.trim()).filter(esDia).sort();

// Los horarios de un programa: «cada N días a las H» desde un día hasta otro (sin «hasta», hasta el último día de la
// disponibilidad) o fechas sueltas ('YYYY-MM-DDTHH'). Nunca después del último día de la disponibilidad.
export function slotsAuto(auto, ultimoDia) {
  if (!auto || typeof auto !== 'object') return [];
  let l = [];
  if (auto.modo === 'fechas') l = (Array.isArray(auto.fechas) ? auto.fechas : []).map(String).filter(esSlot);
  else {
    const cada = Math.min(14, Math.max(1, Math.round(Number(auto.cada) || 1))), hora = Math.min(20, Math.max(9, Math.round(Number(auto.hora) || 10)));
    const desde = esDia(auto.desde) ? auto.desde : '', tope = [esDia(auto.hasta) ? auto.hasta : '', ultimoDia || ''].filter(Boolean).sort()[0] || (desde ? masDias(desde, 120) : '');
    if (!desde) return [];
    for (let d = desde, i = 0; d <= tope && i < 400; d = masDias(d, cada), i++) l.push(d + 'T' + String(hora).padStart(2, '0'));
  }
  return [...new Set(l)].filter(s => !ultimoDia || s.slice(0, 10) <= ultimoDia).sort();
}
// El horario que toca ahora (desde su hora y hasta VENTANA_H horas después), o null. No cuenta los de antes de prenderlo.
export function slotDebido(auto, ahora, ultimoDia) {
  const desdeMs = Date.parse((auto && auto.creado) || '') - 60000;
  const l = slotsAuto(auto, ultimoDia).filter(s => { const t = msDeSlot(s); return t <= ahora && ahora < t + VENTANA_H * 36e5 && (isNaN(desdeMs) || t >= desdeMs); });
  return l.length ? l[l.length - 1] : null;
}
export function proximoSlot(auto, ahora, ultimoDia) { return slotsAuto(auto, ultimoDia).find(s => msDeSlot(s) > ahora) || null; }

// ── A quién le toca ──
// ids: los habilitados (en orden) · personas: sus fichas · respuestas: las de la disponibilidad · mails: los de dispo_mails
// de las últimas horas (y los de este horario) · privada: si la disponibilidad es privada (sin CUIL no la puede completar).
// Es una primera cuenta: lo que decide es dispo_reclamar en la base, justo antes de cada mail.
export function aQuienes({ ids, personas, respuestas, mails, ahora, tanda, privada }) {
  const porId = new Map((personas || []).map(p => [p.id, p]));
  const docs = new Set(), nombres = new Set();
  (respuestas || []).forEach(r => { const d = docNucleo(r.cuit); if (d) docs.add(d); const n = pelar(r.nombre); if (n) nombres.add(n); });
  // Lo reciente, por la ficha y por el mail (dos fichas con el mismo mail: si a ese mail le llegó algo, no se repite).
  const limite = ahora - RECIENTE_H * 36e5, recientes = new Set(), recMail = new Set(), fallidos = new Set();
  const anotar = m => { recientes.add(m.persona_id); const e = String(m.email || '').trim().toLowerCase(); if (e) recMail.add(e); };
  (mails || []).forEach(m => {
    if (!m || !m.persona_id) return;
    const t = Date.parse(m.fecha || ''), fallo = String(m.estado || '') === 'fallo';
    // De este horario: sólo se vuelve a intentar el que frenó el tope de Resend (o la pasada sin tiempo). El que falló por
    // otra cosa espera al horario siguiente (no ocupa el lote en cada pasada) y el que quedó «enviando» pudo haber salido.
    if (m.tanda === tanda) { if (!fallo) anotar(m); else if (!/^tope/.test(String(m.detalle || ''))) fallidos.add(m.persona_id); return; }
    if (!fallo && !isNaN(t) && t >= limite) anotar(m);
  });
  const van = [], motivos = { respondio: 0, out: 0, sin_mail: 0, sin_cuil: 0, reciente: 0, repetido: 0, fallo: 0, no_esta: 0 }, vistosMail = new Set(), vistosDoc = new Set();
  (ids || []).forEach(id => {
    const p = porId.get(id); if (!p) { motivos.no_esta++; return; }
    if (p.out_flag) { motivos.out++; return; }
    const d = docNucleo(p.cuit);
    if (d ? docs.has(d) : nombres.has(pelar(p.nombre))) { motivos.respondio++; return; }
    if (privada && !d) { motivos.sin_cuil++; return; }   // privada: sin CUIL en la ficha no la puede completar
    const m = String(p.email || '').trim().toLowerCase();
    if (!MAIL_OK.test(m)) { motivos.sin_mail++; return; }
    if (vistosMail.has(m) || (d && vistosDoc.has(d))) { motivos.repetido++; return; }
    vistosMail.add(m); if (d) vistosDoc.add(d);
    if (fallidos.has(id)) { motivos.fallo++; return; }
    if (recientes.has(id) || recMail.has(m)) { motivos.reciente++; return; }
    van.push(p);
  });
  return { van, motivos };
}

// ── Supabase y Resend (con tiempo máximo: una llamada colgada no se come la función) ──
const SB_MS = 10000, RESEND_MS = 15000;
function sbFetch(servicio, ruta, op = {}) {
  return fetch(`${SB_URL}/rest/v1/${ruta}`, {
    method: op.method || 'GET',
    headers: Object.assign({ 'apikey': servicio, 'Authorization': `Bearer ${servicio}`, 'Content-Type': 'application/json' }, op.headers || {}),
    body: op.body === undefined ? undefined : JSON.stringify(op.body),
    signal: AbortSignal.timeout(op.ms || SB_MS)
  });
}
async function sbJson(servicio, ruta, op) {
  try { const r = await sbFetch(servicio, ruta, op); const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (_) {} return { ok: r.ok, status: r.status, data: j }; }
  catch (e) { return { ok: false, status: 0, data: null, error: String((e && e.message) || e) }; }
}
const sbAnotar = (servicio, id, cambios) => sbFetch(servicio, `dispo_mails?id=eq.${id}`, { method: 'PATCH', body: cambios }).then(r => r.ok, () => false);
// Todo lo de una consulta, de a mil (Supabase devuelve como mucho mil por pedido). La ruta lleva su orden (por una columna
// que no cambia, así no se saltea nada); con clave, sin repetidos.
async function todas(servicio, ruta, clave) {
  const out = [], vistos = new Set();
  for (let desde = 0; desde < 100000; desde += 1000) {
    const r = await sbJson(servicio, `${ruta}&limit=1000&offset=${desde}`);
    if (!r.ok || !Array.isArray(r.data)) return null;
    r.data.forEach(x => { const k = clave ? x[clave] : null; if (k != null) { if (vistos.has(k)) return; vistos.add(k); } out.push(x); });
    if (r.data.length < 1000) break;
  }
  return out;
}
const espera = ms => new Promise(r => setTimeout(r, ms));
// clave: el Idempotency-Key ('dispo-' + la fila): si el mismo pedido llega dos veces a Resend, sale una.
async function mandar(resend, mail, clave) {
  for (let intento = 0; ; intento++) {
    let r, cuerpo;
    try {
      r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: Object.assign({ 'Authorization': `Bearer ${resend}`, 'Content-Type': 'application/json' }, clave ? { 'Idempotency-Key': clave } : {}), body: JSON.stringify(mail), signal: AbortSignal.timeout(RESEND_MS) });
      cuerpo = await r.json().catch(() => null);
    } catch (e) { return { ok: false, incierto: true, error: 'Resend no contestó a tiempo: puede haber salido' }; }
    if (r.ok) return { ok: true, id: (cuerpo && cuerpo.id) || null };
    if (intento === 0 && r.status === 429) { await espera(1500); continue; }
    return { ok: false, tope: r.status === 429, error: (cuerpo && (cuerpo.message || cuerpo.error)) || ('Resend contestó ' + r.status) };
  }
}
// El reclamo en la base (dispo_reclamar, dispo-recordatorios.sql): el mismo que usa el panel para el de a mano.
async function reclamar(servicio, { conv, p, tanda }) {
  const r = await sbJson(servicio, 'rpc/dispo_reclamar', { method: 'POST', body: { p_conv: conv, p_persona: p.id, p_email: String(p.email || '').trim(), p_tipo: 'automatico', p_tanda: tanda, p_por: 'Automático' } });
  if (!r.ok) return { ok: false, falta: r.status === 404 || /PGRST202|could not find the function/i.test(JSON.stringify(r.data || '')) };
  const d = Array.isArray(r.data) ? r.data[0] : r.data;
  return { ok: true, id: (d && d.id) || null, motivo: (d && d.motivo) || 'ya' };
}
const enTandas = (l, n) => { const out = []; for (let i = 0; i < l.length; i += n) out.push(l.slice(i, i + n)); return out; };
async function personasDe(servicio, ids, campos) {
  const out = [];
  for (const t of enTandas([...new Set(ids)].filter(x => /^[0-9a-f-]{36}$/i.test(x)), 120)) {
    const r = await sbJson(servicio, `personas?select=${campos}&id=in.(${t.join(',')})&order=id`);
    if (!r.ok) return null;
    (r.data || []).forEach(p => out.push(p));
  }
  return out;
}
// Las respuestas de una disponibilidad (una por CUIL: conv_id y cuit no se repiten), todas.
const respuestasDe = (servicio, conv, campos) => todas(servicio, `disponibilidad?select=${campos}&conv_id=eq.${conv}&order=cuit.asc,nombre.asc`);
async function leerConfig(servicio, claves) {
  const r = await sbJson(servicio, `config?select=key,value&key=in.(${claves.join(',')})`);
  if (!r.ok) return null;
  return Object.fromEntries((r.data || []).map(x => [x.key, x.value]));
}
const objeto = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};

// El mail guardado por el panel, controlado: desde una casilla de RR. HH., con asunto y texto.
function mailValido(m) {
  if (!m || !CASILLAS.includes(String(m.from || '')) || !String(m.subject || '').trim() || !String(m.text || '').trim()) return null;
  return { from: m.from, subject: String(m.subject).slice(0, 200), text: String(m.text), html: m.html ? String(m.html) : '' };
}

export async function pasadaDispo({ servicio, resend, simular, ahora, hasta }) {
  const ya = ahora instanceof Date ? ahora : new Date(), t = ya.getTime(), limite = hasta || (Date.now() + 40000);
  if (Date.now() > limite - 5000) return { ok: true, sin_tiempo: true, enviados: 0 };
  const cfg = await leerConfig(servicio, ['dispo_seguimiento', 'archivadas', 'dispo_privadas']);
  if (!cfg) return { ok: false, error: 'No se pudo leer la configuración' };
  const seg = objeto(cfg.dispo_seguimiento), archivadas = new Set(Array.isArray(cfg.archivadas) ? cfg.archivadas.map(String) : []), privadas = objeto(cfg.dispo_privadas);
  const prendidas = Object.keys(seg).filter(id => /^[0-9a-f-]{36}$/i.test(id) && seg[id] && seg[id].auto && seg[id].auto.activo);
  if (!prendidas.length) return { ok: true, dispos: 0, enviados: 0 };
  const hora = horaAR(ya);
  if (!simular && (hora < 9 || hora >= 21)) return { ok: true, fuera_de_hora: true, dispos: prendidas.length, enviados: 0 };
  const rt = await sbJson(servicio, 'dispo_mails?select=id&limit=1');
  if (!rt.ok) return { ok: false, error: rt.status === 404 || /PGRST205/.test(JSON.stringify(rt.data || '')) ? 'Falta correr dispo-recordatorios.sql: sin el registro no sale ningún recordatorio automático' : 'No se pudo leer el registro de mails' };
  const rc = await sbJson(servicio, `convocatorias?select=id,nombre,fecha,disp_abierta&id=in.(${prendidas.join(',')})`);
  if (!rc.ok) return { ok: false, error: 'No se pudieron leer las disponibilidades' };
  const convDe = new Map((rc.data || []).map(c => [c.id, c]));
  const total = { ok: true, dispos: 0, enviados: 0, problemas: 0, detalle: [] };
  let quedan = TOPE, fallos = 0, cortar = false;
  for (const id of prendidas) {
    const s = seg[id], conv = convDe.get(id), f = fechasDe(conv), ultimo = f[f.length - 1] || '';
    if (!conv || archivadas.has(id) || !conv.disp_abierta) continue;
    total.dispos++;
    const slot = slotDebido(s.auto, t, ultimo), fila = { disponibilidad: conv.nombre, horario: slot, proximo: proximoSlot(s.auto, t, ultimo), van: 0, enviados: 0 };
    total.detalle.push(fila);
    if (!slot || cortar) continue;
    const mail = mailValido(s.mail);
    if (!mail) { fila.error = 'Falta el mail del recordatorio: hay que volver a guardar el programa desde el panel'; total.problemas++; continue; }
    const tanda = 'auto:' + slot, ids = (Array.isArray(s.ids) ? s.ids : []).map(String);
    const desdeIso = new Date(t - RECIENTE_H * 36e5).toISOString();
    const [rr, rm, per] = await Promise.all([
      respuestasDe(servicio, id, 'cuit,nombre'),
      todas(servicio, `dispo_mails?select=id,persona_id,email,fecha,estado,detalle,tanda&conv_id=eq.${id}&or=(fecha.gte.${encodeURIComponent('"' + desdeIso + '"')},tanda.eq.${encodeURIComponent('"' + tanda + '"')})&order=id.asc`, 'id'),
      personasDe(servicio, ids, 'id,nombre,cuit,email,out_flag')
    ]);
    if (!rr || !rm || !per) { fila.error = 'No se pudo leer quién falta'; total.problemas++; continue; }
    const plan = aQuienes({ ids, personas: per, respuestas: rr, mails: rm, ahora: t, tanda, privada: !!privadas[id] });
    fila.van = plan.van.length; fila.motivos = plan.motivos;
    if (simular || !plan.van.length) continue;
    // Cada uno se reclama en la base justo antes de mandarle (dispo_reclamar: de a uno por disponibilidad, con el de a mano
    // del panel): si a esa persona o a su casilla le llegó algo en las últimas 20 horas, o ya está en este horario, no va.
    fila.ya = 0;
    for (const p of plan.van) {
      if (cortar || quedan <= 0 || fallos >= TOPE) { cortar = true; break; }
      if (Date.now() > limite - 5000) { cortar = true; fila.sin_tiempo = true; break; }
      const rq = await reclamar(servicio, { conv: id, p, tanda });
      if (!rq.ok) { fila.error = rq.falta ? 'Falta correr dispo-recordatorios.sql (dispo_reclamar): sin eso no sale ninguno' : 'No se pudo anotar el envío'; total.problemas++; break; }
      if (!rq.id) { fila.ya++; continue; }
      const saludo = saludoDe(p.nombre);
      const envio = await mandar(resend, Object.assign({ from: mail.from, to: [String(p.email).trim()], subject: mail.subject, text: mail.text.split('{{saludo}}').join(saludo) }, mail.html ? { html: mail.html.split('{{saludo}}').join(esc(saludo)) } : {}), 'dispo-' + rq.id);
      if (envio.ok) {
        // Si esto no se anota (la base no contesta), la fila queda «enviando» y no se repite.
        await sbAnotar(servicio, rq.id, { estado: 'sent', resend_id: envio.id });
        fila.enviados++; total.enviados++; quedan--;
      } else if (envio.incierto) {
        await sbAnotar(servicio, rq.id, { detalle: envio.error });   // sigue «enviando»: no se repite sola
        total.problemas++; fallos++;
      } else {
        await sbAnotar(servicio, rq.id, { estado: 'fallo', detalle: String((envio.tope ? 'tope: ' : '') + (envio.error || '')).slice(0, 200) });
        if (envio.tope) cortar = true; else { total.problemas++; fallos++; }
      }
      await espera(520);
    }
  }
  return total;
}

// ── La consulta de Operaciones ──
const firmaConsulta = (secreto, convId, v) => crypto.createHmac('sha256', secreto).update('dispo-consulta|' + convId + '|' + v).digest('base64url').slice(0, 32);
export function linkConsulta(secreto, convId, v) { return SITIO + '/consulta?t=' + Buffer.from(convId + '|' + v).toString('base64url') + '.' + firmaConsulta(secreto, convId, v); }
export function leerConsulta(secreto, t) {
  const [a, b] = String(t || '').split('.');
  if (!a || !b || !secreto) return null;
  let txt = '';
  try { txt = Buffer.from(a, 'base64url').toString('utf8'); } catch (_) { return null; }
  const [convId, v] = txt.split('|');
  if (!/^[0-9a-f-]{36}$/i.test(convId || '') || !/^[A-Za-z0-9_-]{6,40}$/.test(v || '')) return null;
  const e = Buffer.from(firmaConsulta(secreto, convId, v)), d = Buffer.from(b);
  return e.length === d.length && crypto.timingSafeEqual(e, d) ? { convId, v } : null;
}
// Quién pide el link: una cuenta del panel (admin de las dos áreas o de una).
async function usuarioPanel(servicio, auth) {
  const token = String(auth || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const ru = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: servicio, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(SB_MS) }).catch(() => null);
  const u = ru && ru.ok ? await ru.json().catch(() => null) : null;
  if (!u || !/^[0-9a-f-]{36}$/i.test(String(u.id || ''))) return null;
  const rp = await sbJson(servicio, `user_profiles?id=eq.${u.id}&select=rol,nombre`);
  const p = rp.ok && Array.isArray(rp.data) ? rp.data[0] : null;
  return p && ['admin', 'admin_movistar', 'admin_externos'].includes(p.rol) ? { id: u.id, nombre: p.nombre || '', rol: p.rol } : false;
}
// Cada cuenta de un área, las mismas disponibilidades que ve en el panel (loadAll): admin_movistar, sin Externos, los
// servicios fijos ni España; admin_externos, sin el Arena ni España; admin, todas.
export function puedeArea(rol, area) {
  const a = String(area || '').trim();
  if (rol === 'admin') return true;
  if (rol === 'admin_movistar') return a !== 'externos' && a !== 'espana' && !esFijo(a);
  if (rol === 'admin_externos') return a !== 'movistar_arena' && a !== 'espana';
  return false;
}
// /api/informe?vista=dispo-link&c=<id>: GET da el link (o null); POST {accion: 'nuevo'|'quitar'} lo crea, lo cambia o lo quita.
export async function linkConsultaHandler(req, res) {
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '', secreto = process.env.PRESENTES_CLAVE || '';
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'Método no permitido' }); }
  if (!servicio || !secreto) return res.status(500).json({ error: 'Falta configurar el servidor' });
  const u = await usuarioPanel(servicio, req.headers['authorization']);
  if (u === null) return res.status(401).json({ error: 'Falta la sesión del panel' });
  if (!u) return res.status(403).json({ error: 'Sin permiso' });
  const convId = String((req.query && req.query.c) || '');
  if (!/^[0-9a-f-]{36}$/i.test(convId)) return res.status(400).json({ error: 'Falta la disponibilidad' });
  // Cada cuenta de un área, sólo las disponibilidades de su área (la de las dos, todas).
  const rc = await sbJson(servicio, `convocatorias?select=id,area&id=eq.${convId}`), conv = rc.ok && (rc.data || [])[0];
  if (!rc.ok) return res.status(500).json({ error: 'No se pudo leer la disponibilidad' });
  if (!conv) return res.status(404).json({ error: 'No se encontró la disponibilidad' });
  if (!puedeArea(u.rol, conv.area)) return res.status(403).json({ error: 'Esta disponibilidad es de la otra área' });
  const cfg = await leerConfig(servicio, ['dispo_consulta']);
  if (!cfg) return res.status(500).json({ error: 'No se pudo leer la configuración' });
  const actual = objeto(cfg.dispo_consulta)[convId];
  if (req.method === 'GET') return res.status(200).json(actual && actual.v ? { link: linkConsulta(secreto, convId, actual.v), creado: actual.creado || null, por: actual.por || '' } : { link: null });
  let cuerpo = req.body;
  try { if (typeof cuerpo === 'string') cuerpo = JSON.parse(cuerpo || '{}'); } catch (_) { cuerpo = {}; }
  const accion = String((cuerpo && cuerpo.accion) || '');
  if (accion !== 'nuevo' && accion !== 'quitar') return res.status(400).json({ error: 'Acción desconocida' });
  // Se relee justo antes de guardar, para no pisar lo que otro cambió en otra disponibilidad.
  const cfg2 = await leerConfig(servicio, ['dispo_consulta']); if (!cfg2) return res.status(500).json({ error: 'No se pudo leer la configuración' });
  const val = objeto(cfg2.dispo_consulta);
  if (accion === 'quitar') delete val[convId];
  else val[convId] = { v: crypto.randomBytes(9).toString('base64url'), creado: new Date().toISOString(), por: u.nombre || '' };
  const rg = await sbJson(servicio, 'config?on_conflict=key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: [{ key: 'dispo_consulta', value: val, updated_at: new Date().toISOString() }] });
  if (!rg.ok) return res.status(500).json({ error: 'No se pudo guardar' });
  return res.status(200).json(accion === 'quitar' ? { link: null } : { link: linkConsulta(secreto, convId, val[convId].v), creado: val[convId].creado, por: val[convId].por });
}

// Los días y turnos de una disponibilidad, como columnas.
export function slotsConv(conv) {
  const ts = (Array.isArray(conv && conv.turnos) ? conv.turnos : []).filter(x => x && x.id && esDia(String(x.fecha || '').slice(0, 10)));
  if (ts.length) return ts.map((x, i) => ({ id: String(x.id), fecha: String(x.fecha).slice(0, 10), rot: String(x.franja || x.nombre || x.horario || '').trim(), i })).sort((a, b) => a.fecha.localeCompare(b.fecha) || a.i - b.i);
  return fechasDe(conv).map(f => ({ id: f, fecha: f, rot: '' }));
}
// Quiénes respondieron, quiénes faltan y las respuestas históricas (respondieron y hoy no están habilitadas).
export function armarConsulta({ conv, ids, personas, respuestas }) {
  const slots = slotsConv(conv), porId = new Map((personas || []).map(p => [p.id, p]));
  const hab = (ids || []).map(id => porId.get(id)).filter(p => p && !p.out_flag);
  const porDoc = new Map(), porNom = new Map();
  (respuestas || []).forEach(r => { const d = docNucleo(r.cuit); if (d) porDoc.set(d, r); const n = pelar(r.nombre); if (n && !porNom.has(n)) porNom.set(n, r); });
  const usadas = new Set(), respondieron = [], faltan = [];
  hab.forEach(p => {
    const d = docNucleo(p.cuit), r = d ? porDoc.get(d) : porNom.get(pelar(p.nombre));
    const pos = (Array.isArray(p.posiciones) ? p.posiciones : []).filter(Boolean).join(', ');
    if (r) { usadas.add(r); respondieron.push({ nombre: nombreLindo(p.nombre || r.nombre), pos, fechas: Array.isArray(r.fechas) ? r.fechas.map(String) : [] }); }
    else faltan.push({ nombre: nombreLindo(p.nombre), pos });
  });
  const sinLista = !(ids || []).length;
  const historicas = (respuestas || []).filter(r => !usadas.has(r)).map(r => ({ nombre: nombreLindo(r.nombre), pos: '', fechas: Array.isArray(r.fechas) ? r.fechas.map(String) : [] }));
  const orden = (a, b) => a.nombre.localeCompare(b.nombre, 'es');
  return { slots, sinLista, respondieron: (sinLista ? historicas : respondieron).sort(orden), faltan: faltan.sort(orden), historicas: sinLista ? [] : historicas.sort(orden), habilitadas: hab.length };
}
const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const diaCorto = f => { const d = new Date(f + 'T12:00:00Z'); return DIAS[d.getUTCDay()] + ' ' + d.getUTCDate() + '/' + (d.getUTCMonth() + 1); };
function tabla(slots, filas, conTotales) {
  if (!filas.length) return '';
  const porDia = []; slots.forEach(s => { const g = porDia[porDia.length - 1]; if (g && g.f === s.fecha) g.n++; else porDia.push({ f: s.fecha, n: 1 }); });
  const conRot = slots.some(s => s.rot);
  const cab1 = '<tr><th class="per" rowspan="' + (conRot ? 2 : 1) + '">Persona</th>' + porDia.map(g => '<th class="dia" colspan="' + g.n + '">' + esc(diaCorto(g.f)) + '</th>').join('') + '<th class="tot" rowspan="' + (conRot ? 2 : 1) + '">Marcó</th></tr>';
  const cab2 = conRot ? '<tr>' + slots.map(s => '<th class="rot">' + esc(s.rot || '—') + '</th>').join('') + '</tr>' : '';
  const cuerpo = filas.map(x => { const set = new Set(x.fechas); const n = slots.filter(s => set.has(s.id)).length;
    return '<tr><td class="per"><b>' + esc(x.nombre || 'Sin nombre') + '</b>' + (x.pos ? '<span>' + esc(x.pos) + '</span>' : '') + '</td>' + slots.map(s => '<td class="c">' + (set.has(s.id) ? '✓' : '') + '</td>').join('') + '<td class="tot">' + n + '</td></tr>'; }).join('');
  const pie = conTotales ? '<tr class="pie-t"><td class="per">Pueden</td>' + slots.map(s => '<td class="c">' + filas.filter(x => x.fechas.includes(s.id)).length + '</td>').join('') + '<td class="tot"></td></tr>' : '';
  return '<div class="scroll"><table><thead>' + cab1 + cab2 + '</thead><tbody>' + cuerpo + pie + '</tbody></table></div>';
}
export function paginaConsulta(c, conv, ahora) {
  const hora = new Intl.DateTimeFormat('es-AR', { timeZone: TZ, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(ahora || new Date());
  const nums = c.sinLista ? c.respondieron.length + (c.respondieron.length === 1 ? ' respuesta' : ' respuestas')
    : [c.habilitadas + (c.habilitadas === 1 ? ' habilitada' : ' habilitadas'), c.respondieron.length + ' respondieron', c.faltan.length + ' sin responder'].concat(c.historicas.length ? [c.historicas.length + (c.historicas.length === 1 ? ' respuesta histórica' : ' respuestas históricas')] : []).join(' · ');
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">'
    + '<title>' + esc(conv.nombre || 'Disponibilidad') + ' · Consulta</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap"><style>'
    + '*{box-sizing:border-box}html{background:#E8E7E3}body{margin:0;font-family:Poppins,sans-serif;color:#1a1a1a}.hoja{max-width:1200px;margin:0 auto;padding:32px 16px 48px}'
    + '.cab{display:flex;align-items:center;gap:14px;padding-bottom:18px;border-bottom:2px solid #1a1a1a;margin-bottom:18px}.cab img{width:48px;height:48px}.k{font-size:12px;font-weight:600;color:#5c5c5c}h1{font-size:22px;line-height:1.2;margin:2px 0 0;font-weight:700}'
    + '.nums{font-size:14px;margin:0 0 4px}.nota{font-size:12.5px;color:#5c5c5c;margin:0 0 18px}h2{font-size:15px;font-weight:600;margin:26px 0 10px}h2 span{font-weight:400;color:#5c5c5c;font-size:13px}'
    + '.scroll{display:inline-block;max-width:100%;vertical-align:top;overflow:auto;max-height:75vh;background:#fff;border:1px solid #D6D5D1;border-radius:12px}table{border-collapse:separate;border-spacing:0;font-size:12.5px}'
    + 'th,td{border-bottom:1px solid #eee;padding:6px 8px;white-space:nowrap;text-align:center}thead th{position:sticky;top:0;background:#f4f4f2;font-weight:600;z-index:2}thead tr:nth-child(2) th{top:31px;font-weight:500;color:#5c5c5c}'
    + 'th.dia{border-left:1px solid #e2e2e2}td.c{min-width:34px}.per{position:sticky;left:0;background:#fff;text-align:left;z-index:1;min-width:190px;max-width:260px;white-space:normal}thead .per{z-index:3;background:#f4f4f2}'
    + 'td.per b{font-weight:500;display:block}td.per span{display:block;font-size:11px;color:#6b6b6b}.tot{font-weight:600}.pie-t td{background:#fafaf8;font-weight:600}'
    + '.lista{background:#fff;border:1px solid #D6D5D1;border-radius:12px;padding:6px 14px}.lista div{padding:7px 0;border-bottom:1px solid #eee;font-size:13px}.lista div:last-child{border-bottom:0}.lista span{color:#6b6b6b;font-size:12px}'
    + '.vacio{padding:18px;background:#fff;border:1px dashed #C9C8C4;border-radius:12px;color:#5c5c5c;font-size:13px}.pie{margin-top:28px;text-align:center;font-size:11px;color:#8a8a8a}'
    + '</style></head><body><div class="hoja"><div class="cab"><img src="' + SITIO + '/logo-sbs.png" alt="Show Business Solutions"><div><div class="k">Disponibilidad · consulta</div><h1>' + esc(conv.nombre || 'Disponibilidad') + '</h1></div></div>'
    + '<p class="nums">' + esc(nums) + '</p><p class="nota">Actualizado el ' + esc(hora) + '. Se actualiza al recargar la página. Es sólo para consultar: los cambios se hacen desde RR. HH.' + (conv.disp_abierta ? '' : ' El link ya no acepta respuestas.') + '</p>'
    + '<h2>Respondieron <span>(' + c.respondieron.length + ')</span></h2>' + (c.respondieron.length ? tabla(c.slots, c.respondieron, true) : '<div class="vacio">Todavía no respondió nadie.</div>')
    + (c.sinLista ? '' : '<h2>Sin responder <span>(' + c.faltan.length + ')</span></h2>' + (c.faltan.length ? '<div class="lista">' + c.faltan.map(x => '<div>' + esc(x.nombre || 'Sin nombre') + (x.pos ? ' <span>· ' + esc(x.pos) + '</span>' : '') + '</div>').join('') + '</div>' : '<div class="vacio">Respondieron todas las personas habilitadas.</div>'))
    + (c.historicas.length ? '<h2>Respuestas históricas <span>(' + c.historicas.length + ' · respondieron, pero hoy no están habilitadas)</span></h2>' + tabla(c.slots, c.historicas, false) : '')
    + '<p class="pie">Proyecto llevado a cabo por la <b>Gerencia de RR. HH.</b></p></div></body></html>';
}
const paginaAviso = (titulo, texto) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${titulo}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600&display=swap"></head>
<body style="margin:0;font-family:Poppins,sans-serif;background:#E8E7E3;color:#1a1a1a;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box">
<div style="max-width:420px;text-align:center"><img src="${SITIO}/logo-sbs.png" alt="SBS" width="56" height="56"><h1 style="font-size:20px;margin:16px 0 8px">${titulo}</h1><p style="color:#5c5c5c;line-height:1.6;margin:0">${texto}</p><p style="margin:28px 0 0;font-size:11px;color:#8a8a8a">Proyecto llevado a cabo por la <b>Gerencia de RR. HH.</b></p></div></body></html>`;
// /consulta?t=…: la página de Operaciones (sólo GET, sin nada que escriba).
export async function paginaConsultaHandler(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).send(paginaAviso('Método no permitido', 'Esta página es sólo para consultar.')); }
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '', secreto = process.env.PRESENTES_CLAVE || '';
  const tok = leerConsulta(secreto, String((req.query && req.query.t) || ''));
  if (!tok) return res.status(404).send(paginaAviso('Link inválido', 'Este link no es válido. Pedile el link de la disponibilidad a RR. HH.'));
  if (!servicio) return res.status(500).send(paginaAviso('No disponible', 'La consulta no está disponible en este momento. Probá de nuevo en un rato.'));
  const cfg = await leerConfig(servicio, ['dispo_consulta', 'dispo_seguimiento']);
  if (!cfg) return res.status(500).send(paginaAviso('No disponible', 'No se pudo leer la disponibilidad. Probá de nuevo en un rato.'));
  const acceso = objeto(cfg.dispo_consulta)[tok.convId];
  if (!acceso || acceso.v !== tok.v) return res.status(404).send(paginaAviso('Este link ya no anda', 'RR. HH. lo cambió o lo quitó. Pediles el link nuevo.'));
  const rc = await sbJson(servicio, `convocatorias?select=id,nombre,fecha,turnos,disp_abierta&id=eq.${tok.convId}`), conv = rc.ok && (rc.data || [])[0];
  if (!conv) return res.status(404).send(paginaAviso('No encontramos la disponibilidad', 'Puede que ya no esté en el sistema. Consultalo con RR. HH.'));
  const ids = ((objeto(cfg.dispo_seguimiento)[tok.convId] || {}).ids || []).map(String);
  const [rr, per] = await Promise.all([respuestasDe(servicio, conv.id, 'cuit,nombre,fechas'), ids.length ? personasDe(servicio, ids, 'id,nombre,cuit,posiciones,out_flag') : Promise.resolve([])]);
  if (!rr || !per) return res.status(500).send(paginaAviso('No disponible', 'No se pudieron leer las respuestas. Probá de nuevo en un rato.'));
  return res.status(200).send(paginaConsulta(armarConsulta({ conv, ids, personas: per, respuestas: rr }), conv, new Date()));
}
