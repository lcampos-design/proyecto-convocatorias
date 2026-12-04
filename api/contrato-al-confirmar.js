// Contratos de los turnos de acreditaciones (24-nov-2026).
//
// 2-dic: en Externos, la P de CUALQUIER jornada manda el contrato de ese día, también en los eventos sin grilla de
// turnos (Pasar lista de la app o del panel): el slot es la fecha (o un turno sin nombre) y el monto, la "Remuneración
// por jornada" del puesto o, si no tiene, la de la convocatoria. Si ya tiene el de la planilla PRESENTISMO de ese día,
// no sale otro. Cada paso queda en contrato_eventos con quién marcó el presente (meta.por y meta.desde: app o panel).
//
// La grilla de turnos del panel llama acá con { accion: 'turno', post, turno } y la sesión de admin. Si la persona
// tiene la P en ese turno, sale el contrato de esa jornada (origen 'turno', uno por persona y turno, con el monto
// del turno y el puesto de la fila); si no la tiene (A, o le sacaron la P, o la sacaron del turno), el que no firmó
// se anula. Ver turnos-acreditaciones.sql.
//
// Hasta el 1-dic este endpoint también mandaba el "contrato al confirmar" de Externos (22-nov: un contrato por todo
// el período, origen 'al_confirmar', que salía con el ✓ CONFIRMO del mail). Eso se sacó: TODOS los contratos salen
// por presente. Los que ya habían salido así siguen valiendo (se reenvían y recuerdan como los demás).
//
// Variables de entorno en Vercel: SUPABASE_SERVICE_ROLE_KEY y RESEND_API_KEY (las de siempre).

import { TIPO_GOOGLE, esMicrosoft } from './_lib/correo-google.js';
import { armarMail, armarTexto, numeroALetras, montoFormateado, montoANumero, fechaLarga } from './presentes-planilla.js';

export const config = { maxDuration: 30 };

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SITIO = 'https://convocatorias.show-bs.com';
const CASILLA = { arena: 'convocatorias.arena@show-bs.com', externos: 'convocatorias.externos@show-bs.com' };
export const ORIGEN = 'al_confirmar';   // los contratos viejos por todo el período (hasta el 1-dic)

function sbFetch(servicio, ruta, op = {}) {
  return fetch(`${SB_URL}/rest/v1/${ruta}`, {
    method: op.method || 'GET',
    headers: Object.assign({ 'apikey': servicio, 'Authorization': `Bearer ${servicio}`, 'Content-Type': 'application/json' }, op.headers || {}),
    body: op.body === undefined ? undefined : JSON.stringify(op.body)
  });
}
async function sbJson(servicio, ruta, op) { const r = await sbFetch(servicio, ruta, op); const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (_) {} return { ok: r.ok, status: r.status, data: j }; }
async function mandarMail(resend, para, mail, de) {
  for (let intento = 0; ; intento++) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { 'Authorization': `Bearer ${resend}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: de, to: [para], subject: mail.subject, text: mail.text, html: mail.html })
    });
    if (r.ok) return { ok: true };
    const cuerpo = await r.json().catch(() => null), txt = JSON.stringify(cuerpo || {});
    if (intento === 0 && r.status === 429 && /rate_limit|too many/i.test(txt)) { await new Promise(x => setTimeout(x, 1500)); continue; }
    return { ok: false, error: (cuerpo && (cuerpo.message || cuerpo.error)) || ('Resend contestó ' + r.status) };
  }
}

// El DNI de adentro del CUIL, sin ceros adelante (como doc_nucleo en la base).
export function nucleo(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 11) return d.slice(2, 10).replace(/^0+/, '');
  if (d.length === 7 || d.length === 8) return d.replace(/^0+/, '');
  return d;
}
// Los servicios fijos (2-dic: Campo de Polo, Colón Fábrica, Mafalda Inmersivo) van como Externos: casilla, lugar y la P.
const FIJOS = ['campo_polo', 'colon_fabrica', 'mafalda_inmersivo'];
const areaDe = conv => { const a = String((conv && conv.area) || '').toLowerCase(); return a.startsWith('ext') || FIJOS.includes(a) ? 'externos' : 'arena'; };

// ── Turnos de acreditaciones ──
export const ORIGEN_TURNO = 'turno';
const SB_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rbW1pZnl6bGlpaW1tdGx6ZXFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExMjM0MTAsImV4cCI6MjA5NjY5OTQxMH0.QU5JBRH_rbTzUu12oeWmCDmJv6B3UUVKPA5HyeuuzSg';
const ROLES_PANEL = ['admin', 'admin_movistar', 'admin_externos'];
// Quien llama: logueado, con su ficha (rol y zona). El panel (admin) siempre; desde el 2-dic también las cuentas de
// Eventos externos (cuentas-externos.sql), que pasan lista desde la app, pero sólo en un evento que tengan asignado.
const ZONAS_EXTERNOS = ['servicios', 'acreditaciones', 'asistente_acreditaciones', 'corporativo_externos'];
async function quienLlama(req) {
  const token = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  try {
    const ru = await fetch(`${SB_URL}/auth/v1/user`, { headers: { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY } });
    if (!ru.ok) return null;
    const user = await ru.json();
    // La ficha se lee con la clave de servidor (3-dic): con el token del usuario, la base no le deja leer la suya a las
    // cuentas de la app (supervisores, gerencia) y quedaban sin rol: el presente de la app nunca mandaba el contrato (403).
    // Quién es lo dice el token (verificado arriba con /auth/v1/user); acá sólo se busca su rol y su zona.
    const srv = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const hdr = srv ? { 'Authorization': `Bearer ${srv}`, 'apikey': srv } : { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY };
    let rp = await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(user.id)}&select=rol,zona`, { headers: hdr });
    if (!rp.ok) rp = await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(user.id)}&select=rol`, { headers: hdr });
    const perfil = rp.ok ? await rp.json() : [];
    const f = Array.isArray(perfil) && perfil[0] ? perfil[0] : {};
    return { id: user.id, rol: f.rol || null, zona: f.zona || null };
  } catch (_) { return null; }
}
async function verificarAdmin(req) { const q = await quienLlama(req); return !!q && ROLES_PANEL.includes(q.rol); }
// ¿Puede mandar el contrato de un turno de esta convocatoria? El panel, o una cuenta de Externos con el evento asignado;
// desde el 3-dic, también la gerencia que tiene el permiso de usar la app de Externos (config.gerencia_externos: Gonza y
// Ana, del corporativo), con el evento asignado.
async function puedeTurno(servicio, quien, convId) {
  if (!quien) return false;
  if (ROLES_PANEL.includes(quien.rol)) return true;
  if (quien.rol === 'gerencia' || (quien.rol === 'supervisor' && !quien.zona)) {   // usuarios propios de Externos (3-dic)
    const rc = await sbJson(servicio, 'config?select=value&key=eq.gerencia_externos');
    const lista = rc.ok && Array.isArray(rc.data) && rc.data[0] && Array.isArray(rc.data[0].value) ? rc.data[0].value : [];
    if (!lista.includes(quien.id)) return false;
  } else if (quien.rol !== 'supervisor' || !ZONAS_EXTERNOS.includes(quien.zona)) return false;
  const r = await sbJson(servicio, `supervisor_convocatorias?select=conv_id&supervisor_id=eq.${quien.id}&conv_id=eq.${convId}&limit=1`);
  return r.ok && Array.isArray(r.data) && r.data.length > 0;
}
// Qué hacer con el contrato de un turno. Sin efectos: devuelve el plan.
//  con la P: si ya salió (o lo firmó), nada; si está armado sin salir, se manda; si no hay, se arma y se manda.
//  sin la P: se anulan los que no firmó (el firmado queda, y se avisa).
export function planTurno(presente, contratos) {
  const activos = (contratos || []).filter(c => c.estado !== 'anulado');
  if (!presente) return { anular: activos.filter(c => c.estado !== 'firmado'), firmado: activos.some(c => c.estado === 'firmado') };
  if (activos.some(c => ['enviado', 'visto', 'firmado'].includes(c.estado))) return { ya: true };
  const pendiente = activos.find(c => c.estado === 'pendiente');
  return pendiente ? { mandar: pendiente } : { crear: true };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const ZONA_NOMBRE = { servicios: 'Encargado de Servicios', acreditaciones: 'Encargado de Acreditaciones', asistente_acreditaciones: 'Asistente de Acreditaciones', corporativo_externos: 'Corporativo' };
// Quién marcó el presente, para el historial: "Encargado de Acreditaciones · Ana López" (el nombre lo puso al entrar).
export function quienMarco(quien, por) {
  const nombre = String(por || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const cuenta = quien && quien.rol === 'supervisor' ? (ZONA_NOMBRE[quien.zona] || 'Cuenta de la app') : quien && quien.rol === 'gerencia' ? 'Corporativo' : 'Panel';
  return nombre && !nombre.startsWith(cuenta) ? cuenta + ' · ' + nombre : (nombre || cuenta);
}
// La jornada de un evento de Externos sin grilla (o un turno sin nombre): la fecha y el monto del puesto o del evento.
export function jornadaSinGrilla(conv, turnoId, turno, puesto) {
  const fechas = String((conv && conv.fecha) || '').split(',').map(f => f.trim()).filter(Boolean)
    .concat(((conv && Array.isArray(conv.turnos)) ? conv.turnos : []).map(x => x && x.fecha).filter(Boolean));
  const base = turno || (FECHA.test(turnoId) && fechas.includes(turnoId) ? { id: turnoId, fecha: turnoId } : null);
  if (!base || !FECHA.test(String(base.fecha || ''))) return null;
  const monto = montoANumero(base.monto) > 0 ? base.monto : montoANumero(puesto && puesto.remuneracion) > 0 ? puesto.remuneracion : (conv.remuneracion || '');
  return Object.assign({}, base, { nombre: null, monto, jornada: true });
}
const hoyLarga = () => new Date().toLocaleDateString('es-AR', { day: 'numeric', month: 'long', timeZone: 'America/Argentina/Buenos_Aires' }).toUpperCase();

async function contratoTurno(req, res, cuerpo, servicio, resend) {
  const quien = await quienLlama(req);
  if (!quien) return res.status(401).json({ error: 'Hace falta la sesión del panel' });
  const postId = String(cuerpo.post || ''), turnoId = String(cuerpo.turno || '').slice(0, 80);
  if (!UUID.test(postId) || !turnoId) return res.status(400).json({ error: 'Datos inválidos' });
  const rp = await sbJson(servicio, `postulaciones?select=id,conv_id,persona_id,puesto_id,nombre,cuit,presentes,asignaciones&id=eq.${postId}`);
  const post = rp.ok && Array.isArray(rp.data) ? rp.data[0] : null;
  if (!post) return res.status(404).json({ error: 'No está esa postulación' });
  if (!(await puedeTurno(servicio, quien, post.conv_id))) return res.status(403).json({ error: 'Ese evento no está asignado a esta cuenta' });
  // Lo que manda es lo que dice la base (el panel la guarda antes de llamar): presente y asignada a ese turno.
  const [rconv, rc] = await Promise.all([
    sbJson(servicio, `convocatorias?select=id,nombre,area,venue,turnos,fecha,remuneracion&id=eq.${post.conv_id}`),
    sbJson(servicio, `contratos?select=id,estado,token,email,nombre&postulacion_id=eq.${postId}&turno_id=eq.${encodeURIComponent(turnoId)}&origen=eq.${ORIGEN_TURNO}&estado=neq.anulado`)
  ]);
  if (!rc.ok) return res.status(500).json({ error: 'Falta correr turnos-acreditaciones.sql en Supabase', detalle: (rc.data && rc.data.message) || '' });
  const conv = rconv.ok && Array.isArray(rconv.data) ? rconv.data[0] : null;
  let turno = conv && (Array.isArray(conv.turnos) ? conv.turnos : []).find(t => t && String(t.id) === turnoId);
  // Sin grilla (sólo Externos): la jornada de ese día, con el monto del puesto o del evento.
  if (conv && !(turno && turno.nombre) && areaDe(conv) === 'externos') {
    const rpj = UUID.test(String(post.puesto_id || '')) ? await sbJson(servicio, `puestos?select=nombre,remuneracion&id=eq.${post.puesto_id}`) : { ok: true, data: [] };
    turno = jornadaSinGrilla(conv, turnoId, turno || null, (rpj.ok && Array.isArray(rpj.data) && rpj.data[0]) || null);
  }
  if (!turno || !(turno.nombre || turno.jornada)) return res.status(200).json({ ok: false, error: 'sin_turno' });
  // Lo que manda es lo que dice la base (se guarda antes de llamar): presente y, en la grilla, asignada a ese turno.
  const presente = ((post.presentes || {})[turnoId] === 'presente') && (turno.jornada || Object.prototype.hasOwnProperty.call(post.asignaciones || {}, turnoId));
  const plan = planTurno(presente, rc.data || []), ahora = new Date().toISOString();
  const marco = { por: quienMarco(quien, cuerpo.por), desde: quien.rol === 'supervisor' || quien.rol === 'gerencia' ? 'app' : 'panel' };
  const evento = (id, tipo, meta) => sbFetch(servicio, 'contrato_eventos', { method: 'POST', body: { contrato_id: id, tipo, meta: Object.assign({ origen: ORIGEN_TURNO, turno: turno.nombre || null }, marco, meta || {}) } });

  if (!presente) {
    const motivo = (post.presentes || {})[turnoId] === 'ausente' ? 'Ausente en el turno' : 'Le sacaron el presente del turno';
    for (const c of plan.anular) {
      const ra = await sbFetch(servicio, `contratos?id=eq.${c.id}&estado=neq.firmado`, { method: 'PATCH', body: { estado: 'anulado', vence_el: ahora, anulado_at: ahora, anulado_motivo: motivo } });
      if (ra.ok) await evento(c.id, 'anulado', { motivo });
    }
    return res.status(200).json({ ok: true, anulados: plan.anular.length, firmado: plan.firmado });
  }
  if (plan.ya) return res.status(200).json({ ok: true, ya: true });

  // Si tiene el contrato viejo de todo el período ("contrato al confirmar", hasta el 1-dic), no lleva uno por jornada.
  if (post.persona_id) {
    const rpe = await sbJson(servicio, `contratos?select=id&conv_id=eq.${post.conv_id}&persona_id=eq.${post.persona_id}&origen=eq.${ORIGEN}&estado=neq.anulado&limit=1`);
    if (rpe.ok && Array.isArray(rpe.data) && rpe.data.length) return res.status(200).json({ ok: true, ya: 'periodo' });
  }
  // Si ese día ya le salió el de la planilla PRESENTISMO (Externos), no lleva otro.
  const nuc = nucleo(post.cuit);
  if (post.persona_id || nuc) {
    const quienEs = [post.persona_id ? 'persona_id.eq.' + post.persona_id : '', nuc ? 'doc_nucleo.eq.' + nuc : ''].filter(Boolean).join(',');
    const rpl = await sbJson(servicio, `contratos?select=id&conv_id=eq.${post.conv_id}&fecha_show=eq.${turno.fecha}&origen=eq.planilla_externos&estado=neq.anulado&or=(${quienEs})&limit=1`);
    if (rpl.ok && Array.isArray(rpl.data) && rpl.data.length) return res.status(200).json({ ok: true, ya: 'planilla' });
  }

  let c = plan.mandar || null;
  const area = areaDe(conv), show = String(conv.nombre || '').split(' — ')[0].trim(), lugar = area === 'externos' ? String(conv.venue || '') : 'Movistar Arena';
  if (!c) {
    const monto = montoANumero(turno.monto);
    if (!(monto > 0)) return res.status(200).json({ ok: false, error: 'sin_monto' });
    const [rper, rpu, rcfg] = await Promise.all([
      post.persona_id ? sbJson(servicio, `personas?select=id,nombre,cuit,email&id=eq.${post.persona_id}`) : Promise.resolve({ ok: true, data: [] }),
      sbJson(servicio, `puestos?select=nombre&id=eq.${UUID.test(String(turno.puestoId || '')) ? turno.puestoId : post.puesto_id}`),
      sbJson(servicio, 'config?select=key,value&key=in.(contrato_plantilla,contrato_empresas)')
    ]);
    const persona = (rper.ok && Array.isArray(rper.data) && rper.data[0]) || {};
    // El modelo: el de LEG si el evento sale por LEG (30-nov, config.contrato_empresas); si no, el de SBS.
    const cfgs = Object.fromEntries(((rcfg.ok && Array.isArray(rcfg.data)) ? rcfg.data : []).map(x => [x.key, x.value]));
    const leg = (cfgs.contrato_empresas || {})[conv.id] === 'leg';
    const plantilla = String(((cfgs.contrato_plantilla || {})[leg ? 'leg' : 'ar']) || '').trim();
    if (!plantilla) return res.status(200).json({ ok: false, error: leg ? 'sin_plantilla_leg' : 'sin_plantilla' });
    const email = String(persona.email || '').trim();
    if (!email.includes('@')) return res.status(200).json({ ok: false, error: 'sin_mail' });
    const cuil = String(persona.cuit || post.cuit || '').replace(/\D/g, ''), dia = fechaLarga(turno.fecha);
    const puesto = String((rpu.ok && Array.isArray(rpu.data) && rpu.data[0] && rpu.data[0].nombre) || turno.nombre || '').trim();
    const datos = {
      nombre: String(persona.nombre || post.nombre || '').trim(), cuil, puesto, venue: lugar,
      fecha_inicio: dia, fecha_fin: dia, anio: String(turno.fecha).slice(0, 4),
      monto_letras: numeroALetras(monto), monto_numero: montoFormateado(monto), fecha_firma_doc: hoyLarga()
    };
    const ri = await sbJson(servicio, 'contratos', {
      method: 'POST', headers: { 'Prefer': 'return=representation' },
      body: Object.assign({}, datos, { conv_id: conv.id, persona_id: post.persona_id || null, postulacion_id: post.id, puesto_id: UUID.test(String(turno.puestoId || '')) ? turno.puestoId : (post.puesto_id || null),
        doc_nucleo: nucleo(cuil) || null, email, texto_contrato: armarTexto(plantilla, datos), estado: 'pendiente', firma_empleador_img: 'firmas/firma-richard.png',
        fecha_show: turno.fecha, origen: ORIGEN_TURNO, turno_id: turnoId })
    });
    if (!ri.ok || !Array.isArray(ri.data) || !ri.data[0]) {
      // Otro pedido lo armó al mismo tiempo (uno por persona y turno).
      if (ri.status === 409) return res.status(200).json({ ok: true, ya: true });
      return res.status(500).json({ error: 'No se pudo crear el contrato', detalle: (ri.data && ri.data.message) || ri.status });
    }
    c = ri.data[0];
    await evento(c.id, 'creado');
  }
  const para = String(c.email || '').trim();
  if (!para.includes('@')) return res.status(200).json({ ok: false, error: 'sin_mail', contrato: c.id });
  // Hotmail, Outlook, Live: por Google (la fila del script), como los demás contratos.
  if (esMicrosoft(para)) {
    const ya = await sbJson(servicio, `contrato_eventos?select=id&contrato_id=eq.${c.id}&tipo=eq.${TIPO_GOOGLE}&limit=1`);
    if (!(ya.ok && Array.isArray(ya.data) && ya.data.length)) await evento(c.id, TIPO_GOOGLE, { motivo: 'contrato', show, lugar });
    return res.status(200).json({ ok: true, porGoogle: true, contrato: c.id });
  }
  const mail = armarMail({ nombre: c.nombre, fecha: turno.fecha, show, link: `${SITIO}/contrato.html?t=${c.token}`, lugar: area === 'externos' ? lugar : undefined });
  const envio = await mandarMail(resend, para, mail, CASILLA[area]);
  if (!envio.ok) return res.status(200).json({ ok: false, error: envio.error, contrato: c.id });
  await sbFetch(servicio, `contratos?id=eq.${c.id}`, { method: 'PATCH', body: { estado: 'enviado', fecha_envio: new Date().toISOString() } });
  await evento(c.id, 'enviado');
  return res.status(200).json({ ok: true, enviado: true, contrato: c.id });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Método no permitido' }); }
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '', resend = process.env.RESEND_API_KEY || '';
  if (!servicio || !resend) return res.status(500).json({ error: 'Falta configurar en Vercel la clave de Supabase o la de Resend' });
  let cuerpo;
  try { cuerpo = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (_) { return res.status(400).json({ error: 'El pedido no es JSON' }); }
  if (cuerpo.accion === 'turno') return contratoTurno(req, res, cuerpo, servicio, resend);
  // Lo de { c, v, r } (el contrato al confirmar) se sacó el 1-dic: todos los contratos salen por presente.
  return res.status(400).json({ error: 'Datos inválidos' });
}
