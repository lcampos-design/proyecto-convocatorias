// Los datos que llegan recién al confirmar (11-dic-2026, Externos).
//
// Mercedes: «gente que no nos confirmó, como tenía los datos de la convocatoria, fue igual». Thomas: «que el mail tenga
// lo básico y, cuando confirme, le llegue un segundo mail con la info más sensible; pero que no sea una doble
// confirmación, sino como un desbloqueo de info». Mercedes: «en el primero que esté sólo el venue, pero no el punto de
// encuentro; en la confirmación, el punto de encuentro, el grupo de WhatsApp y que repita el dress code».
//
// El panel manda el primer mail sin el punto de encuentro ni el link del grupo y lo anota en turnos_mails con
// turnos = ["preaviso"]. Esta pasada busca a quienes tienen ese mail, ya confirmaron (por el botón, o porque RR. HH. las
// pasó a Confirmado), están en el cupo (no back-up) y todavía no recibieron el segundo: se lo manda y lo anota con
// tipo «datos». Si el puesto todavía no tiene cargado ni el punto de encuentro ni el grupo, espera a que lo carguen.
// La llaman: la página de confirmación, apenas la persona toca Confirmo (api/contrato-al-confirmar.js, accion «datos»,
// sólo para ese evento), y el script de Google cada 5 minutos, junto con los back-ups (api/recordatorios.js).
import { armarMail as armarMailSBS } from './mail-sbs.js';
import { esExterno, esFijo } from './areas.js';

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SITIO = 'https://convocatorias.show-bs.com';
const TZ = 'America/Argentina/Buenos_Aires';
export const MARCA = 'preaviso';
const TOPE = 25, DIAS_ATRAS = 45;
const VESTIMENTA_DEF = 'Total black (todo negro) · Sin logos de fútbol ni escudos';   // la misma del panel (MAIL_DEF)
const FALLO = ['fallo', 'failed', 'canceled', 'suppressed', 'bounced', 'complained'];

function sbFetch(servicio, ruta, op = {}) {
  return fetch(`${SB_URL}/rest/v1/${ruta}`, {
    method: op.method || 'GET',
    headers: Object.assign({ 'apikey': servicio, 'Authorization': `Bearer ${servicio}`, 'Content-Type': 'application/json' }, op.headers || {}),
    body: op.body === undefined ? undefined : JSON.stringify(op.body)
  });
}
async function sbJson(servicio, ruta, op) { const r = await sbFetch(servicio, ruta, op); const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (_) {} return { ok: r.ok, status: r.status, data: j }; }
const espera = ms => new Promise(r => setTimeout(r, ms));
const ids = l => l.map(x => encodeURIComponent(x)).join(',');
const diaAR = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const linkValido = l => /^https?:\/\/\S+$/i.test(String(l || '').trim());
const dijoQueSi = p => p.estado === 'confirmado' || p.confirmacion === 'si' || Object.values((p.asignaciones && typeof p.asignaciones === 'object') ? p.asignaciones : {}).includes('confirmado');

// Quiénes ya pueden recibirlo. Pura: no toca nada.
// posts: postulaciones con el primer mail «preaviso» · yaTienen: ids con el segundo mail ya enviado.
export function aQuienes(posts, yaTienen) {
  const ya = new Set(yaTienen || []);
  return (posts || []).filter(p => !ya.has(p.id) && p.estado !== 'rechazado' && p.confirmacion !== 'no' && !p.backup && dijoQueSi(p));
}
// Lo que lleva el segundo mail de un puesto: lo del puesto y, si no, lo de la plantilla del evento o el evento.
export function datosDe(conv, puesto, plantilla) {
  const dm = (puesto && puesto.datos_mail && typeof puesto.datos_mail === 'object') ? puesto.datos_mail : {}, pl = (plantilla && typeof plantilla === 'object') ? plantilla : {};
  const t = v => String(v || '').trim();
  const wa = [dm.whatsapp, conv && conv.link_whatsapp].map(t).find(linkValido) || '';
  // 27-dic (Mercedes): en un servicio fijo la vestimenta puede no ir (la plantilla del servicio la guarda vacía: sin_vestimenta).
  const vest = t(dm.vestimenta) || t(pl.vestimenta) || (pl.sin_vestimenta === true ? '' : VESTIMENTA_DEF);
  return { encuentro: t(dm.encuentro) || t(pl.encuentro), whatsapp: wa, vestimenta: vest, venue: t(dm.venue) || t(conv && conv.venue) };
}
// La plantilla del mail de un evento (27-dic): en un servicio fijo, la del servicio (mail_plantillas['fijo:' + área], la
// misma para todos sus meses) con lo que el mes tenga guardado aparte encima; en los demás, la del evento. Como el panel (plantillaDe).
export function plantillaDe(plantillas, conv) {
  const ob = v => (v && typeof v === 'object') ? v : null, todas = ob(plantillas) || {}, ev = conv ? ob(todas[conv.id]) : null;
  if (!conv || !esFijo(conv.area)) return ev || {};
  return Object.assign({}, ob(todas['fijo:' + String(conv.area || '').trim().toLowerCase()]) || {}, ev || {});
}
export function mailDeDatos(nombre, conv, puesto, d) {
  const pila = String(nombre || '').trim().split(/\s+/)[0] || '';
  const hola = pila ? 'Hola, ' + pila.charAt(0).toUpperCase() + pila.slice(1).toLowerCase() : 'Hola';
  const evento = String(conv.nombre || '').split(' — ')[0].trim(), donde = evento + (puesto && puesto.nombre ? ' · ' + puesto.nombre : '');
  const parrafos = ['Gracias por confirmar tu asistencia a ' + donde + '. Estos son los datos que faltaban para tu jornada.'];
  if (d.whatsapp) parrafos.push('Sumate al grupo de WhatsApp con el botón de abajo: ahí van los avisos de la coordinación.');
  parrafos.push('Si al final no podés asistir, avisanos cuanto antes respondiendo este mail.');
  const datos = [d.venue && ['Lugar', d.venue], d.encuentro && ['Punto de encuentro', d.encuentro], d.vestimenta && ['Vestimenta obligatoria', d.vestimenta.split('·').map(x => x.trim()).filter(Boolean).join(' · ')]].filter(Boolean);
  const m = armarMailSBS(Object.assign({ kicker: 'Externos', titulo: 'Los datos para tu jornada', hola, parrafos, datos, firma: `${SITIO}/firmas/firma-rrhh.jpg`, instagram: true },
    d.whatsapp ? { boton: 'Sumarme al grupo de WhatsApp', link: d.whatsapp, copiar: true } : {}));
  return { from: 'convocatorias.externos@show-bs.com', subject: 'Punto de encuentro y grupo · ' + evento, text: m.text, html: m.html };
}
async function mandar(resend, mail) {
  for (let intento = 0; ; intento++) {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Authorization': `Bearer ${resend}`, 'Content-Type': 'application/json' }, body: JSON.stringify(mail) });
    const cuerpo = await r.json().catch(() => null);
    if (r.ok) return { ok: true, id: (cuerpo && cuerpo.id) || null };
    if (intento === 0 && r.status === 429) { await espera(1500); continue; }
    return { ok: false, tope: r.status === 429, error: (cuerpo && (cuerpo.message || cuerpo.error)) || ('Resend contestó ' + r.status) };
  }
}

// convId: sólo ese evento (la página de confirmación). simular: dice qué haría, sin mandar nada.
// postIds (19-dic, Mercedes: «¿hay alguna manera de reenviar únicamente ese segundo mail en caso de que alguien no lo
// reciba, sin volver a mandarle la convocatoria?»): sólo a esas postulaciones, aunque ya lo hayan recibido (lo pide el
// panel). Igual tienen que haber confirmado y estar en el cupo. por: quién lo mandó, para el registro de mails.
export async function pasadaDatos({ servicio, resend, convId, simular, postIds, por }) {
  const total = { ok: true, enviados: 0, esperan_datos: 0, sin_mail: 0, problemas: 0 };
  const elegidas = Array.isArray(postIds) && postIds.length ? postIds.slice(0, 100) : null;
  let posts = [], yaTienen = new Set();
  if (elegidas) {
    const r = await sbJson(servicio, `postulaciones?select=id,conv_id,puesto_id,persona_id,nombre,estado,confirmacion,backup,asignaciones&id=in.(${ids(elegidas)})`);
    if (!r.ok) return { ok: false, error: 'No se pudieron leer las postulaciones' };
    posts = r.data || [];
  } else {
    const desde = new Date(Date.now() - DIAS_ATRAS * 864e5).toISOString();
    const deConv = convId ? `&conv_id=eq.${encodeURIComponent(convId)}` : '';
    // De a mil (el tope de la base por pedido).
    let todas = [];
    for (let desdeFila = 0; desdeFila < 30000; desdeFila += 1000) {
      const rm = await sbJson(servicio, `turnos_mails?select=postulacion_id,conv_id,tipo,estado&tipo=in.(confirmacion,recordatorio,datos)&fecha=gte.${encodeURIComponent(desde)}${deConv}&or=(tipo.eq.datos,turnos.cs.${encodeURIComponent('["' + MARCA + '"]')})&order=fecha.asc&limit=1000&offset=${desdeFila}`);
      if (!rm.ok) return { ok: false, error: 'No se pudo leer el registro de mails', detalle: (rm.data && rm.data.message) || '' };
      todas = todas.concat(rm.data || []);
      if ((rm.data || []).length < 1000) break;
    }
    const filas = todas.filter(f => !FALLO.includes(String(f.estado || '').toLowerCase()));
    yaTienen = new Set(filas.filter(f => f.tipo === 'datos').map(f => f.postulacion_id));
    const conPreaviso = [...new Set(filas.filter(f => f.tipo !== 'datos' && !yaTienen.has(f.postulacion_id)).map(f => f.postulacion_id))];
    if (!conPreaviso.length) return total;

    for (let i = 0; i < conPreaviso.length; i += 100) {
      const r = await sbJson(servicio, `postulaciones?select=id,conv_id,puesto_id,persona_id,nombre,estado,confirmacion,backup,asignaciones&id=in.(${ids(conPreaviso.slice(i, i + 100))})`);
      if (!r.ok) return { ok: false, error: 'No se pudieron leer las postulaciones' };
      posts = posts.concat(r.data || []);
    }
  }
  const listos = aQuienes(posts, [...yaTienen]);
  if (elegidas) total.no_confirmaron = posts.length - listos.length;
  if (!listos.length) return total;

  const convIds = [...new Set(listos.map(p => p.conv_id))], puestoIds = [...new Set(listos.map(p => p.puesto_id).filter(Boolean))];
  const [rv, rp, rc] = await Promise.all([
    sbJson(servicio, `convocatorias?select=id,nombre,area,fecha,venue,link_whatsapp&id=in.(${ids(convIds)})`),
    puestoIds.length ? sbJson(servicio, `puestos?select=id,nombre,datos_mail&id=in.(${ids(puestoIds)})`) : { ok: true, data: [] },
    sbJson(servicio, 'config?select=key,value&key=in.(mail_plantillas,archivadas)')
  ]);
  if (!rv.ok || !rp.ok) return { ok: false, error: 'No se pudieron leer los eventos o los puestos' };
  const cfg = Object.fromEntries(((rc.ok && rc.data) || []).map(x => [x.key, x.value]));
  const plantillas = (cfg.mail_plantillas && typeof cfg.mail_plantillas === 'object') ? cfg.mail_plantillas : {};
  const archivadas = new Set(Array.isArray(cfg.archivadas) ? cfg.archivadas.map(String) : []);
  const convDe = new Map((rv.data || []).map(c => [c.id, c])), puestoDe = new Map((rp.data || []).map(p => [p.id, p])), hoy = diaAR(new Date());

  const personaIds = [...new Set(listos.map(p => p.persona_id).filter(Boolean))], personaDe = new Map();
  for (let i = 0; i < personaIds.length; i += 100) {
    const r = await sbJson(servicio, `personas?select=id,nombre,email&id=in.(${ids(personaIds.slice(i, i + 100))})`);
    ((r.ok && r.data) || []).forEach(x => personaDe.set(x.id, x));
  }

  let quedan = TOPE;
  for (const p of listos) {
    const conv = convDe.get(p.conv_id), puesto = puestoDe.get(p.puesto_id) || null;
    if (!conv || !esExterno(conv.area) || archivadas.has(String(conv.id))) continue;
    const pl = plantillaDe(plantillas, conv);
    if (pl.preaviso === false && !elegidas) continue;   // el evento lo tiene apagado (pedido a mano, sale igual)
    const fechas = String(conv.fecha || '').split(',').map(x => x.trim()).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort();
    if (fechas.length && fechas[fechas.length - 1] < hoy) continue;   // ya pasó
    const d = datosDe(conv, puesto, pl);
    if (!d.encuentro && !d.whatsapp) { total.esperan_datos++; continue; }   // todavía no hay qué mandarle
    const per = personaDe.get(p.persona_id), email = String((per && per.email) || '').trim();
    if (!email.includes('@')) { total.sin_mail++; continue; }
    if (simular) { total.enviados++; continue; }
    if (quedan <= 0) { total.pendientes = (total.pendientes || 0) + 1; continue; }
    const m = mailDeDatos((per && per.nombre) || p.nombre, conv, puesto, d);
    const envio = await mandar(resend, { from: m.from, to: [email], subject: m.subject, text: m.text, html: m.html });
    if (!envio.ok) { total.problemas++; if (envio.tope) break; continue; }
    total.enviados++; quedan--;
    await sbFetch(servicio, 'turnos_mails', { method: 'POST', body: { conv_id: conv.id, postulacion_id: p.id, persona_id: p.persona_id || null, email, turnos: [], tipo: 'datos', enviado_por: por || 'Automático (al confirmar)', resend_id: envio.id, estado: 'sent' } });
    await espera(550);
  }
  return total;
}
