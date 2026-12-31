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
// 4-dic (Thomas: "que los confirmados ya estén para pasar presentes en su área, con el contrato configurado con el
// monto cargado y que se envíe con el presente; evitar que esté todos los días diciendo que algo no funciona"):
//  - el monto: el del turno de la grilla; si no tiene, la "Remuneración por jornada" de su puesto; si no, la del evento
//    (antes un turno de la grilla sin monto propio no mandaba nada);
//  - el mail: el de la nómina; si no tiene, el de su inscripción (por el CUIL);
//  - la revisión ({ accion: 'revisar' } y el cron de todos los días): busca las P de los últimos días de Externos que no
//    tienen su contrato y lo manda; lo que no puede salir vuelve con el motivo (sin monto, sin mail, sin el modelo),
//    para que el panel lo muestre antes de que alguien lo tenga que avisar.
//
// 7-dic: el pago por el total del período (un monto por todos los días, en el puesto o en la fila de la grilla): un
// solo contrato, con la primera P, del primero al último día y con la Tercera del total. Ver "Pago por el total del período".
//
// Variables de entorno en Vercel: SUPABASE_SERVICE_ROLE_KEY y RESEND_API_KEY (las de siempre); CRON_SECRET si está.

import { TIPO_GOOGLE, esMicrosoft } from './_lib/correo-google.js';
import { FIJOS, esExterno, esFijo, esFijoArena, esPuestoFijo } from './_lib/areas.js';
import { pasadaDatos } from './_lib/datos-al-confirmar.js';
import { armarMail, armarMailPeriodo, armarTexto, numeroALetras, montoFormateado, montoANumero, fechaLarga } from './presentes-planilla.js';

export const config = { maxDuration: 60 };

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
// Los servicios fijos (Campo de Polo, Colón Fábrica, Mafalda Inmersivo, Teatro Colón y los «fijo_…» que se suman desde el
// panel) van como Externos: casilla, lugar y la P (api/_lib/areas.js).
const areaDe = conv => esExterno(conv && conv.area) ? 'externos' : 'arena';

// ── Turnos de acreditaciones ──
export const ORIGEN_TURNO = 'turno';
const SB_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rbW1pZnl6bGlpaW1tdGx6ZXFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExMjM0MTAsImV4cCI6MjA5NjY5OTQxMH0.QU5JBRH_rbTzUu12oeWmCDmJv6B3UUVKPA5HyeuuzSg';
const ROLES_PANEL = ['admin', 'admin_movistar', 'admin_externos'];
// Quien llama: logueado, con su ficha (rol y zona). El panel (admin) siempre; desde el 2-dic también las cuentas de
// Eventos externos (cuentas-externos.sql), que pasan lista desde la app, pero sólo en un evento que tengan asignado.
const ZONAS_EXTERNOS = ['servicios', 'acreditaciones', 'asistente_acreditaciones', 'supervisores', 'corporativo_externos'];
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
const ZONA_NOMBRE = { servicios: 'Encargado de Servicios', acreditaciones: 'Encargado de Acreditaciones', asistente_acreditaciones: 'Asistente de Acreditaciones', supervisores: 'Supervisor', corporativo_externos: 'Corporativo' };
// Quién marcó el presente, para el historial: "Encargado de Acreditaciones · Ana López" (el nombre lo puso al entrar).
export function quienMarco(quien, por) {
  const nombre = String(por || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const cuenta = quien && quien.rol === 'supervisor' ? (ZONA_NOMBRE[quien.zona] || 'Cuenta de la app') : quien && quien.rol === 'gerencia' ? 'Corporativo' : 'Panel';
  return nombre && !nombre.startsWith(cuenta) ? cuenta + ' · ' + nombre : (nombre || cuenta);
}
// La jornada de un evento de Externos sin grilla (o un turno sin nombre): la fecha y el monto del puesto o del evento.
export function jornadaSinGrilla(conv, turnoId, turno, puesto) {
  const fechas = String((conv && conv.fecha) || '').split(',').map(f => f.trim()).filter(Boolean)
    .concat(((conv && Array.isArray(conv.turnos)) ? conv.turnos : []).map(x => x && x.fecha).filter(Boolean))
    .concat(String((puesto && puesto.fechas) || '').split(',').map(f => f.trim()).filter(Boolean));   // los días propios del puesto (4-dic)
  const base = turno || (FECHA.test(turnoId) && fechas.includes(turnoId) ? { id: turnoId, fecha: turnoId } : null);
  if (!base || !FECHA.test(String(base.fecha || ''))) return null;
  const monto = montoANumero(base.monto) > 0 ? base.monto : montoANumero(puesto && puesto.remuneracion) > 0 ? puesto.remuneracion : (conv.remuneracion || '');
  return Object.assign({}, base, { nombre: null, monto, jornada: true });
}
const hoyLarga = () => new Date().toLocaleDateString('es-AR', { day: 'numeric', month: 'long', timeZone: 'America/Argentina/Buenos_Aires' }).toUpperCase();
// 21-dic (Thomas: «quiero que los contratos salgan cuando esté la P puesta, que siga una lógica: si el evento empieza
// mañana, hoy no pueden salir»): el día de hoy donde es el evento (Buenos Aires; los de España, el de allá), AAAA-MM-DD.
// El presente de un día que todavía no llegó no arma ni manda el contrato (ver procesarTurno).
const hoyEn = (zona, ahora) => new Intl.DateTimeFormat('en-CA', { timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora || new Date());
export function hoyDelEvento(conv, ahora) {
  const ba = hoyEn('America/Argentina/Buenos_Aires', ahora);
  if (!/^espa/i.test(String((conv && conv.area) || '').trim())) return ba;
  const es = hoyEn('Europe/Madrid', ahora);
  return es > ba ? es : ba;
}
export function esDiaFuturo(conv, fecha, ahora) { return FECHA.test(String(fecha || '')) && String(fecha) > hoyDelEvento(conv, ahora); }

const COLS_POST = 'id,conv_id,persona_id,puesto_id,nombre,cuit,presentes,asignaciones,dias';
async function contratoTurno(req, res, cuerpo, servicio, resend) {
  const quien = await quienLlama(req);
  if (!quien) return res.status(401).json({ error: 'Hace falta la sesión del panel' });
  const postId = String(cuerpo.post || ''), turnoId = String(cuerpo.turno || '').slice(0, 80);
  if (!UUID.test(postId) || !turnoId) return res.status(400).json({ error: 'Datos inválidos' });
  const rp = await sbJson(servicio, `postulaciones?select=${COLS_POST}&id=eq.${postId}`);
  const post = rp.ok && Array.isArray(rp.data) ? rp.data[0] : null;
  if (!post) return res.status(404).json({ error: 'No está esa postulación' });
  if (!(await puedeTurno(servicio, quien, post.conv_id))) return res.status(403).json({ error: 'Ese evento no está asignado a esta cuenta' });
  const marco = { por: quienMarco(quien, cuerpo.por), desde: quien.rol === 'supervisor' || quien.rol === 'gerencia' ? 'app' : 'panel' };
  const r = await procesarTurno(servicio, resend, post, turnoId, marco);
  return res.status(r.status).json(r.body);
}
// El mail de su inscripción (por el CUIL), para quien no lo tiene en la nómina.
async function mailDeInscripcion(servicio, cuil) {
  const nuc = nucleo(cuil);
  if (!nuc || nuc.length < 6) return '';
  const r = await sbJson(servicio, `solicitudes?select=email,cuit&cuit=like.*${nuc}*&order=created_at.desc&limit=20`);
  const s = (r.ok && Array.isArray(r.data) ? r.data : []).find(x => nucleo(x.cuit) === nuc && String(x.email || '').includes('@'));
  return s ? String(s.email).trim() : '';
}
// ── Pago por el total del período (7-dic) ──
// Mercedes: «agregar la opción de cargar el valor por el período COMPLETO además de por jornada» (los eventuales del
// corporativo: coordinadores, asistentes de acreditaciones; un monto por todos sus días). Se elige en el puesto
// (config.pago_periodo { puestos: { id del puesto: true } }) o en una fila de la grilla de turnos que tiene su monto
// (turno.pago === 'periodo'). Sale UN contrato por el total, del primero al último día del puesto (o de la fila), con la
// primera P; la cláusula Tercera dice el total (contrato_plantilla.tercera_periodo o, si no la cargaron, TERCERA_PERIODO).
// Va en contratos como los de turno (origen 'turno') con turno_id 'periodo:<fila o puesto>': uno por persona y período
// (el índice contratos_turno_unico). Si le sacan todas las P del período, el que no firmó se anula.
export const TERCERA_PERIODO = 'Tercera: El trabajador percibirá por la totalidad de dicho período una remuneración neta TOTAL de {{monto_letras}} (${{monto_numero}}) por todo concepto.';
// 30-dic: la del mes de un servicio fijo del Arena (Mesa de Entrada): el monto es mensual y se liquida por los días trabajados.
// Se cambia en contrato_plantilla.tercera_mensual (si la cargan); si no, ésta. La tienen que revisar Mercedes o el abogado.
export const TERCERA_MENSUAL = 'Tercera: El trabajador percibirá una remuneración mensual neta de {{monto_letras}} (${{monto_numero}}) por todo concepto, que se liquidará en proporción a los días efectivamente trabajados en el período.';
// 30-dic (Thomas: «actualiza el monto igual, o sea, se actualiza en base al tarifario»): el sueldo de Mesa de Entrada sube
// como el tarifario del Arena (config «contratos_presentes»; cada mes todos sus puestos suben lo mismo): el de enero de 2027
// ($1.400.000, el de la propuesta) por lo que subió el puesto de siempre (Orientador) desde enero. Un mes cuyo puesto tiene
// otro monto, cargado a mano, lleva ése. Sin el tarifario de ese mes (o el de enero), falta: el contrato espera a que lo
// carguen, como los del Arena. Igual que el panel (admin.html, mesaMontoMes).
export const MESA_BASE = { monto: 1400000, mes: '2027-01' };
export function mesaTarifa(tar, m) {
  const pm = tar && tar.meses && tar.meses[m] && tar.meses[m].puestos; if (!pm || typeof pm !== 'object') return 0;
  const cl = x => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const def = cl((tar && tar.porDefecto) || 'Orientador'), k = Object.keys(pm).find(x => cl(x) === def);
  return k ? montoANumero(pm[k]) : 0;
}
export function mesaMontoMes(tar, mes, montoPuesto) {
  const propio = montoANumero(montoPuesto);
  if (propio > 0 && propio !== MESA_BASE.monto) return { monto: propio, falta: false, propio: true };
  if (!mes || mes <= MESA_BASE.mes) return { monto: MESA_BASE.monto, falta: false, propio: false };
  const t0 = mesaTarifa(tar, MESA_BASE.mes), tm = mesaTarifa(tar, mes);
  if (t0 > 0 && tm > 0) return { monto: Math.round(MESA_BASE.monto * tm / t0), falta: false, propio: false };
  return { monto: MESA_BASE.monto, falta: true, propio: false };
}
// La plantilla con la Tercera del período en lugar de la de la jornada. null si la plantilla no tiene "Tercera:".
export function conTerceraPeriodo(plantilla, propia) {
  const re = /^[ \t]*tercera\s*:.*$/im, p = String(plantilla || '');
  if (!re.test(p)) return null;
  let t = String(propia || '').replace(/\r\n?/g, '\n').trim() || TERCERA_PERIODO;
  if (!/^tercera\s*:/i.test(t)) t = 'Tercera: ' + t;
  return p.replace(re, () => t);
}
// El nombre de una fila de la grilla, como la arma el panel (hiNorm): sin tildes ni signos, en minúscula.
export const claveFila = nombre => String(nombre == null ? '' : nombre).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9@._ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const fechasLista = v => String(v || '').split(',').map(f => f.trim()).filter(f => FECHA.test(f));
// ¿Ese turno se paga por el total del período? Sin efectos. turno: el de la grilla tal como está (antes de completarle
// el monto) o la jornada sin grilla; puesto: el de la fila o el de la persona ({ id, fechas, remuneracion }) o null;
// pagoPuestos: config.pago_periodo.puestos. Devuelve null (por jornada) o { clave, dias, presente, diasPresente, monto }
// (diasPresente: los días que tienen la P).
export function periodoDe(conv, post, turno, puesto, pagoPuestos) {
  if (!turno) return null;
  const turnos = Array.isArray(conv && conv.turnos) ? conv.turnos : [], pp = pagoPuestos || {};
  const pres = (post && post.presentes) || {}, asig = (post && post.asignaciones) || {};
  const tieneAsig = id => Object.prototype.hasOwnProperty.call(asig, id);
  if (turno.nombre) {
    // Una fila de la grilla: con su monto manda su selector; sin monto, el de su puesto (y el monto del puesto).
    const propio = montoANumero(turno.monto) > 0;
    const porPeriodo = propio ? turno.pago === 'periodo' : !!(puesto && pp[puesto.id] && montoANumero(puesto.remuneracion) > 0);
    if (!porPeriodo) return null;
    const clave = claveFila(turno.nombre), fila = turnos.filter(t => t && t.nombre && claveFila(t.nombre) === clave && FECHA.test(String(t.fecha || '')));
    const dias = [...new Set(fila.map(t => t.fecha).concat(FECHA.test(String(turno.fecha || '')) ? [turno.fecha] : []))].sort();
    const conP = fila.filter(t => pres[t.id] === 'presente' && tieneAsig(t.id));
    return { clave: 'periodo:' + clave, dias, presente: conP.length > 0, diasPresente: [...new Set(conP.map(t => t.fecha))].sort(), monto: propio ? turno.monto : puesto.remuneracion };
  }
  // Sin grilla (Externos): el puesto de la persona, con su monto; los días, los que se le eligieron a ella (8-dic,
  // postulaciones.dias, dias-por-persona.sql: «sólo algunos días»), si no los del puesto o, si no tiene, los del evento.
  if (!puesto || !pp[puesto.id] || !(montoANumero(puesto.remuneracion) > 0) || montoANumero(turno.monto) > 0 && turno.monto !== puesto.remuneracion) return null;
  const propios = fechasLista(puesto.fechas), delEvento = fechasDeConv(conv);
  // Los elegidos, como el panel (diasElegidosDePost): sólo los que son del evento.
  const elegidos = fechasLista(post && post.dias).filter(f => delEvento.includes(f));
  const delPuesto = propios.length ? propios : delEvento;
  // Los días con presente (los del puesto): si trabajó uno que no estaba entre los elegidos, también es del período.
  const conPresente = Object.entries(pres).map(([id, v]) => {
    if (v !== 'presente') return '';
    const t = turnos.find(x => x && String(x.id) === id);
    return t ? (t.nombre ? '' : String(t.fecha || '')) : (FECHA.test(id) ? id : '');
  }).filter(f => f && delPuesto.includes(f));
  const dias = [...new Set(elegidos.length ? elegidos.concat(conPresente) : delPuesto)].sort();
  return { clave: 'periodo:' + puesto.id, dias, presente: conPresente.length > 0, diasPresente: [...new Set(conPresente)].sort(), monto: puesto.remuneracion };
}

// Los montos de un servicio fijo por horas (11-dic, Thomas, por el Teatro Colón: «necesito 2, 6 hs. y 8 hs.; de lunes a
// viernes corresponden 6 hs., los domingos 8 hs.; completo sólo esas dos para que salgan los contratos»). Se cargan en
// Montos (config.montos_fijo { área: { h6, h8 } }) y valen para todos los meses del servicio: el domingo, el de 8 hs.; los
// demás días, el de 6 hs. Un turno con su monto propio lo conserva. Sin efectos: '' si no es un fijo o no está cargado.
export function montoFijoDe(cfg, conv, fecha) {
  if (!conv || !esFijo(conv.area) || esFijoArena(conv.area) || !FECHA.test(String(fecha || ''))) return '';   // 30-dic: Mesa de Entrada es mensual
  const m = (cfg && typeof cfg === 'object' && cfg[String(conv.area || '').trim().toLowerCase()]) || null;
  if (!m) return '';
  const v = new Date(fecha + 'T12:00:00Z').getUTCDay() === 0 ? m.h8 : m.h6;
  return montoANumero(v) > 0 ? v : '';
}
// Arma (si hace falta) y manda el contrato de una jornada. Devuelve { status, body } (lo mismo que contesta el endpoint).
async function procesarTurno(servicio, resend, post, turnoId, marco) {
  const R = (body, status = 200) => ({ status, body });
  const postId = post.id;
  // Lo que manda es lo que dice la base (el panel la guarda antes de llamar): presente y asignada a ese turno.
  const [rconv, rc, rpp] = await Promise.all([
    sbJson(servicio, `convocatorias?select=id,nombre,area,venue,turnos,fecha,remuneracion&id=eq.${post.conv_id}`),
    sbJson(servicio, `contratos?select=id,estado,token,email,nombre,puesto&postulacion_id=eq.${postId}&turno_id=eq.${encodeURIComponent(turnoId)}&origen=eq.${ORIGEN_TURNO}&estado=neq.anulado`),
    sbJson(servicio, 'config?select=key,value&key=in.(pago_periodo,montos_fijo,contratos_presentes)')
  ]);
  if (!rc.ok) return R({ error: 'Falta correr turnos-acreditaciones.sql en Supabase', detalle: (rc.data && rc.data.message) || '' }, 500);
  const conv = rconv.ok && Array.isArray(rconv.data) ? rconv.data[0] : null;
  const cfgDe = k => ((rpp.ok && Array.isArray(rpp.data) ? rpp.data : []).find(x => x && x.key === k) || {}).value || {};
  const pagoPuestos = cfgDe('pago_periodo').puestos || {}, cfgFijo = cfgDe('montos_fijo');
  let turno = conv && (Array.isArray(conv.turnos) ? conv.turnos : []).find(t => t && String(t.id) === turnoId);
  let periodo = null;
  // 30-dic: el personal fijo de un servicio fijo (su puesto dice «fijo» o «fija») va con sueldo: con la P no sale contrato.
  if (conv && esFijo(conv.area)) {
    const pid = UUID.test(String(post.puesto_id || '')) ? post.puesto_id : (turno && UUID.test(String(turno.puestoId || '')) ? turno.puestoId : '');
    const rpf = pid ? await sbJson(servicio, `puestos?select=nombre&id=eq.${pid}`) : null;
    if (rpf && rpf.ok && Array.isArray(rpf.data) && rpf.data[0] && esPuestoFijo(rpf.data[0].nombre)) return R({ ok: true, personal_fijo: true });
  }
  // Sin remuneración (13-dic, las PPS): config.pago_periodo.sin { id del puesto: true }. Con la P no sale contrato,
  // salvo que el turno de la grilla tenga su monto propio.
  const sinRemu = cfgDe('pago_periodo').sin || {};
  if (post.puesto_id && sinRemu[post.puesto_id] && !(montoANumero(turno && turno.monto) > 0)) return R({ ok: true, sin_remuneracion: true });
  // Sin grilla (sólo Externos): la jornada de ese día, con el monto del puesto o del evento.
  if (conv && !(turno && turno.nombre) && areaDe(conv) === 'externos') {
    const rpj = UUID.test(String(post.puesto_id || '')) ? await sbJson(servicio, `puestos?select=*&id=eq.${post.puesto_id}`) : { ok: true, data: [] };
    const pj = (rpj.ok && Array.isArray(rpj.data) && rpj.data[0]) || null;
    const propioJ = montoANumero(turno && turno.monto) > 0;
    turno = jornadaSinGrilla(conv, turnoId, turno || null, pj);
    // Un servicio fijo por horas: el de 6 u 8 hs. según el día (si la jornada no tiene su monto).
    const mfJ = turno && !propioJ ? montoFijoDe(cfgFijo, conv, turno.fecha) : '';
    if (mfJ) turno = Object.assign({}, turno, { monto: mfJ });
    else periodo = turno && periodoDe(conv, post, turno, pj, pagoPuestos);
  }
  if (!turno || !(turno.nombre || turno.jornada)) return R({ ok: false, error: 'sin_turno' });
  // Un turno de la grilla sin monto propio: el de su puesto (el del turno o el de la persona) o, si no, el del evento.
  if (turno.nombre) {
    const ids = [...new Set([UUID.test(String(turno.puestoId || '')) ? turno.puestoId : post.puesto_id, post.puesto_id].filter(x => UUID.test(String(x || ''))))];
    const propio = montoANumero(turno.monto) > 0;
    // Un servicio fijo por horas: el de 6 u 8 hs. según el día (por jornada; no mira el puesto).
    const mf = propio ? '' : montoFijoDe(cfgFijo, conv, turno.fecha);
    // El puesto que le da el monto (sin monto propio en la fila): también dice si se paga por período.
    const rpm = ids.length && !propio && !mf ? await sbJson(servicio, `puestos?select=id,remuneracion&id=in.(${ids.join(',')})`) : { ok: true, data: [] };
    const pus = rpm.ok && Array.isArray(rpm.data) ? rpm.data : [];
    const pDelMonto = ids.map(id => pus.find(p => p.id === id)).find(p => p && montoANumero(p.remuneracion) > 0) || null;
    periodo = mf ? null : periodoDe(conv, post, turno, pDelMonto, pagoPuestos);
    // 30-dic: Mesa de Entrada (servicio fijo del Arena): el sueldo del mes, con el tarifario de ese mes.
    if (periodo && conv && esFijoArena(conv.area)) {
      const mes = String(periodo.dias[0] || turno.fecha || '').slice(0, 7), mm = mesaMontoMes(cfgDe('contratos_presentes'), mes, pDelMonto && pDelMonto.remuneracion);
      periodo.monto = String(mm.monto); if (mm.falta) periodo.faltaTarifa = mes;
    }
    if (mf) turno = Object.assign({}, turno, { monto: mf });
    else if (!propio) turno = Object.assign({}, turno, { monto: (pDelMonto && pDelMonto.remuneracion) || (conv && conv.remuneracion) || '' });
  }
  if (periodo) {
    // El del total sale con la primera P de un día que ya llegó (21-dic): si las únicas P son de días que todavía no
    // llegaron, no se arma ni se manda (ver más abajo).
    const conP = periodo.diasPresente || [];
    if (periodo.presente && conP.length && conP.every(f => esDiaFuturo(conv, f))) periodo.aunNo = conP[0];
    return procesarPeriodo(servicio, resend, post, conv, turno, periodo, marco);
  }
  // Lo que manda es lo que dice la base (se guarda antes de llamar): presente y, en la grilla, asignada a ese turno.
  const presente = ((post.presentes || {})[turnoId] === 'presente') && (turno.jornada || Object.prototype.hasOwnProperty.call(post.asignaciones || {}, turnoId));
  const plan = planTurno(presente, rc.data || []), ahora = new Date().toISOString();
  const evento = (id, tipo, meta) => sbFetch(servicio, 'contrato_eventos', { method: 'POST', body: { contrato_id: id, tipo, meta: Object.assign({ origen: ORIGEN_TURNO, turno: turno.nombre || null }, marco, meta || {}) } });

  if (!presente) {
    const motivo = (post.presentes || {})[turnoId] === 'ausente' ? 'Ausente en el turno' : 'Le sacaron el presente del turno';
    for (const c of plan.anular) {
      const ra = await sbFetch(servicio, `contratos?id=eq.${c.id}&estado=neq.firmado`, { method: 'PATCH', body: { estado: 'anulado', vence_el: ahora, anulado_at: ahora, anulado_motivo: motivo } });
      if (ra.ok) await evento(c.id, 'anulado', { motivo });
    }
    return R({ ok: true, anulados: plan.anular.length, firmado: plan.firmado });
  }
  if (plan.ya) return R({ ok: true, ya: true });
  // El presente de un día que todavía no llegó (21-dic): no arma ni manda nada. La app y el panel ya no dejan marcarlo;
  // esto es por si llega igual (una página que quedó abierta de antes). Lo que ya había salido queda como está, y sacar
  // la marca sigue anulando el que no firmó (más arriba).
  if (esDiaFuturo(conv, turno.fecha)) return R({ ok: true, antes_del_dia: true, fecha: turno.fecha });
  // Una jornada (sin turno de la grilla) lleva un solo contrato por día: si ya tiene el de ese día por otro turno sin
  // nombre (o por la fecha), no sale otro (4-dic).
  if (turno.jornada && !plan.mandar) {
    const rdia = await sbJson(servicio, `contratos?select=id,turno_id&postulacion_id=eq.${postId}&fecha_show=eq.${turno.fecha}&origen=eq.${ORIGEN_TURNO}&estado=neq.anulado&limit=5`);
    if (rdia.ok && Array.isArray(rdia.data) && rdia.data.some(k => k.turno_id !== turnoId && !String(k.turno_id || '').startsWith('periodo:'))) return R({ ok: true, ya: 'dia' });
  }
  const ya = await yaTieneOtro(servicio, post, [turno.fecha]);
  if (ya) return R({ ok: true, ya });
  return armarYMandar(servicio, resend, { post, conv, turno, turnoId, c: plan.mandar || null, desde: turno.fecha, hasta: turno.fecha, evento });
}
// El contrato viejo de todo el período ("contrato al confirmar", hasta el 1-dic) o el de la planilla PRESENTISMO en
// alguno de esos días: no lleva otro. Devuelve 'periodo', 'planilla' o null.
async function yaTieneOtro(servicio, post, dias) {
  if (post.persona_id) {
    const rpe = await sbJson(servicio, `contratos?select=id&conv_id=eq.${post.conv_id}&persona_id=eq.${post.persona_id}&origen=eq.${ORIGEN}&estado=neq.anulado&limit=1`);
    if (rpe.ok && Array.isArray(rpe.data) && rpe.data.length) return 'periodo';
  }
  const nuc = nucleo(post.cuit), fechas = (dias || []).filter(f => FECHA.test(String(f || '')));
  if ((post.persona_id || nuc) && fechas.length) {
    const quienEs = [post.persona_id ? 'persona_id.eq.' + post.persona_id : '', nuc ? 'doc_nucleo.eq.' + nuc : ''].filter(Boolean).join(',');
    const rpl = await sbJson(servicio, `contratos?select=id&conv_id=eq.${post.conv_id}&fecha_show=in.(${fechas.join(',')})&origen=eq.planilla_externos&estado=neq.anulado&or=(${quienEs})&limit=1`);
    if (rpl.ok && Array.isArray(rpl.data) && rpl.data.length) return 'planilla';
  }
  return null;
}
// El del total del período: uno solo, con la primera P de cualquiera de sus días.
async function procesarPeriodo(servicio, resend, post, conv, turno, per, marco) {
  const R = (body, status = 200) => ({ status, body });
  const rc = await sbJson(servicio, `contratos?select=id,estado,token,email,nombre,puesto&postulacion_id=eq.${post.id}&turno_id=eq.${encodeURIComponent(per.clave)}&origen=eq.${ORIGEN_TURNO}&estado=neq.anulado`);
  if (!rc.ok) return R({ error: 'No se pudieron leer los contratos', detalle: (rc.data && rc.data.message) || '' }, 500);
  const plan = planTurno(per.presente, rc.data || []), ahora = new Date().toISOString();
  const desde = per.dias[0] || turno.fecha, hasta = per.dias[per.dias.length - 1] || turno.fecha;
  const evento = (id, tipo, meta) => sbFetch(servicio, 'contrato_eventos', { method: 'POST', body: { contrato_id: id, tipo, meta: Object.assign({ origen: ORIGEN_TURNO, turno: turno.nombre || null, periodo: { desde, hasta } }, marco, meta || {}) } });
  if (!per.presente) {
    const motivo = 'Sin presentes en el período';
    for (const c of plan.anular) {
      const ra = await sbFetch(servicio, `contratos?id=eq.${c.id}&estado=neq.firmado`, { method: 'PATCH', body: { estado: 'anulado', vence_el: ahora, anulado_at: ahora, anulado_motivo: motivo } });
      if (ra.ok) await evento(c.id, 'anulado', { motivo });
    }
    return R({ ok: true, periodo: true, anulados: plan.anular.length, firmado: plan.firmado });
  }
  if (plan.ya) return R({ ok: true, ya: true, periodo: true });
  // Las únicas P del período son de días que todavía no llegaron (21-dic): no se arma ni se manda hasta que llegue alguno.
  if (per.aunNo) return R({ ok: true, antes_del_dia: true, periodo: true, fecha: per.aunNo });
  if (!FECHA.test(String(desde || '')) || !FECHA.test(String(hasta || ''))) return R({ ok: false, error: 'sin_dias' });
  const ya = await yaTieneOtro(servicio, post, per.dias);
  if (ya) return R({ ok: true, ya, periodo: true });
  // 30-dic: Mesa de Entrada sin el tarifario del mes: no se arma todavía (el que ya está armado se manda igual).
  if (per.faltaTarifa && !plan.mandar) return R({ ok: false, error: 'sin_tarifario', mes: per.faltaTarifa, periodo: true });
  const r = await armarYMandar(servicio, resend, { post, conv, turno: Object.assign({}, turno, { monto: per.monto }), turnoId: per.clave, c: plan.mandar || null, desde, hasta, periodo: true, evento });
  if (r.body) r.body.periodo = true;
  return r;
}
// Arma el contrato (si no está) y lo manda: el de una jornada (desde = hasta) o el del total del período.
async function armarYMandar(servicio, resend, { post, conv, turno, turnoId, c, desde, hasta, periodo, evento }) {
  const R = (body, status = 200) => ({ status, body });
  const area = areaDe(conv), show = String(conv.nombre || '').split(' — ')[0].trim(), lugar = area === 'externos' ? String(conv.venue || '') : 'Movistar Arena';
  if (!c) {
    const monto = montoANumero(turno.monto);
    if (!(monto > 0)) return R({ ok: false, error: 'sin_monto' });
    const [rper, rpu, rcfg] = await Promise.all([
      post.persona_id ? sbJson(servicio, `personas?select=id,nombre,cuit,email&id=eq.${post.persona_id}`) : Promise.resolve({ ok: true, data: [] }),
      sbJson(servicio, `puestos?select=nombre&id=eq.${UUID.test(String(turno.puestoId || '')) ? turno.puestoId : post.puesto_id}`),
      sbJson(servicio, 'config?select=key,value&key=in.(contrato_plantilla,contrato_empresas)')
    ]);
    const persona = (rper.ok && Array.isArray(rper.data) && rper.data[0]) || {};
    // El modelo: el de LEG si el evento sale por LEG (30-nov, config.contrato_empresas); si no, el de SBS.
    const cfgs = Object.fromEntries(((rcfg.ok && Array.isArray(rcfg.data)) ? rcfg.data : []).map(x => [x.key, x.value]));
    const leg = (cfgs.contrato_empresas || {})[conv.id] === 'leg';
    let plantilla = String(((cfgs.contrato_plantilla || {})[leg ? 'leg' : 'ar']) || '').trim();
    if (!plantilla) return R({ ok: false, error: leg ? 'sin_plantilla_leg' : 'sin_plantilla' });
    // Por el total del período: la Tercera dice el total (la de "Modelo de contrato › Pago por período" o la de siempre).
    if (periodo) {
      const cp = cfgs.contrato_plantilla || {}, mensual = esFijoArena(conv.area);
      plantilla = conTerceraPeriodo(plantilla, mensual ? (String(cp.tercera_mensual || '').trim() || TERCERA_MENSUAL) : cp.tercera_periodo); if (!plantilla) return R({ ok: false, error: 'sin_tercera' });
    }
    let email = String(persona.email || '').trim();
    if (!email.includes('@')) email = await mailDeInscripcion(servicio, persona.cuit || post.cuit);
    if (!email.includes('@')) return R({ ok: false, error: 'sin_mail' });
    const cuil = String(persona.cuit || post.cuit || '').replace(/\D/g, '');
    const puesto = String((rpu.ok && Array.isArray(rpu.data) && rpu.data[0] && rpu.data[0].nombre) || turno.nombre || '').trim();
    const datos = {
      nombre: String(persona.nombre || post.nombre || '').trim(), cuil, puesto, venue: lugar,
      fecha_inicio: fechaLarga(desde), fecha_fin: fechaLarga(hasta), anio: String(hasta).slice(0, 4),
      monto_letras: numeroALetras(monto), monto_numero: montoFormateado(monto), fecha_firma_doc: hoyLarga()
    };
    const ri = await sbJson(servicio, 'contratos', {
      method: 'POST', headers: { 'Prefer': 'return=representation' },
      body: Object.assign({}, datos, { conv_id: conv.id, persona_id: post.persona_id || null, postulacion_id: post.id, puesto_id: UUID.test(String(turno.puestoId || '')) ? turno.puestoId : (post.puesto_id || null),
        doc_nucleo: nucleo(cuil) || null, email, texto_contrato: armarTexto(plantilla, datos), estado: 'pendiente', firma_empleador_img: 'firmas/firma-richard.png',
        fecha_show: desde, origen: ORIGEN_TURNO, turno_id: turnoId })
    });
    if (!ri.ok || !Array.isArray(ri.data) || !ri.data[0]) {
      // Otro pedido lo armó al mismo tiempo (uno por persona y turno).
      if (ri.status === 409) return R({ ok: true, ya: true });
      return R({ error: 'No se pudo crear el contrato', detalle: (ri.data && ri.data.message) || ri.status }, 500);
    }
    c = ri.data[0];
    await evento(c.id, 'creado');
  }
  const para = String(c.email || '').trim();
  if (!para.includes('@')) return R({ ok: false, error: 'sin_mail', contrato: c.id });
  // Hotmail, Outlook, Live: por Google (la fila del script), como los demás contratos.
  if (esMicrosoft(para)) {
    const ya = await sbJson(servicio, `contrato_eventos?select=id&contrato_id=eq.${c.id}&tipo=eq.${TIPO_GOOGLE}&limit=1`);
    if (!(ya.ok && Array.isArray(ya.data) && ya.data.length)) await evento(c.id, TIPO_GOOGLE, periodo ? { motivo: 'contrato', show, lugar, desde, hasta } : { motivo: 'contrato', show, lugar });
    return R({ ok: true, porGoogle: true, contrato: c.id });
  }
  const link = `${SITIO}/contrato.html?t=${c.token}`;
  const mail = periodo
    ? armarMailPeriodo({ nombre: c.nombre, desde, hasta, show, puesto: c.puesto, link, lugar, intro: 'Gracias por trabajar con nosotros.' })
    : armarMail({ nombre: c.nombre, fecha: desde, show, link, lugar: area === 'externos' ? lugar : undefined });
  const envio = await mandarMail(resend, para, mail, CASILLA[area]);
  if (!envio.ok) return R({ ok: false, error: envio.error, contrato: c.id });
  await sbFetch(servicio, `contratos?id=eq.${c.id}`, { method: 'PATCH', body: { estado: 'enviado', fecha_envio: new Date().toISOString() } });
  await evento(c.id, 'enviado');
  return R({ ok: true, enviado: true, contrato: c.id });
}

// ── La revisión (4-dic) ──
// Las P de Externos (desde el 2-dic, cuando empezó el contrato por presente; los últimos DIAS_REVISION días) que no
// tienen su contrato: se arman y se mandan, como si se marcaran de nuevo. Sin efectos de más: lo que ya salió (o el de
// la planilla PRESENTISMO de ese día, o el viejo de todo el período) no se toca. Para que entre en el tiempo de la
// función y en el ritmo de Resend, para a los LIMITE_MS y devuelve cuántos quedan (se vuelve a llamar).
const DESDE_PRESENTE = '2026-12-02', DIAS_REVISION = 7, LIMITE_MS = 45000;
const hoyAR = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
const restarDias = (f, n) => new Date(new Date(f + 'T12:00:00Z').getTime() - n * 864e5).toISOString().slice(0, 10);
export function fechasDeConv(conv) {
  return [...new Set(String((conv && conv.fecha) || '').split(',').concat(((conv && Array.isArray(conv.turnos)) ? conv.turnos : []).map(x => x && x.fecha))
    .map(f => String(f || '').trim()).filter(f => FECHA.test(f)))];
}
// Sin efectos: qué P no tienen contrato. Cada una { post, turnoId, fecha, conv }.
export function pendientesDeContrato(convs, posts, contratos, desde, hasta) {
  const porConv = new Map(convs.map(c => [c.id, c])), out = [];
  // El del total del período (7-dic) cubre todas sus P: el de la fila de la grilla o el del puesto de la persona.
  const conCt = (post, turnoId, fecha, tu) => (contratos || []).some(k => k.estado !== 'anulado' && k.conv_id === post.conv_id && (
    (k.origen === ORIGEN_TURNO && k.postulacion_id === post.id && (k.turno_id === turnoId || (tu && tu.nombre ? k.turno_id === 'periodo:' + claveFila(tu.nombre) : !!post.puesto_id && k.turno_id === 'periodo:' + post.puesto_id)) && ['enviado', 'visto', 'firmado'].includes(k.estado))
    || (k.origen === 'planilla_externos' && String(k.fecha_show || '').slice(0, 10) === fecha && ((post.persona_id && k.persona_id === post.persona_id) || (nucleo(post.cuit) && k.doc_nucleo === nucleo(post.cuit))))
    || (k.origen === ORIGEN && post.persona_id && k.persona_id === post.persona_id)));
  (posts || []).forEach(post => {
    const conv = porConv.get(post.conv_id); if (!conv) return;
    Object.entries(post.presentes || {}).forEach(([turnoId, v]) => {
      if (v !== 'presente') return;
      const tu = (Array.isArray(conv.turnos) ? conv.turnos : []).find(x => x && String(x.id) === turnoId);
      // Un turno de la grilla cuenta si está asignada a ese turno (como al marcarlo).
      if (tu && tu.nombre && !Object.prototype.hasOwnProperty.call(post.asignaciones || {}, turnoId)) return;
      const fecha = tu ? String(tu.fecha || '') : (FECHA.test(turnoId) ? turnoId : '');
      if (!FECHA.test(fecha) || fecha < desde || fecha > hasta) return;
      if (!conCt(post, turnoId, fecha, tu)) out.push({ post, turnoId, fecha, conv });
    });
  });
  return out.sort((a, b) => a.fecha.localeCompare(b.fecha));
}
async function revisar(servicio, resend, convId, marco) {
  const t0 = Date.now(), hasta = hoyAR(), desde = [DESDE_PRESENTE, restarDias(hasta, DIAS_REVISION)].sort()[1];
  const filtro = convId ? `id=eq.${convId}` : `or=(area.ilike.ext*,area.ilike.fijo_*,area.in.(${FIJOS.join(',')}))`;
  const rc = await sbJson(servicio, `convocatorias?select=id,nombre,area,venue,turnos,fecha,remuneracion&${filtro}&limit=3000`);
  if (!rc.ok) return R500('No se pudieron leer los eventos');
  const convs = (rc.data || []).filter(c => (areaDe(c) === 'externos' || esFijoArena(c.area)) && fechasDeConv(c).some(f => f >= desde && f <= hasta));
  const salida = { ok: true, at: new Date().toISOString(), desde, hasta, eventos: convs.length, revisados: 0, enviados: 0, porGoogle: 0, ya: 0, quedan: 0, problemas: [] };
  if (!convs.length) return { status: 200, body: salida };
  const posts = [], cts = [];
  for (let i = 0; i < convs.length; i += 40) {
    const ids = convs.slice(i, i + 40).map(c => c.id).join(',');
    const [rp, rk] = await Promise.all([
      sbJson(servicio, `postulaciones?select=${COLS_POST}&conv_id=in.(${ids})&presentes=not.is.null&limit=10000`),
      sbJson(servicio, `contratos?select=id,estado,conv_id,postulacion_id,turno_id,persona_id,doc_nucleo,fecha_show,origen&conv_id=in.(${ids})&estado=neq.anulado&limit=20000`)
    ]);
    if (!rp.ok || !rk.ok) return R500('No se pudieron leer los presentes o los contratos');
    posts.push(...(rp.data || [])); cts.push(...(rk.data || []));
  }
  const lista = pendientesDeContrato(convs, posts, cts, desde, hasta);
  salida.revisados = lista.length;
  for (const x of lista) {
    if (Date.now() - t0 > LIMITE_MS) { salida.quedan++; continue; }
    let r;
    try { r = await procesarTurno(servicio, resend, x.post, x.turnoId, marco); } catch (err) { r = { status: 500, body: { error: String(err && err.message || err) } }; }
    const b = r.body || {};
    if (b.enviado) { salida.enviados++; await new Promise(z => setTimeout(z, 600)); }
    else if (b.porGoogle) salida.porGoogle++;
    else if (b.ok && b.ya) salida.ya++;
    else if (b.ok && b.personal_fijo) salida.fijos = (salida.fijos || 0) + 1;   // 30-dic: no lleva contrato
    else salida.problemas.push({ conv: x.conv.id, evento: String(x.conv.nombre || '').split(' — ')[0], post: x.post.id, nombre: x.post.nombre || '', fecha: x.fecha, turno: x.turnoId, error: b.error || 'error', detalle: b.detalle || '' });
  }
  return { status: 200, body: salida };
}
const R500 = error => ({ status: 500, body: { error } });
const esCron = req => {
  const secreto = process.env.CRON_SECRET || '';
  if (secreto) return String(req.headers['authorization'] || '') === 'Bearer ' + secreto;
  return /^vercel-cron/i.test(String(req.headers['user-agent'] || ''));
};

export default async function handler(req, res) {
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '', resend = process.env.RESEND_API_KEY || '';
  // El cron de Vercel (una vez por día): la revisión de todos los eventos.
  if (req.method === 'GET') {
    if (!esCron(req)) return res.status(405).json({ error: 'Método no permitido' });
    if (!servicio || !resend) return res.status(500).json({ error: 'Falta configurar en Vercel la clave de Supabase o la de Resend' });
    const r = await revisar(servicio, resend, null, { por: 'Revisión automática', desde: 'revision' });
    return res.status(r.status).json(r.body);
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST, GET'); return res.status(405).json({ error: 'Método no permitido' }); }
  if (!servicio || !resend) return res.status(500).json({ error: 'Falta configurar en Vercel la clave de Supabase o la de Resend' });
  let cuerpo;
  try { cuerpo = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (_) { return res.status(400).json({ error: 'El pedido no es JSON' }); }
  if (cuerpo.accion === 'turno') return contratoTurno(req, res, cuerpo, servicio, resend);
  // 11-dic: la página de confirmación avisa que alguien confirmó, para que el segundo mail (punto de encuentro y grupo
  // de WhatsApp) le salga en el momento. Sin sesión: no dice nada de nadie y sólo manda lo que igual saldría en la
  // próxima vuelta (a quien ya confirmó en ese evento y todavía no lo recibió). Ver api/_lib/datos-al-confirmar.js.
  if (cuerpo.accion === 'datos') {
    if (!UUID.test(String(cuerpo.conv || ''))) return res.status(400).json({ error: 'Datos inválidos' });
    try { const r = await pasadaDatos({ servicio, resend, convId: String(cuerpo.conv) }); return res.status(200).json({ ok: !!r.ok, enviados: r.enviados || 0, esperan_datos: r.esperan_datos || 0 }); }
    catch (_) { return res.status(200).json({ ok: false }); }
  }
  // 19-dic (Mercedes: «¿hay alguna manera de reenviar únicamente ese segundo mail en caso de que alguien no lo reciba?»):
  // desde el panel, el segundo mail (punto de encuentro y grupo) a las postulaciones elegidas, aunque ya lo hayan recibido.
  if (cuerpo.accion === 'reenviar_datos') {
    const quien = await quienLlama(req);
    if (!quien || !ROLES_PANEL.includes(quien.rol)) return res.status(401).json({ error: 'Hace falta la sesión del panel' });
    const lista = (Array.isArray(cuerpo.posts) ? cuerpo.posts : []).map(String).filter(x => UUID.test(x)).slice(0, 100);
    if (!lista.length) return res.status(400).json({ error: 'Datos inválidos' });
    try { const r = await pasadaDatos({ servicio, resend, postIds: lista, por: quienMarco(quien, cuerpo.por) + ' · reenvío' }); return res.status(200).json(r); }
    catch (e) { return res.status(500).json({ ok: false, error: String((e && e.message) || e).slice(0, 200) }); }
  }
  // La revisión desde el panel (todos los eventos o uno) o desde la app (sólo un evento que la cuenta tenga asignado).
  if (cuerpo.accion === 'revisar') {
    const quien = await quienLlama(req);
    if (!quien) return res.status(401).json({ error: 'Hace falta la sesión del panel' });
    const convId = UUID.test(String(cuerpo.conv || '')) ? String(cuerpo.conv) : null;
    const panel = ROLES_PANEL.includes(quien.rol);
    if (!panel && !(convId && await puedeTurno(servicio, quien, convId))) return res.status(403).json({ error: 'Ese evento no está asignado a esta cuenta' });
    const r = await revisar(servicio, resend, convId, { por: quienMarco(quien, cuerpo.por) + ' · revisión', desde: panel ? 'panel' : 'app' });
    return res.status(r.status).json(r.body);
  }
  // Lo de { c, v, r } (el contrato al confirmar) se sacó el 1-dic: todos los contratos salen por presente.
  return res.status(400).json({ error: 'Datos inválidos' });
}
