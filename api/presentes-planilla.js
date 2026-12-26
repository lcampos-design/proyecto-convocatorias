// Contratos por presente (Arena, 13-nov-2026).
//
// Pedido de los socios: el contrato se manda sólo a quien tiene el presente.
// Los presentes se toman en las planillas "SUPERVISORES dd/mm "SHOW"" de Google
// Sheets. Un script de la cuenta de convocatorias del Arena
// (apps-script/planilla-presentes.gs) las mira cada 5 minutos y manda acá,
// por cada planilla, la fecha, el show y cada fila (sector, CUIL, apellido,
// nombre y la marca de PRESENTES: "P", "A" o vacío).
//
// Con una "P": se busca a la persona en la nómina por CUIL (o DNI) y, si no
// tiene contrato de esa fecha, se le arma uno (la plantilla del panel, con el
// puesto y el monto del sector para ese mes) y se le manda el link para
// firmar. Uno por persona y por fecha.
// Con "A" o sin marca, si tenía contrato de esa fecha sin firmar: se anula (el
// link vence en ese momento). Si ya lo firmó, queda y el panel lo avisa.
// Todo lo que pasó con cada fila queda en planilla_presentes, para el panel.
//
// Los valores de una fecha (22-dic): un show puede pagar otro monto ese día (jornada extendida). Van aparte del
// tarifario del mes, en config.contratos_presentes_fechas["2026-12-22"].puestos, y valen sólo para los contratos de
// esa fecha (ver tarifaDe).
//
// Se puede llamar las veces que haga falta: lo que ya está hecho no se repite.
// Manda hasta MAX_ENVIOS mails por llamada (Resend admite 2 por segundo y la
// función tiene un tiempo máximo): el resto vuelve como "pendientes" y el
// script vuelve a llamar.
//
// Externos (19-nov): el mismo script manda también la hoja PRESENTES de las planillas "PRESENTISMO" de cada
// evento (las arma RR. HH.: una fila por persona, fecha y turno; P, A o E = extra que asistió, que vale como P),
// con area: 'externos', una llamada por fecha. Lo distinto (Thomas, 19-nov):
//  - el evento tiene que estar en el panel, como en el Arena: una convocatoria de Externos con esa fecha y con
//    alguna palabra del nombre en común (se crea desde el calendario de Externos en "Disponibilidad del mes");
//  - el puesto es el SECTOR / PUESTO de la fila y el monto, el TOTAL POR PERSONA de ese puesto en la "INFO RRHH"
//    del evento (hoja RECURSOS Y VALORES; el script la manda como "tarifas");
//  - el mail sale de convocatorias.externos y dice el lugar del evento;
//  - los contratos llevan origen 'planilla_externos' y las filas, area 'externos': no se cruzan con los del Arena
//    (una persona puede tener los dos el mismo día). Necesita contratos-presentes-externos.sql.
//
// Variables de entorno en Vercel (nunca en el código):
//   SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY (ya estaban) y PRESENTES_CLAVE
//   (la clave que lleva el script de la planilla; la misma en los dos lados).

import crypto from 'crypto';
import { TIPO_GOOGLE, esMicrosoft } from './_lib/correo-google.js';
import { armarMail as armarMailSBS, FIRMA_RRHH } from './_lib/mail-sbs.js';

export const config = { maxDuration: 60 };

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SITIO = 'https://convocatorias.show-bs.com';
const REMITENTE = 'convocatorias.arena@show-bs.com';
const REMITENTE_EXT = 'convocatorias.externos@show-bs.com';
const FIRMA_CONTRATO = 'firmas/firma-richard.png';
export const MAX_ENVIOS = 20;
const MAX_FILAS = 600;

// ── El monto en letras (lo mismo que el panel: admin.html, numeroALetras) ──
const U = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez',
  'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte',
  'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const D = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const C = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];
function hastaMil(n, apocope) {
  if (!n) return '';
  if (n === 100) return 'cien';
  const c = Math.floor(n / 100), r = n % 100;
  let t = c ? C[c] : '';
  if (r) {
    if (t) t += ' ';
    if (r < 30) t += (apocope && r === 1) ? 'un' : (apocope && r === 21) ? 'veintiún' : U[r];
    else { const d = Math.floor(r / 10), u = r % 10; t += D[d]; if (u) t += ' y ' + ((apocope && u === 1) ? 'un' : U[u]); }
  }
  return t;
}
function enteroALetras(n) {
  if (!n) return 'cero';
  const millones = Math.floor(n / 1000000), miles = Math.floor((n % 1000000) / 1000), resto = n % 1000, partes = [];
  if (millones) partes.push(millones === 1 ? 'un millón' : hastaMil(millones, true) + ' millones');
  if (miles) partes.push(miles === 1 ? 'mil' : hastaMil(miles, true) + ' mil');
  if (resto) partes.push(hastaMil(resto, false));
  return partes.join(' ');
}
export function numeroALetras(n) {
  const num = Math.abs(Number(n) || 0), entero = Math.floor(num), centavos = Math.round((num - entero) * 100);
  let t = enteroALetras(entero);
  if (centavos) t += ' con ' + hastaMil(centavos, true) + (centavos === 1 ? ' centavo' : ' centavos');
  return t;
}
// Mismo formato que el panel (5-dic): punto de miles y coma con dos decimales sólo si hay centavos (48.200 · 70.000,53).
export function montoFormateado(n) { n = Number(n) || 0; const cent = Math.round(Math.abs(n) * 100) % 100 !== 0; return n.toLocaleString('es-AR', { minimumFractionDigits: cent ? 2 : 0, maximumFractionDigits: 2 }); }
// "33560", "33.560", "$33.560,00" → 33560 (como montoANumero del panel).
export function montoANumero(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  // Miles con punto, espacio o coma ("75.000", "75 000", "75,000") y, si hay, centavos con coma ("75.000,50"). Una coma
  // con tres cifras detrás es de miles (5-dic: "$75,000" daba 75 y el contrato salió por $75,00).
  const m = String(v == null ? '' : v).match(/\d{1,3}(?:[.,\s]\d{3})+(?:,\d{1,2})?(?!\d)|\d+(?:[.,]\d{1,2})?(?!\d)|\d+/);
  if (!m) return 0;
  let t = m[0], dec = '';
  const md = t.match(/,(\d{1,2})$/);
  if (md && /[.,\s]\d{3}/.test(t.slice(0, -md[0].length))) { dec = md[1]; t = t.slice(0, -md[0].length); }
  t = /^\d{1,3}(?:[.,\s]\d{3})+$/.test(t) ? t.replace(/[.,\s]/g, '') : t.replace(',', '.');
  const n = Number(t + (dec ? '.' + dec : ''));
  return Number.isFinite(n) ? n : 0;
}

// ── Fechas como las escribe el contrato: "23 DE NOVIEMBRE" ──
export function fechaLarga(iso) {
  const [a, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d, 12)).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', timeZone: 'UTC' }).toUpperCase();
}
// Hoy en Buenos Aires, AAAA-MM-DD.
export function hoyAR(ahora) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora || new Date()); }
// La «P» que ya estaba puesta antes del día del show (20-dic): la planilla de cada show se arma copiando la del anterior,
// que trae las «P» de todos, y alguna puede quedar sin borrar. Queda anotada con este resultado y no manda el contrato
// hasta que la borren y la vuelvan a poner (ver anotarAntesDelShow y el recorrido de las filas).
export const ANTES_DEL_SHOW = 'antes_del_show';
export const DETALLE_ANTES = 'La «P» ya estaba puesta antes del día del show (la planilla se copió de otra): borrala y, si vino, volvé a ponerla unos minutos después';
// 23-dic: la «P» que traía una planilla cuando su fecha ya tenía otra (la copia de un show a medio renombrar; ver el
// handler). No la suelta la hora del día: sólo borrarla y volver a ponerla en esta planilla.
export const DETALLE_OTRA = 'La «P» ya venía puesta y esta fecha tiene otra planilla (¿es una copia?): borrala y, si vino, volvé a ponerla unos minutos después';
// 24-dic (revisión): la que traía en su primera lectura una planilla que trae «P» de otro show, sin otra planilla en la
// fecha (la armada el mismo día copiando la del show anterior: también las «P» del día que ya estaban puestas).
export const DETALLE_TRAIDA = 'La «P» ya estaba puesta la primera vez que se leyó esta planilla, que trae «P» copiadas de otro show: borrala y, si vino, volvé a ponerla unos minutos después';
// 24-dic (revisión): en una planilla con lista, la «P» de una fila que la trajo puesta después de la primera lectura (le
// cambiaron la persona o el CUIL y la «P» quedó): su HORARIO es de antes de esa lectura o, sin la hora, la plataforma
// nunca vio esa fila sin la «P».
export const DETALLE_NUEVA = 'La «P» ya estaba puesta cuando esta persona apareció en la planilla (se cambió la persona o el CUIL de una fila que tenía la «P»): borrala y, si vino, volvé a ponerla unos minutos después';
// 24-dic (revisión): la «P» puesta después de la primera lectura en una planilla que se empezó a leer después del día de su
// show, cuando la fecha ya tenía otra (R1 del handler): la copia de un show que ya fue, todavía con su nombre, en la que
// marcan las «P» del show siguiente.
export const DETALLE_TARDE = 'La «P» se puso en una planilla que se empezó a leer después del show, y esta fecha tiene otra planilla (¿es una copia?): borrala y, si vino, volvé a ponerla unos minutos después';
// La lista de una planilla (R2 del handler), en el detalle de su marca: «traidas:2011…,2722…» y, desde el 24-dic, además
// «|vistas:…|nuevas:…|soltadas:…|desde:AAAA-MM-DD hh:mm:ss» (ver listaDe y textoLista).
export const traidasDe = detalle => { const m = String(detalle || '').match(/^traidas:([\d,]*)(?:\|.*)?$/); return m ? m[1].split(',').filter(Boolean) : []; };
// La lista entera: traidas (las «P» de la primera lectura, retenidas), vistas (los CUIL que vio sin la «P» en la primera
// lectura o, después, nuevos y sin la «P»), nuevas (las retenidas después, por no estar en la lista), soltadas (las
// retenidas que después llegaron sin la «P»: el baile) y desde (la hora de la primera lectura, con 2 minutos de margen).
// completa: si trae todo eso (la de antes del 24-dic, sólo las traidas). null si no es una lista.
export function listaDe(detalle) {
  const s = String(detalle || '');
  if (!/^traidas:[\d,]*(?:\|[a-z]+:[^|]*)*$/.test(s)) return null;
  const partes = Object.fromEntries(s.split('|').map(p => [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 1)]));
  const cuils = k => new Set(String(partes[k] || '').split(',').filter(c => /^\d+$/.test(c)));
  const desde = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(partes.desde || '') ? partes.desde : '';
  return { traidas: cuils('traidas'), vistas: cuils('vistas'), nuevas: cuils('nuevas'), soltadas: cuils('soltadas'), desde, completa: !!desde && 'vistas' in partes };
}
export function textoLista(l) {
  const j = s => [...s].join(',');
  return 'traidas:' + j(l.traidas) + (l.completa ? '|vistas:' + j(l.vistas) + '|nuevas:' + j(l.nuevas) + '|soltadas:' + j(l.soltadas) + '|desde:' + l.desde : '');
}
// Ahora en Buenos Aires, «AAAA-MM-DD hh:mm:ss» (como momentoDeHorario).
export function momentoAR(ahora) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(ahora || new Date()).map(x => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute + ':' + p.second;
}
// El momento que dice el HORARIO («19/12/2026 18:11:50», «2026-12-19 18:11», con «p. m.» si lo tiene), «AAAA-MM-DD
// hh:mm:ss»; '' si no dice la hora o no se entiende.
export function momentoDeHorario(v) {
  const s = String(v == null ? '' : v).trim(), dia = fechaDeHorario(s);
  const m = dia && s.match(/^\S+\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:([ap])\.?\s*m\.?)?$/i);
  if (!m || Number(m[2]) > 59 || Number(m[3] || 0) > 59) return '';
  let h = Number(m[1]);
  if (m[4]) { if (h < 1 || h > 12) return ''; h = h % 12 + (/p/i.test(m[4]) ? 12 : 0); } else if (h > 23) return '';
  return dia + ' ' + String(h).padStart(2, '0') + ':' + m[2] + ':' + (m[3] || '00');
}
// La planilla que arma Google al duplicar otra («Copia de SUPERVISORES 19/12 …») y que todavía no renombraron.
export function esCopia(nombre) { return /^\s*(copia\s+de|copy\s+of)\s/i.test(String(nombre || '')); }
// 21-dic (Thomas: «hay días que se hacen antes o el mismo día… las P de un show tienen que ser del mismo día: si las
// hizo ayer, no pueden salir los contratos del show de hoy»). Faltaba la planilla armada el mismo día del show copiando
// una ya cerrada: llega con las «P» del show anterior y, como el show es hoy, salían. Para los shows desde
// REGLA_DEL_DIA.desde (el de esta noche queda como estaba):
//  · la hora de la «P» (la columna HORARIO, que la planilla llena sola al marcarla: «19/12/2026 18:11:50»), si el script
//    la manda: de un día anterior al del show, esa «P» es de otro show y no vale; del día del show o posterior, vale,
//    aunque hubiera quedado anotada. Para que ninguna quede trabada si el HORARIO no se actualiza al volver a marcarla:
//    si la plataforma ya vio esa fila de la planilla sin la «P», la «P» es nueva y vale, diga lo que diga su hora;
//  · sin esa hora: la primera vez que se lee una planilla el mismo día de su show, las «P» que ya trae no valen (nadie
//    las marcó desde que la plataforma la conoce) y quedan anotadas, igual que las de la víspera.
// Para saber si una planilla ya se leyó de esa fecha queda una fila aparte en planilla_presentes (área AREA_ARCHIVOS, sin
// marca: el panel y los informes no la miran), además de las filas que la planilla ya escribió. Mientras se lee por
// primera vez dice «leyendo» y recién cuando quedó todo guardado, «visto»: si algo se corta, la próxima sigue siendo la
// primera. Si esa fila no se puede guardar, no se retiene nada (como antes).
export const REGLA_DEL_DIA = { desde: '2026-12-22' };
export const AREA_ARCHIVOS = 'archivo';
export const claveArchivo = id => 'archivo:' + String(id || '').slice(0, 120);
export const DETALLE_EXT_FUTURO = 'Ese día todavía no llegó: el contrato sale ese día, si la «P» sigue puesta';
// El día (AAAA-MM-DD) que dice el HORARIO de la fila: «19/12/2026 18:11:50», «19/12/26» o «2026-12-19 18:11». '' si no
// hay o no se entiende (sin el año no se adivina).
export function fechaDeHorario(v) {
  const s = String(v == null ? '' : v).trim();
  const iso = (a, m, d) => { a = Number(a); m = Number(m); d = Number(d); return a >= 2000 && a <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? a + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0') : ''; };
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/);
  if (m) return iso(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4}|\d{2})(?!\d)/);
  return m ? iso(m[3].length === 2 ? '20' + m[3] : m[3], m[2], m[1]) : '';
}
// Cómo queda registrada una fila que la planilla trajo sin la «P» (sin marca o con «A», o con el contrato anulado por eso).
export const SIN_LA_P = ['ausente', 'anulado', 'firmado_ausente'];
// ¿La plataforma ya vio esa fila de esta planilla sin la «P»? (lo que quedó registrado de ella: { resultado, archivo_id }).
export function vistaSinP(registrada, archivo, primeraVez) {
  const x = registrada || {};
  return !primeraVez && SIN_LA_P.includes(x.resultado) && (!archivo || !x.archivo_id || x.archivo_id === archivo);
}
// Por qué no vale todavía esa «P» sin contrato ('' si vale). Sin efectos. regla: si corre la regla del día para ese show;
// anotada: quedó anotada antes del show; primeraVez: es la primera lectura de la planilla, el mismo día del show;
// sinP: la plataforma ya vio esa fila sin la «P» (vistaSinP, o la soltó el baile en una planilla con lista); traida: el
// detalle si la traía en su primera lectura (R2 del handler), que no la suelta ni la hora del día (con DETALLE_TRAIDA,
// la de otro día dice igual de qué día es); nueva: en una planilla con lista, la fila la trajo puesta después de la
// primera lectura (true: DETALLE_NUEVA; o el detalle, como DETALLE_TARDE).
export function motivoRetenida({ horario, fecha, anotada, primeraVez, regla, sinP, traida, nueva }) {
  if (traida === DETALLE_OTRA) return traida;
  if (!regla) return anotada ? DETALLE_ANTES : (traida || '');
  const fh = fechaDeHorario(horario), otra = traida || (nueva ? (nueva === true ? DETALLE_NUEVA : String(nueva)) : '');
  if (fh && fh >= fecha) return otra;
  if (fh) return sinP ? otra : 'La «P» es del ' + Number(fh.slice(8, 10)) + '/' + Number(fh.slice(5, 7)) + ' (lo dice su HORARIO), no de este show: borrala y, si vino, volvé a ponerla unos minutos después';
  return traida || (anotada || primeraVez ? DETALLE_ANTES : otra);
}
function hoyLarga() { return new Date().toLocaleDateString('es-AR', { day: 'numeric', month: 'long', timeZone: 'America/Argentina/Buenos_Aires' }).toUpperCase(); }
// "23 de noviembre" (para el mail).
function fechaMail(iso) { const [a, m, d] = String(iso).split('-').map(Number); return new Date(Date.UTC(a, m - 1, d, 12)).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); }

// La clave de un sector o un puesto: sin tildes, espacios ni signos ("Corta tickets" = "CORTATICKETS").
export function claveSector(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
const buscarClave = (obj, k) => { const hit = Object.keys(obj || {}).find(x => claveSector(x) === k); return hit === undefined ? undefined : obj[hit]; };
// Qué puesto lleva una fila (config.contratos_presentes):
//  1) un rol conocido en OBSERVACIÓN ("Firmas": el primero del P.Point) o en la primera columna
//     ("Coordinador", dentro del bloque de supervisores);
//  2) si no, el del bloque (Supervisores, P.Point = Recepciones premium, Firmas, Cargas…);
//  3) si el bloque no figura, el de siempre (Orientador).
export function puestoDe(cfg, sector, rol, obs) {
  const roles = (cfg && cfg.roles) || {};
  const candidatos = [obs, rol].flatMap(t => [t].concat(String(t || '').split(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+/)));
  for (const c of candidatos) { const r = c && buscarClave(roles, claveSector(c)); if (r) return String(r); }
  const s = buscarClave(cfg && cfg.sectores, claveSector(sector));
  return String(s || (cfg && cfg.porDefecto) || '').trim();
}
// El monto y el puesto de una fila en un mes: el puesto según el sector y el monto de ese puesto
// en ese mes (config.contratos_presentes.meses["2026-11"].puestos).
// 22-dic (el show de Disney salió con los valores de 6 horas y era jornada extendida; para rehacer los contratos se
// cambió el tarifario del mes y se volvió a dejar como estaba, con contratos saliendo en el medio): una fecha puede
// tener sus propios valores, que valen sólo para los contratos de ese día. Van en otra clave de config
// (contratos_presentes_fechas: { "2026-12-22": { puestos: { "Orientador": 58880, … } } }) para que guardar los montos
// del mes desde el panel no los pise. El puesto que no figura en la fecha lleva el del mes.
export function tarifaDe(cfg, fecha, sector, rol, obs, fechas) {
  const mes = cfg && cfg.meses && cfg.meses[String(fecha).slice(0, 7)];
  const puesto = puestoDe(cfg, sector, rol, obs);
  if (!puesto) return null;
  const dia = fechas && typeof fechas === 'object' ? fechas[String(fecha)] : null;
  const propio = montoANumero(buscarClave(dia && typeof dia === 'object' ? dia.puestos : null, claveSector(puesto)));
  if (propio > 0) return { monto: propio, puesto, deLaFecha: true };
  if (!mes) return null;
  const monto = montoANumero(buscarClave(mes.puestos, claveSector(puesto)));
  return monto > 0 ? { monto, puesto } : null;
}
function tituloSector(s) { return String(s || '').toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()); }
// El texto del contrato: la plantilla del panel con los datos puestos (como buildTextoContrato).
export function armarTexto(plantilla, d) {
  return String(plantilla).replace(/\r\n?/g, '\n').trim().replace(/\{\{(\w+)\}\}/g, (_, k) => (d[k] != null ? d[k] : ''));
}

// ── El mail ──
// lugar: el de Externos ("Centro de Convenciones…"); sin pasarlo, el Arena. Vacío: no dice dónde.
export function armarMail({ nombre, fecha, show, link, lugar }) {
  const pila = String(nombre || '').trim().split(/\s+/)[0] || '';
  const hola = pila ? 'Hola, ' + pila.charAt(0).toUpperCase() + pila.slice(1).toLowerCase() : 'Hola';
  const cuando = fechaMail(fecha), que = show ? ' (' + show + ')' : '';
  const enLugar = lugar === undefined ? ' en el Movistar Arena' : String(lugar || '').trim() ? ' en ' + String(lugar).trim() : '';
  // Empieza con "Contrato ·", como dice la guía para firmar desde el celular (Mer, 13-nov).
  const subject = `Contrato · ${show ? show + ' · ' : ''}${fechaLarga(fecha).toLowerCase()}`;
  const text = `${hola}:\n\nGracias por trabajar con nosotros el ${cuando}${que}${enLugar}.\n\nPara firmar tu contrato de esa fecha, entrá a este link:\n${link}\n\nEl link vence en 7 días. Cualquier duda, respondé este mail.\n\nSaludos,\nShow Business Solutions`;
  const html = mailContrato({ hola, parrafos: [`Gracias por trabajar con nosotros el ${cuando}${que}${enLugar}.`, 'Para firmar tu contrato de esa fecha, tocá el botón:'], link });
  return { subject, text, html };
}
// El HTML de los mails del contrato, con el diseño de todos los mails (api/_lib/mail-sbs.js): el botón, el link
// para copiar, cuándo vence, la firma de la Gerencia de RR. HH. y el pie con Instagram.
export function mailContrato({ titulo, hola, parrafos, link, boton, pie }) {
  return armarMailSBS({ kicker: 'Contratos', titulo: titulo || 'Tu contrato', hola, parrafos, boton: boton || 'Firmar mi contrato', link, copiar: true,
    pie: pie || 'El link vence en 7 días. Cualquier duda, respondé este mail.', firma: FIRMA_RRHH, instagram: true }).html;
}

// El mail del contrato por todo un período (Externos, contrato al confirmar: api/contrato-al-confirmar.js), del
// primero al último día, con el puesto. Mismo diseño que el de un día. Desde el 7-dic también el del pago por el total
// del período (sale con la primera P), con intro "Gracias por trabajar con nosotros.".
export function armarMailPeriodo({ nombre, desde, hasta, show, puesto, link, lugar, intro }) {
  const pila = String(nombre || '').trim().split(/\s+/)[0] || '';
  const hola = pila ? 'Hola, ' + pila.charAt(0).toUpperCase() + pila.slice(1).toLowerCase() : 'Hola';
  const unDia = !hasta || hasta === desde;
  const cuando = !desde ? '' : unDia ? 'el ' + fechaMail(desde) : 'del ' + fechaMail(desde) + ' al ' + fechaMail(hasta);
  const como = String(puesto || '').trim() ? ' como ' + String(puesto).trim() : '';
  const que = show ? ' en ' + show : '', donde = String(lugar || '').trim() ? ' (' + String(lugar).trim() + ')' : '';
  const rango = !desde ? '' : unDia ? fechaLarga(desde).toLowerCase() : fechaLarga(desde).toLowerCase() + ' al ' + fechaLarga(hasta).toLowerCase();
  const sub = [show, rango].filter(Boolean).join(' · '), subject = sub ? 'Contrato · ' + sub : 'Contrato de trabajo';
  const frase = `${String(intro || 'Gracias por confirmar.').trim()} Ya está tu contrato${como}${que}${donde}${cuando ? ', ' + cuando : ''}.`;
  const text = `${hola}:\n\n${frase}\n\nPara firmarlo, entrá a este link:\n${link}\n\nEl link vence en 7 días. Cualquier duda, respondé este mail.\n\nSaludos,\nShow Business Solutions`;
  const html = mailContrato({ hola, parrafos: [frase, 'Para firmarlo, tocá el botón:'], link });
  return { subject, text, html };
}

// ── La fila que manda la planilla ──
// La marca: "P" (presente), "A" (ausente) o vacío. Una misma persona en dos sectores: gana la "P".
export function normalizarFilas(filas) {
  const por = new Map();
  (Array.isArray(filas) ? filas : []).slice(0, MAX_FILAS).forEach(f => {
    const cuil = String((f && f.cuil) || '').replace(/\D/g, '');
    if (cuil.length < 7) return;
    // Sólo "P"/"Presente" y "A"/"Ausente" (lo demás, sin marca: "Pendiente" no es presente).
    const w = String((f && f.marca) || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim().split(/[^A-Z]+/)[0] || '';
    const marca = w === 'P' || w === 'PRESENTE' ? 'P' : w === 'A' || w === 'AUSENTE' ? 'A' : '';
    const fila = { cuil, marca, sector: String(f.sector || '').trim().slice(0, 40), rol: String(f.rol || '').trim().slice(0, 40), obs: String(f.obs || '').trim().slice(0, 80), apellido: String(f.apellido || '').trim().slice(0, 80), nombre: String(f.nombre || '').trim().slice(0, 80) };
    // De la disponibilidad del mes (lo agrega el script): el mail y el CUIL o DNI que dejó ahí la persona.
    const mail = String(f.mail || '').trim().toLowerCase().slice(0, 120), doc = String(f.doc || '').replace(/\D/g, '');
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) fila.mail = mail;
    // El script la manda con "espera" si la P es de hace menos de 30 minutos: el contrato sale después.
    if (f.espera === true) fila.espera = true;
    // La hora de la «P» (la columna HORARIO), tal cual la escribe la planilla.
    const horario = String(f.horario == null ? '' : f.horario).trim().slice(0, 40);
    if (marca === 'P' && horario) fila.horario = horario;
    if (doc.length >= 7 && doc.length <= 11 && doc !== cuil) fila.doc = doc;
    // El CUIL del alta de ARCA de esa persona (lo busca el script en la planilla de altas, por el nombre y parecido al de la planilla).
    const alta = String(f.alta || '').replace(/\D/g, '');
    if (cuilValido(alta) && alta !== cuil) fila.alta = alta;
    const antes = por.get(cuil);
    if (!antes || (marca === 'P' && antes.marca !== 'P') || (marca && !antes.marca)) por.set(cuil, fila);
  });
  return [...por.values()];
}
// El show del panel de esa fecha (del Arena): el que más se parece por nombre; si no, el del Centro de Control.
export function elegirShow(convs, show) {
  const n = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const buscado = n(show), palabras = buscado.split(' ').filter(w => w.length > 2);
  const puntos = c => { const t = n(c.nombre); return (buscado && t.includes(buscado) ? 10 : 0) + palabras.filter(w => t.includes(w)).length + (c.centro_control ? 0.5 : 0); };
  return (convs || []).slice().sort((a, b) => puntos(b) - puntos(a))[0] || null;
}
// ── Externos (19-nov) ── (sinTildes está más abajo; las funciones se usan después de cargado el módulo)
// Palabras que no sirven para reconocer un evento (están en muchos nombres).
const GENERICAS_EXT = new Set(('fiesta show shows evento eventos festival masivo privado servicio presentismo presentes info rrhh base '
  + 'del de la las los el en al con por para fin ano anio sbs contratos acreditacion acreditaciones capacitacion tentativo borrador '
  + 'enero febrero marzo abril mayo junio julio agosto septiembre setiembre octubre noviembre diciembre disponibilidad').split(' '));
function palabrasEvento(s) { return sinTildes(s).split(/[^a-z0-9]+/).filter(w => w.length > 2 && !/^\d+$/.test(w) && !GENERICAS_EXT.has(w)); }
// La convocatoria de Externos de esa fecha para el evento de la planilla: la que comparte más palabras del nombre
// ("CAD Gelatina" ↔ "CAD Gelatina @CEC"). Sin ninguna en común, ninguna: no se ata a otro evento del mismo día (por
// ejemplo, a la disponibilidad del mes, que tiene todas las fechas).
export function elegirEvento(convs, nombres) {
  const buscadas = [...new Set((nombres || []).flatMap(palabrasEvento))];
  if (!buscadas.length) return null;
  const parecida = (a, b) => a === b || (a.length >= 5 && b.length >= 5 && (a.startsWith(b) || b.startsWith(a)));
  const puntos = c => { const t = palabrasEvento(c.nombre); return buscadas.filter(w => t.some(x => parecida(w, x))).length; };
  const l = (convs || []).map(c => ({ c, p: puntos(c) })).filter(x => x.p > 0).sort((a, b) => b.p - a.p);
  return l.length ? l[0].c : null;
}
// La raíz de un puesto, para aparear el SECTOR / PUESTO de la fila con el PUESTO de la INFO RRHH: la primera palabra,
// sin tildes, sin "/a" ni lo que va entre paréntesis, sin plural ni género ("SUPERVISORES" = "Supervisor/a" = "supervisora").
export function raizPuesto(s) {
  const w = sinTildes(s).replace(/\/\s*[a-z]{1,2}\b/g, ' ').replace(/\(.*?\)/g, ' ').split(/[^a-z]+/).filter(x => x.length > 1)[0] || '';
  return w.replace(/(es|as|os|s)$/, '').replace(/[ao]$/, '');
}
// Sin la cantidad que a veces trae el título del bloque ("Orientadores · 40", "Supervisores (4)").
export function tituloPuesto(s) {
  const t = String(s || '').trim().replace(/\s*[·•|:]\s*\d+\s*$/, '').replace(/\s*\(\s*\d+\s*\)\s*$/, '').replace(/\s+/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}
// El puesto (el de la fila) y el monto (el TOTAL POR PERSONA de ese puesto en la INFO RRHH) de una fila de Externos.
export function tarifaExterna(tarifas, sector) {
  const r = raizPuesto(sector);
  if (!r || /^(backup|reserva|suplente)/.test(r)) return null;
  const t = (tarifas || []).find(x => { const k = raizPuesto(x && x.puesto); return k && (k === r || (k.length >= 5 && r.length >= 5 && (k.startsWith(r) || r.startsWith(k)))); });
  const monto = t ? montoANumero(t.monto) : 0;
  return monto > 0 ? { monto, puesto: tituloPuesto(sector) } : null;
}
function sinMontoExterno(ctx, sector) {
  if (/backup|reserva|suplente/i.test(sector || '')) return 'La fila dice "' + sector + '": poné en SECTOR / PUESTO el puesto que cubrió';
  if (!raizPuesto(sector)) return 'Falta el puesto en SECTOR / PUESTO';
  if (!(ctx.tarifas || []).length) return 'No encontré los montos en la INFO RRHH del evento (hoja RECURSOS Y VALORES, con PUESTO y TOTAL POR PERSONA, en la misma carpeta)';
  return 'Falta el monto de "' + sector + '" en la INFO RRHH (hoja RECURSOS Y VALORES; hay: ' + ctx.tarifas.map(t => t.puesto).join(', ') + ')';
}

// Qué hacer con una fila: lo decide sin tocar nada (se prueba aparte).
// El DNI de 8 números que lleva adentro un CUIL (o el DNI suelto). Con 10 números no se sabe.
export function nucleoDe(doc) { const d = String(doc || '').replace(/\D/g, ''); return d.length === 11 ? d.slice(2, 10) : d.length >= 7 && d.length <= 8 ? d.padStart(8, '0') : ''; }
const sinTildes = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// De lo que encontró la base para un CUIL de la planilla, a quién se le manda: el de la nómina con
// el mismo CUIL; si no, el de la nómina con el mismo DNI o, con un CUIL de 10 números, de las dos
// maneras posibles, sólo si el apellido de la planilla coincide (un CUIL mal tipeado puede dar el DNI de otro). Si no está en la nómina, lo mismo
// en las inscripciones. Si quedan dos personas distintas, es dudoso (no se manda).
export function elegirPersona(cands, fila) {
  const palabras = sinTildes(fila.apellido).split(/[^a-zñ]+/).filter(w => w.length >= 3);
  const apellidoOk = c => palabras.length > 0 && palabras.some(w => sinTildes(c.nombre).includes(w));
  for (const fuente of ['nomina', 'inscripcion']) {
    const deFuente = (cands || []).filter(c => c.fuente === fuente);
    const exactos = deFuente.filter(c => c.como === 'exacto');
    // Por el DNI solo (o un CUIL de 10 números), también el apellido: un CUIL mal tipeado puede dar el DNI de otro.
    const otros = deFuente.filter(c => (c.como === 'dni' || c.como === 'aproximado') && apellidoOk(c));
    for (const l of [exactos, otros]) {
      if (!l.length) continue;
      const nucleos = new Set(l.map(c => c.nucleo));
      if (nucleos.size > 1) return { ambigua: true, nombre: l[0].nombre };
      return l.slice().sort((a, b) => (b.email ? 1 : 0) - (a.email ? 1 : 0))[0];
    }
    if (deFuente.length && !exactos.length && !otros.length && fuente === 'nomina') { const ins = (cands || []).some(c => c.fuente === 'inscripcion'); if (!ins) return { distinta: true }; }
  }
  return null;
}
// ── Por el nombre, cuando el CUIL de la planilla no lleva a nadie (a veces está mal escrito) ──
// Las palabras de un nombre, sin tildes ni signos ("Díaz Cabrera" → ["diaz", "cabrera"]).
export function palabrasDe(s) { return sinTildes(s).replace(/ñ/g, 'n').split(/[^a-z]+/).filter(w => w.length >= 2); }
// El pedazo de apellido para buscar en la base (la palabra más larga, con las vocales y la ene
// como comodín: así "Diaz" encuentra "Díaz" y "Munoz" encuentra "Muñoz").
export function patronApellido(apellido) {
  const w = palabrasDe(apellido).sort((a, b) => b.length - a.length)[0] || '';
  return w.length >= 3 ? w.replace(/[aeioun]/g, '_') : '';
}
// La persona con ese apellido y ese nombre: todas las palabras del apellido y la primera del
// nombre tienen que estar en su nombre. Primero en la nómina y, si no, en las inscripciones; sólo
// si hay una sola (con dos personas con el mismo nombre no se manda) y con documento.
// Un CUIL con el dígito verificador bien (no está mal tipeado). El de 10 al final (que ARCA corrige con el 23) no
// se puede saber: cuenta como no válido.
export function cuilValido(cuil) {
  const d = String(cuil || '').replace(/\D/g, '');
  if (d.length !== 11) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((t, p, i) => t + p * Number(d[i]), 0), r = 11 - (suma % 11);
  return (r === 11 ? 0 : r) === Number(d[10]);
}
// Los CUIL de la planilla para corregir (Thomas, 14-nov: "generalmente las planillas de supervisores tienen
// errores en números de DNI/CUIL"): cuando se encontró a la persona con otro CUIL válido (por el nombre, el
// DNI de la disponibilidad o el alta de ARCA), el del sistema, para que el script lo marque en la misma
// planilla y los supervisores lo corrijan. No cambia nada acá: el contrato sale igual con el del sistema.
// Con ctx: si esa fila ya tiene un contrato de esta fecha con otro documento que el de la persona de ahora
// ("doc_distinto": dos documentos en juego, lo decide una persona), no se marca nada: el del sistema podría
// ser el equivocado (13-nov: Amparo, el bueno era el del contrato firmado, con el CUIL del alta de ARCA).
export function cuilesACorregir(filas, personas, ctx) {
  const out = [];
  for (const f of filas) {
    const p = personas.get(f.cuil);
    if (!p || p.ambigua || p.distinta) continue;
    if (ctx) { const c = contratoDe(f, p, ctx); if (c && c.doc_nucleo && p.nucleo && c.doc_nucleo !== p.nucleo) continue; }
    const bueno = String(p.cuit || '').replace(/\D/g, '');
    if (!cuilValido(bueno) || bueno === f.cuil) continue;
    const motivo = f.cuil.length < 11 ? 'le faltan números' : f.cuil.length > 11 ? 'tiene números de más'
      : !cuilValido(f.cuil) ? 'está mal escrito (no da el dígito verificador)' : 'no coincide con el de esta persona en el sistema';
    out.push({ cuil: f.cuil, correcto: bueno.slice(0, 2) + '-' + bueno.slice(2, 10) + '-' + bueno.slice(10), motivo });
  }
  return out;
}
// ¿El documento de la ficha se parece al de la planilla? Un número de menos o de más, dos distintos (o dos al revés),
// otro prefijo o dígito verificador, o el DNI solo. Si no se parece en nada, es otra persona aunque se llame igual
// (1-dic: "Díaz Díaz" con el CUIL incompleto le mandó el contrato a "Ruiz Díaz", que tiene otro CUIL).
export function docParecido(a, b) {
  a = String(a || '').replace(/\D/g, ''); b = String(b || '').replace(/\D/g, '');
  if (!a || !b) return false;
  if (a === b) return true;
  const na = nucleoDe(a), nb = nucleoDe(b);
  if (na && nb && na === nb) return true;
  if (a.length === b.length) { let dif = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) dif++; if (dif <= 2) return true; }
  if (Math.abs(a.length - b.length) === 1) { const [l, s] = a.length > b.length ? [a, b] : [b, a]; for (let i = 0; i < l.length; i++) if (l.slice(0, i) + l.slice(i + 1) === s) return true; }
  return false;
}
export function elegirPorNombre(cands, fila) {
  const ap = palabrasDe(fila.apellido), nom = palabrasDe(fila.nombre)[0];
  if (!ap.length || !nom) return null;
  // Con un CUIL válido en la planilla, quien tenga otro DNI es otra persona con el mismo nombre (13-nov: un
  // contrato le llegó a una homónima de la nómina): por el nombre sólo se busca si el CUIL está mal escrito.
  const nPlanilla = cuilValido(fila.cuil) ? nucleoDe(fila.cuil) : '';
  // Cada palabra del apellido tiene que estar las veces que aparece ("Díaz Díaz" no es "Ruiz Díaz"), y el primer nombre.
  const cuenta = ws => ws.reduce((m, w) => m.set(w, (m.get(w) || 0) + 1), new Map());
  const coincide = c => { const t = cuenta(palabrasDe(c.nombre)); return [...cuenta(ap)].every(([w, n]) => (t.get(w) || 0) >= n) && t.has(nom); };
  for (const fuente of ['nomina', 'inscripcion']) {
    const l = (cands || []).filter(c => c.fuente === fuente && c.nucleo && coincide(c) && (!nPlanilla || c.nucleo === nPlanilla) && docParecido(fila.cuil, c.cuit || c.nucleo));
    if (!l.length) continue;
    if (new Set(l.map(c => c.nucleo)).size > 1) return { ambigua: true, nombre: l[0].nombre, porNombre: true };
    return Object.assign({}, l.slice().sort((a, b) => (b.email ? 1 : 0) - (a.email ? 1 : 0))[0], { como: 'nombre' });
  }
  return null;
}
// Lo que trae la base (personas y solicitudes) como candidatos, con el DNI y el mail de la inscripción.
export function candidatosPorNombre(personas, solicitudes) {
  const doc = c => String(c || '').replace(/\D/g, '');
  const ins = (solicitudes || []).map(s => ({ fuente: 'inscripcion', id: null, nombre: s.nombre, email: String(s.email || '').trim() || null, cuit: doc(s.cuit), nucleo: nucleoDe(s.cuit) }));
  const mailIns = n => (ins.find(s => s.nucleo === n && s.email) || {}).email || null;
  const per = (personas || []).map(p => ({ fuente: 'nomina', id: p.id, nombre: p.nombre, cuit: doc(p.cuit), nucleo: nucleoDe(p.cuit), email: String(p.email || '').trim() || null }))
    .map(p => Object.assign(p, { email: p.email || mailIns(p.nucleo) }));
  const enNomina = new Set(per.map(p => p.nucleo));
  return per.concat(ins.filter(s => !enNomina.has(s.nucleo)));
}
// ── El mail de la disponibilidad (lo agrega el script de la planilla: fila.mail y fila.doc) ──
// A quien la base encontró pero sin mail: el de la disponibilidad, si el documento que dejó ahí es
// el mismo. A quien la base no encontró: el contrato con los datos de la planilla y ese mail, si con
// ese documento no hay nadie en la base (si hay alguien y no se lo eligió es porque no coincide
// el apellido: se revisa a mano). `cands`: lo que la base trajo para el CUIL de la planilla y para
// el documento de la disponibilidad.
export function conDisponibilidad(p, fila, cands) {
  if (!fila.mail) return p;
  const nDisp = nucleoDe(fila.doc);
  if (p && !p.ambigua && !p.distinta) {
    if (String(p.email || '').includes('@') || (nDisp && nDisp !== p.nucleo)) return p;
    return Object.assign({}, p, { email: fila.mail, mailDe: 'disponibilidad' });
  }
  if (p && p.ambigua && !(p.porNombre && nDisp)) return p;
  const docs = [fila.doc, fila.cuil].filter(Boolean);
  const doc = docs.find(d => d.length === 11) || docs.find(d => nucleoDe(d)) || '';
  const nucleo = nucleoDe(doc);
  if (!nucleo || (cands || []).some(c => c.nucleo === nucleo)) return p;
  return { fuente: 'disponibilidad', como: 'disponibilidad', id: null, nombre: (fila.nombre + ' ' + fila.apellido).trim(), email: fila.mail, cuit: doc, nucleo, mailDe: 'disponibilidad' };
}
// ── El mail corregido a mano (18-nov) ──
// Si en el panel se le cambió el mail a un contrato de la persona ("Cambiar mail"), los contratos siguientes salen al
// mail nuevo, aunque la nómina, la inscripción o la disponibilidad del mes tengan todavía el viejo, y aunque no esté en
// la nómina (Thomas, 18-nov: "que esté OK para siempre, no para uno en particular"; el contrato del show siguiente
// salía otra vez al mail que no andaba). Sólo si el que trae es uno de los que se corrigieron o no trae ninguno: si la
// persona dejó después otro distinto, se usa ése. Vale el último cambio.
export function correccionesDeMail(eventos) {
  const m = new Map();
  (eventos || []).slice().sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || ''))).forEach(e => {
    const meta = e.meta || {}, c = e.contratos || {};
    const antes = String(meta.antes || '').trim().toLowerCase(), nuevo = String(meta.nuevo || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nuevo)) return;
    [...new Set([nucleoDe(c.cuil), nucleoDe(c.doc_nucleo)].filter(Boolean))].forEach(n => {
      if (!m.has(n)) m.set(n, { nuevo, antes: new Set() });
      if (antes) m.get(n).antes.add(antes);
    });
  });
  return m;
}
export function conMailCorregido(p, correcciones) {
  if (!p || p.ambigua || p.distinta || !p.nucleo || !correcciones) return p;
  const k = correcciones.get(p.nucleo); if (!k) return p;
  const actual = String(p.email || '').trim().toLowerCase();
  if (actual === k.nuevo || (actual.includes('@') && !k.antes.has(actual))) return p;
  return Object.assign({}, p, { email: k.nuevo, mailDe: 'corregido' });
}
// El contrato que ya tiene esa fila (de esa fecha, sin anular). No sólo por el documento de la persona: si cambia
// el documento con que se la encuentra (la disponibilidad o las altas de ARCA traen otro), también por el de la
// planilla, el de la disponibilidad, el contrato que ya tenía esa fila y la persona. El 13-nov salieron contratos
// duplicados porque a las 18:22 se encontró a algunas personas con otro documento y no se vio el anterior.
export function contratoDe(fila, persona, ctx) {
  const porDoc = k => (k && ctx.contratos.get(k)) || null;
  const previo = ctx.antes && ctx.antes.get(fila.cuil);
  return porDoc(persona && persona.nucleo) || porDoc(nucleoDe(fila.cuil)) || porDoc(nucleoDe(fila.doc))
    || (previo && previo.contrato_id && ctx.porId && ctx.porId.get(previo.contrato_id))
    || (persona && persona.id && ctx.porPersona && ctx.porPersona.get(persona.id)) || null;
}
// El contrato por todo el período (contrato al confirmar, Externos) de esa persona en el evento, si lo tiene.
const variantesDoc = d => { const t = String(d || '').replace(/\D/g, ''); if (!t) return []; const s = t.replace(/^0+/, ''); return [t, s, s.padStart(8, '0')]; };
export function claveMapaPeriodo(c) { return [c.persona_id].concat(variantesDoc(c.doc_nucleo), variantesDoc(nucleoDe(c.cuil))).filter(Boolean); }
export function periodoDe(fila, persona, ctx) {
  if (!ctx.periodo || !ctx.periodo.size) return null;
  const ks = [persona && persona.id].concat(variantesDoc(persona && persona.nucleo), variantesDoc(nucleoDe(persona && persona.cuit)), variantesDoc(nucleoDe(fila.cuil))).filter(Boolean);
  for (const k of ks) { const c = ctx.periodo.get(k); if (c) return c; }
  return null;
}
export function decidir(fila, ctx) {
  const persona = ctx.personas.get(fila.cuil);
  const contrato = contratoDe(fila, persona, ctx);
  // Ya tiene uno de esta fecha, pero con otro documento que el de la persona de ahora: no se manda otro ni se
  // anula solo; se revisa a mano cuál es el correcto (13-nov: dos contratos para la misma fila).
  if (fila.marca === 'P' && contrato && persona && persona.nucleo && contrato.doc_nucleo && contrato.doc_nucleo !== persona.nucleo && contrato.estado !== 'firmado')
    return { resultado: 'doc_distinto', contrato, detalle: 'Ya tiene un contrato de esta fecha con otro documento: revisá cuál es el correcto y anulá el otro' };
  if (fila.marca === 'P' && contrato && persona && persona.nucleo && contrato.doc_nucleo && contrato.doc_nucleo !== persona.nucleo)
    return { resultado: 'doc_distinto', contrato, detalle: 'Firmó un contrato de esta fecha con otro documento: revisá cuál es el correcto' };
  if (fila.marca === 'P') {
    if (!persona) return { resultado: fila.cuil.length === 11 || fila.cuil.length <= 8 ? 'sin_persona' : 'cuil_incompleto', detalle: fila.cuil.length === 11 || fila.cuil.length <= 8 ? (ctx.disponibilidad ? 'No está en la nómina, ni en las inscripciones, ni en la disponibilidad del mes' : 'No está en la nómina ni en las inscripciones') : 'El CUIL de la planilla está incompleto (' + fila.cuil.length + ' números) y no se encontró a nadie con ese apellido' };
    if (persona.ambigua && persona.porNombre) return { resultado: 'sin_persona', detalle: 'El CUIL no coincide y hay más de una persona con ese nombre: revisá el CUIL en la planilla' };
    if (persona.ambigua) return { resultado: 'cuil_incompleto', detalle: 'Con ese documento hay más de una persona: revisá el CUIL en la planilla' };
    if (persona.distinta) return { resultado: 'sin_persona', detalle: 'Con ese DNI hay alguien en la nómina con otro apellido: revisá el CUIL en la planilla' };
    // Externos: ya tiene el contrato de su turno, o uno viejo por todo el período ("contrato al confirmar", que
    // existió del 22-nov al 1-dic): no lleva otro por día. Desde el 1-dic todos los contratos nuevos salen por presente.
    const periodo = !contrato && periodoDe(fila, persona, ctx);
    if (periodo) return { resultado: 'ya_tenia', contrato: periodo, detalle: periodo.origen === 'turno' ? (String(periodo.turno_id || '').startsWith('periodo:') ? 'Tiene el contrato por el total del período' : 'Tiene el contrato de su turno (grilla de turnos del panel)') : 'Tiene el contrato por todo el período (sale al confirmar)' };
    if (contrato && contrato.estado === 'firmado') return { resultado: 'firmado', contrato };
    if (contrato && contrato.estado !== 'pendiente') return { resultado: 'ya_tenia', contrato };
    // Armado en una vuelta anterior, pero el mail no salió: se vuelve a mandar (el contrato ya está hecho).
    if (contrato) return { resultado: 'mandar', persona, contrato };
    if (!String(persona.email || '').includes('@')) return { resultado: 'sin_mail', detalle: ctx.disponibilidad ? 'No tiene mail en la nómina ni en la disponibilidad del mes' : 'No tiene mail en la nómina' };
    if (!ctx.plantilla) return { resultado: 'sin_plantilla', detalle: 'Falta el modelo de contrato en el panel' };
    if (!ctx.conv) return { resultado: 'sin_show', detalle: ctx.ext ? 'No hay un evento de Externos con esa fecha y ese nombre en el panel (se crea desde el calendario de Externos, en "Disponibilidad del mes")' : 'No hay un show del Arena con esa fecha en el panel' };
    const tarifa = ctx.ext ? tarifaExterna(ctx.tarifas, fila.sector) : tarifaDe(ctx.cfg, ctx.fecha, fila.sector, fila.rol, fila.obs, ctx.fechas);
    if (!tarifa && ctx.ext) return { resultado: 'sin_monto', detalle: sinMontoExterno(ctx, fila.sector) };
    if (!tarifa) { const p = puestoDe(ctx.cfg, fila.sector, fila.rol, fila.obs); return { resultado: 'sin_monto', detalle: p ? 'Falta el monto de ' + p + ' para ' + String(ctx.fecha).slice(5, 7) + '/' + String(ctx.fecha).slice(0, 4) : 'Falta decir qué puesto lleva ' + (fila.sector || 'ese sector') }; }
    // La P es de hace un rato: todavía no (por si fue un error). Sale en una vuelta siguiente.
    if (fila.espera) return { resultado: 'en_espera', detalle: 'Todavía no pasó la espera después de la P (propiedad ESPERA_MINUTOS del script)' };
    return { resultado: 'mandar', persona, contrato, tarifa };
  }
  if (contrato && contrato.estado === 'firmado') return { resultado: 'firmado_ausente', contrato, detalle: 'Firmó, pero la planilla ya no le da el presente' };
  if (contrato) return { resultado: 'anular', contrato };
  return fila.marca === 'A' ? { resultado: 'ausente' } : null;
}

// ── Supabase, con la clave de servidor ──
function sbFetch(servicio, ruta, op = {}) {
  return fetch(`${SB_URL}/rest/v1/${ruta}`, {
    method: op.method || 'GET',
    headers: Object.assign({ 'apikey': servicio, 'Authorization': `Bearer ${servicio}`, 'Content-Type': 'application/json' }, op.headers || {}),
    body: op.body === undefined ? undefined : JSON.stringify(op.body)
  });
}
async function sbJson(servicio, ruta, op) { const r = await sbFetch(servicio, ruta, op); const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (_) {} return { ok: r.ok, status: r.status, data: j }; }
const espera = ms => new Promise(r => setTimeout(r, ms));
async function mandarMail(resend, para, mail, de) {
  for (let intento = 0; ; intento++) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { 'Authorization': `Bearer ${resend}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: de || REMITENTE, to: [para], subject: mail.subject, text: mail.text, html: mail.html })
    });
    if (r.ok) return { ok: true };
    const cuerpo = await r.json().catch(() => null), txt = JSON.stringify(cuerpo || {});
    if (intento === 0 && r.status === 429 && /rate_limit|too many/i.test(txt)) { await espera(1500); continue; }
    return { ok: false, tope: r.status === 429, error: (cuerpo && (cuerpo.message || cuerpo.error)) || ('Resend contestó ' + r.status) };
  }
}
function claveOk(dada, esperada) {
  const a = Buffer.from(String(dada || '')), b = Buffer.from(String(esperada || ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Método no permitido' }); }
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '', resend = process.env.RESEND_API_KEY || '', clave = process.env.PRESENTES_CLAVE || '';
  if (!clave) return res.status(500).json({ error: 'Falta configurar PRESENTES_CLAVE en Vercel' });
  if (!claveOk(req.headers['x-clave'], clave)) return res.status(401).json({ error: 'Clave incorrecta' });
  if (!servicio || !resend) return res.status(500).json({ error: 'Falta configurar en Vercel la clave de Supabase o la de Resend' });
  let cuerpo;
  try { cuerpo = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (_) { return res.status(400).json({ error: 'El pedido no es JSON' }); }
  const fecha = String(cuerpo.fecha || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return res.status(400).json({ error: 'Falta la fecha (AAAA-MM-DD)' });
  const show = String(cuerpo.show || '').trim().slice(0, 80);
  const archivo = String((cuerpo.archivo && cuerpo.archivo.id) || '').slice(0, 120);
  const filas = normalizarFilas(cuerpo.filas);
  // Externos (19-nov): otra área y otro origen (no se cruzan con el Arena), el evento por el nombre y los montos de la INFO RRHH.
  const ext = cuerpo.area === 'externos', area = ext ? 'externos' : 'arena', origen = ext ? 'planilla_externos' : 'planilla';
  const lugar = String(cuerpo.lugar || '').trim().slice(0, 120);
  const tarifas = ext ? (Array.isArray(cuerpo.tarifas) ? cuerpo.tarifas : []).slice(0, 40)
    .map(t => ({ puesto: String((t && t.puesto) || '').trim().slice(0, 60), monto: t && t.monto })).filter(t => t.puesto && montoANumero(t.monto) > 0) : [];

  // 20-dic-2026 (Arena, show del 21/12): la planilla del show de mañana se arma copiando la del show anterior, que trae
  // las «P» de todos. Apenas le cambiaron la fecha, y antes de que borraran las «P», la vuelta de cada 5 minutos la leyó:
  // salieron contratos con la fecha de mañana, también a gente que no estaba convocada. El presente de un show que
  // todavía no fue no vale: hasta ese día (hora de Buenos Aires) una «P» no arma ni manda nada, y no se anula nada.
  // Tampoco vale el día del show si sigue puesta (a la medianoche habría salido sola): queda anotada y ese día no manda
  // nada hasta que la borren y la vuelvan a poner. Si no se pudo anotar, se contesta con «problemas» para que el script
  // mande la planilla de nuevo en la próxima vuelta. «Revisar» (simular) sigue andando antes del show: para eso está.
  const hoyBA = hoyAR(), nombreArchivo = String((cuerpo.archivo && cuerpo.archivo.nombre) || '');
  // La regla del día (21-dic, ver REGLA_DEL_DIA): para los shows del Arena desde esa fecha.
  const reglaDia = !ext && fecha >= REGLA_DEL_DIA.desde, conMarca = reglaDia && !!archivo;
  if (!ext && !cuerpo.simular && fecha > hoyBA) {
    const conP = filas.filter(f => f.marca === 'P').length, salteadas = { n: 0 };
    let anotado = false;
    try { anotado = await anotarAntesDelShow(servicio, { fecha, show, archivo, area, filas, marcar: conMarca, salteadas }); } catch (_) {}
    return res.status(200).json(Object.assign({ ok: true, fecha, show, filas: filas.length, enviados: 0, anulados: 0, pendientes: 0, problemas: anotado ? 0 : (conP || 1), porGoogle: 0, borradas: 0,
      antes_del_show: true, con_p: conP, detalle: conP ? 'El show todavía no fue: ' + conP + ' «P» que no valen (hay que borrarlas y marcarlas de nuevo el día del show)' : 'El show todavía no fue' },
      salteadas.n ? { de_otra_planilla: salteadas.n } : {}));   // 23-dic: lo que no se tocó por ser de otra planilla (ver anotarAntesDelShow)
  }
  // La «Copia de …» (20-dic): Google le pone ese nombre a la planilla nueva cuando la arman copiando otra, y hasta que la
  // renombran lleva la fecha de la original. Si en ese rato le borran las «P» o filas, anularía los contratos sin firmar
  // de aquel show (y la original los volvería a mandar). De un show que ya fue no se toca nada; de la fecha de hoy,
  // tampoco si ya la escribió otra planilla (más abajo, con lo que hay de esa fecha).
  const copia = !ext && !cuerpo.simular && esCopia(nombreArchivo);
  const sinTocar = detalle => res.status(200).json({ ok: true, fecha, show, filas: filas.length, enviados: 0, anulados: 0, pendientes: 0, problemas: 0, porGoogle: 0, borradas: 0, copia: true, detalle });
  if (copia && fecha < hoyBA) return sinTocar('Es una copia de la planilla de un show que ya fue: no se toca nada');

  // Lo que ya hay de esa fecha: los contratos de la planilla (los no anulados) y lo último que dijo.
  const colsPres = 'cuil,marca,resultado,persona_id,contrato_id,archivo_id';
  const [rc, rp0, rcfg, rconv] = await Promise.all([
    sbJson(servicio, `contratos?select=id,persona_id,doc_nucleo,estado,token,email,nombre&fecha_show=eq.${fecha}&origen=eq.${origen}&estado=neq.anulado`),
    sbJson(servicio, conMarca ? `planilla_presentes?select=${colsPres},area&fecha=eq.${fecha}&area=in.(${area},${AREA_ARCHIVOS})` : `planilla_presentes?select=${colsPres}&fecha=eq.${fecha}&area=eq.${area}`),
    sbJson(servicio, `config?select=key,value&key=in.(contratos_presentes,contratos_presentes_fechas,contrato_plantilla,contrato_empresas)`),
    sbJson(servicio, `convocatorias?select=id,nombre,venue,area,fecha,centro_control&area=eq.${ext ? 'externos' : 'movistar_arena'}&fecha=like.*${fecha}*`)
  ]);
  // Sin la columna "area" (antes de correr contratos-presentes-externos.sql), el Arena sigue como siempre.
  // 24-dic (revisión): sólo si la base dice que falta una columna (o la tabla, y entonces lo dice abajo). Con cualquier otra
  // falla (un 500, un corte) la lectura de repuesto traía todo sin el área y, sin saber de qué planilla es cada fila, la
  // copia de un show anulaba los contratos de la original: no se toca nada en esa vuelta y el script la vuelve a mandar.
  let rp = rp0;
  const conArea = rp0.ok;
  const deEsquema = r => !!r && r.status >= 400 && r.status < 500 && !!r.data && (['42703', '42P01', 'PGRST204', 'PGRST205'].includes(String(r.data.code || ''))
    || /does not exist|could not find/i.test(String(r.data.message || '')));
  if (!rp.ok && !ext && !deEsquema(rp0)) {
    const no = 'No se pudo leer lo que ya hay de esta fecha: no se toca nada en esta vuelta';
    return cuerpo.simular ? res.status(503).json({ ok: false, error: no })
      : res.status(200).json({ ok: true, fecha, show, filas: filas.length, enviados: 0, anulados: 0, pendientes: 0, problemas: 1, porGoogle: 0, borradas: 0, detalle: no });
  }
  if (!rp.ok && !ext) rp = await sbJson(servicio, `planilla_presentes?select=${colsPres}&fecha=eq.${fecha}`);
  if (!rc.ok || !rp.ok) return res.status(500).json({ error: ext ? 'Falta correr contratos-presentes-externos.sql en Supabase' : 'Falta correr contratos-presentes.sql en Supabase', detalle: (rc.data && rc.data.message) || (rp.data && rp.data.message) || '' });
  const contratos = new Map((rc.data || []).map(c => [c.doc_nucleo, c]));
  const esDeArchivo = x => x.area === AREA_ARCHIVOS || String(x.cuil || '').startsWith('archivo:');
  const antes = new Map((rp.data || []).filter(x => !esDeArchivo(x)).map(x => [x.cuil, x]));
  if (copia && archivo && [...antes.values()].some(x => x.archivo_id && x.archivo_id !== archivo)) return sinTocar('Es una copia de la planilla de esta fecha: vale la original');
  // 23-dic, R1 (ver la regla de cada persona, más abajo): la fecha ya pasó, otra planilla la escribió y ésta nunca se leyó
  // de esa fecha (ni una fila suya, ni su marca). Puede ser la copia a medio renombrar de ese show o una planilla verdadera
  // que se armó o se corrigió tarde: 24-dic (revisión), en vez de no tocar nada (quedaba trabada para siempre y sin aviso),
  // se lee como en R2 (más abajo: todas sus «P» retenidas y a la vista, también las que pongan después, hasta el baile; ver
  // DETALLE_TARDE). Sin la marca (los shows de antes de la regla del día), como antes: no se toca nada.
  const otraEscribio = conArea && !ext && !!archivo && [...antes.values()].some(x => x.archivo_id && x.archivo_id !== archivo);
  const marcaArchivo = conMarca ? (rp.data || []).find(x => x.area === AREA_ARCHIVOS && x.cuil === claveArchivo(archivo)) : null;
  if (!cuerpo.simular && !conMarca && otraEscribio && fecha < hoyBA && !marcaArchivo && ![...antes.values()].some(x => x.archivo_id === archivo))
    return sinTocar('Esta fecha ya tiene otra planilla y el show ya fue: ésta nunca se leyó (¿es una copia a medio renombrar?), no se toca nada');
  // R2: la lista de la planilla (ver listaDe), si su marca dice que tiene. Si no se puede leer o anotar, no se toca nada en
  // esa vuelta (un problema: el script la vuelve a mandar); en «Revisar», nada sin contrato vale.
  const duda = detalle => res.status(200).json({ ok: true, fecha, show, filas: filas.length, enviados: 0, anulados: 0, pendientes: 0, problemas: 1, porGoogle: 0, borradas: 0, detalle });
  const L = { traidas: new Set(), vistas: new Set(), nuevas: new Set(), soltadas: new Set(), desde: '', completa: false };
  let dudas = false, conListaGuardada = false;
  if (marcaArchivo && marcaArchivo.marca === 'traidas') {
    const rt = await sbJson(servicio, `planilla_presentes?select=detalle&area=eq.${AREA_ARCHIVOS}&fecha=eq.${fecha}&cuil=eq.${encodeURIComponent(claveArchivo(archivo))}`).catch(() => null);
    if (rt && rt.ok && Array.isArray(rt.data)) { Object.assign(L, listaDe((rt.data[0] || {}).detalle) || {}); conListaGuardada = true; }
    else if (!cuerpo.simular) return duda('No se pudo leer qué «P» traía esta planilla: no se toca nada en esta vuelta');
    else dudas = true;
  }
  // ¿Es la primera vez que se lee esta planilla, y es el día de su show? Ya se leyó si está anotada como vista o si
  // alguna fila de la fecha la escribió ella. En «Revisar» no se anota nada: se cuenta como si lo fuera.
  let primeraVez = false;
  // Si quedó «leyendo» (la primera lectura se cortó), sigue siendo la primera aunque ya haya filas suyas.
  const yaLeida = marcaArchivo ? marcaArchivo.resultado === 'visto' : [...antes.values()].some(x => x.archivo_id === archivo);
  // R1 (24-dic): la primera lectura de una fecha que ya pasó y que ya tiene otra planilla.
  const tarde = conMarca && otraEscribio && fecha < hoyBA && !yaLeida;
  // R2: en la primera lectura del día del show, si otra planilla ya escribió la fecha o si trae alguna «P» de otro día (y,
  // desde el 24-dic, en la de R1), todas sus «P» van a la lista (y se suman a la que había, si la lectura se cortó), con
  // los CUIL que vino sin la «P» y la hora. Sin anotarla, la vuelta siguiente la daría por leída (por sus filas).
  const conLista = conMarca && conArea && !ext && !yaLeida && (tarde || (fecha === hoyBA
    && (otraEscribio || filas.some(f => f.marca === 'P' && fechaDeHorario(f.horario) && fechaDeHorario(f.horario) < fecha))));
  if (conLista) {
    filas.forEach(f => { if (f.marca === 'P') L.traidas.add(f.cuil); });
    filas.forEach(f => { if (f.marca !== 'P' && !L.traidas.has(f.cuil)) L.vistas.add(f.cuil); });
    if (!L.desde) L.desde = momentoAR(new Date(Date.now() - 2 * 60000));
    L.completa = true;
  }
  const hayLista = conLista || conListaGuardada, lista = () => hayLista ? L : null;
  if (conMarca && conArea && (fecha === hoyBA || tarde)) {
    if (!yaLeida) primeraVez = cuerpo.simular ? true : await anotarArchivo(servicio, { fecha, show, archivo, estado: 'leyendo', lista: lista() });
  }
  if (conLista && !primeraVez) return duda('No se pudo anotar qué «P» trae esta planilla: no se toca nada en esta vuelta');
  // Las que llegan sin la «P» salen de la lista y quedan soltadas (el baile); un CUIL que llega sin la «P» después de la
  // primera lectura queda entre las vistas. Se anota al final de la lectura.
  const salen = [];
  let listaCambio = false;
  if (hayLista && !conLista) filas.forEach(f => {
    if (f.marca === 'P') return;
    const estaba = L.traidas.delete(f.cuil), retenida = L.nuevas.delete(f.cuil);
    if (estaba || retenida) { L.soltadas.add(f.cuil); salen.push(f.cuil); }
    else if (L.completa && !L.vistas.has(f.cuil) && !L.soltadas.has(f.cuil)) { L.vistas.add(f.cuil); listaCambio = true; }
  });
  const cfgs = Object.fromEntries((rcfg.data || []).map(x => [x.key, x.value]));
  const cfg = cfgs.contratos_presentes || {};
  // Los valores propios de algunas fechas (22-dic, ver tarifaDe). Sólo el Arena: en Externos el monto viene de la INFO RRHH.
  const fechas = !ext && cfgs.contratos_presentes_fechas && typeof cfgs.contratos_presentes_fechas === 'object' ? cfgs.contratos_presentes_fechas : {};
  const conv = ext ? elegirEvento(rconv.ok ? rconv.data : [], [show].concat(Array.isArray(cuerpo.nombres) ? cuerpo.nombres.slice(0, 3).map(String) : []))
    : elegirShow(rconv.ok ? rconv.data : [], show);
  // El modelo: el de LEG si el evento sale por LEG (30-nov, config.contrato_empresas); si no, el de SBS.
  const plantilla = String(((cfgs.contrato_plantilla || {})[conv && (cfgs.contrato_empresas || {})[conv.id] === 'leg' ? 'leg' : 'ar']) || '').trim();

  // Las personas: las de las filas que importan (con marca, o que ya tenían algo).
  const buscar = filas.filter(f => cuerpo.simular || f.marca || antes.has(f.cuil)).map(f => f.cuil);
  const personas = new Map();
  if (buscar.length) {
    // También el documento que la persona dejó en la disponibilidad, por si el de la planilla está mal.
    // El CUIL del alta de ARCA manda sobre el de la planilla (Thomas, 15-nov: "no puedo estar corrigiendo en cada planilla, tenemos
    // que ver no sólo para ella sino para los demás"): la planilla la escriben los supervisores a mano; el alta la validó ARCA.
    // Sólo en las filas que todavía no tienen contrato: lo que ya salió no se toca (si se rearmara, saldría otro contrato).
    const conAlta = f => !!f.alta && !((antes.get(f.cuil) || {}).contrato_id);
    const deBusqueda = f => conAlta(f) ? Object.assign({}, f, { cuil: f.alta }) : f;   // la fila, como si la planilla dijera el del alta
    const docs = filas.filter(f => buscar.includes(f.cuil)).flatMap(f => [f.doc, f.alta].filter(Boolean));
    const rb = await sbJson(servicio, 'rpc/presentes_buscar_personas', { method: 'POST', body: { p_cuils: [...new Set(buscar.concat(docs))] } });
    if (!rb.ok) return res.status(500).json({ error: 'Falta correr contratos-presentes.sql en Supabase', detalle: (rb.data && rb.data.message) || '' });
    const porCuil = new Map(); (rb.data || []).forEach(p => { if (!porCuil.has(p.buscado)) porCuil.set(p.buscado, []); porCuil.get(p.buscado).push(p); });
    const candsDe = f => (porCuil.get(f.cuil) || []).concat(f.doc ? porCuil.get(f.doc) || [] : []).concat(f.alta ? porCuil.get(f.alta) || [] : []);
    const elegir = f => {
      let p = elegirPersona(porCuil.get(f.cuil) || [], f);
      if ((!p || p.distinta || p.ambigua) && f.doc) { const q = elegirPersona(porCuil.get(f.doc) || [], f); if (q && !q.distinta && !q.ambigua) p = q; else if (!p) p = q; }
      return p;
    };
    // Con el alta: a quien encuentre el de la planilla sólo si tiene el mismo apellido (su ficha tiene otro número); si no,
    // el de la planilla puede ser de otra persona (la que el supervisor anotó por error), y a ésa no se le manda nada.
    const mismoApellido = (p, f) => { const ws = palabrasDe(f.apellido).filter(w => w.length >= 3), t = palabrasDe(p.nombre || ''); return ws.length > 0 && ws.some(w => t.includes(w)); };
    filas.forEach(f0 => {
      let p = elegir(deBusqueda(f0));
      if (conAlta(f0) && (!p || p.distinta || p.ambigua)) { const q = elegir(f0); if (q && !q.distinta && !q.ambigua && mismoApellido(q, f0)) p = q; }
      if (p) personas.set(f0.cuil, p);
    });
    // A los que el CUIL no llevó a nadie: por el apellido y el nombre (una sola consulta para todos).
    const faltan = filas.filter(f => buscar.includes(f.cuil) && (!personas.has(f.cuil) || personas.get(f.cuil).distinta) && patronApellido(f.apellido));
    if (faltan.length) {
      const patrones = [...new Set(faltan.map(f => patronApellido(f.apellido)))].slice(0, 150);
      const or = 'or=(' + patrones.map(p => 'nombre.ilike.*' + p + '*').join(',') + ')';
      const [rpn, rsn] = await Promise.all([
        sbJson(servicio, `personas?select=id,nombre,email,cuit&${or}&limit=5000`),
        sbJson(servicio, `solicitudes?select=nombre,email,cuit,created_at&${or}&order=created_at.desc&limit=5000`)
      ]);
      const cands = candidatosPorNombre(rpn.ok ? rpn.data : [], rsn.ok ? rsn.data : []);
      faltan.forEach(f => { const p = elegirPorNombre(cands, deBusqueda(f)) || (conAlta(f) ? elegirPorNombre(cands, f) : null); if (p) personas.set(f.cuil, p); });
    }
    // Lo que todavía falta (la persona o su mail), con el mail de la disponibilidad del mes.
    filas.forEach(f => { if (!f.mail || !buscar.includes(f.cuil)) return; const fb = conAlta(f) ? Object.assign({}, f, { cuil: f.alta, doc: f.alta }) : f; const p = conDisponibilidad(personas.get(f.cuil) || null, fb, candsDe(f)); if (p) personas.set(f.cuil, p); });
    // El contrato, con el CUIL del alta (aunque la ficha o la inscripción tengan otro): es la misma persona (mismo nombre).
    filas.forEach(f => { const p = personas.get(f.cuil); if (!conAlta(f) || !p || p.ambigua || p.distinta) return; personas.set(f.cuil, Object.assign({}, p, { cuit: f.alta, nucleo: nucleoDe(f.alta), deAlta: true })); });
    // El mail que se corrigió a mano en un contrato anterior (ver conMailCorregido).
    const rm = await sbJson(servicio, 'contrato_eventos?select=fecha,meta,contratos(cuil,doc_nucleo)&tipo=eq.mail_cambiado&order=fecha.desc&limit=5000');
    if (rm.ok) { const corr = correccionesDeMail(rm.data); if (corr.size) personas.forEach((p, k) => personas.set(k, conMailCorregido(p, corr))); }
  }

  const porId = new Map((rc.data || []).map(c => [c.id, c])), porPersona = new Map((rc.data || []).filter(c => c.persona_id).map(c => [c.persona_id, c]));
  // Externos: los que tienen un contrato viejo de todo el período ("contrato al confirmar", 22-nov al 1-dic) en este evento.
  const periodo = new Map();
  if (ext && conv) {
    const rpe = await sbJson(servicio, `contratos?select=id,persona_id,doc_nucleo,cuil,estado,origen&conv_id=eq.${conv.id}&origen=eq.al_confirmar&estado=neq.anulado`);
    if (rpe.ok && Array.isArray(rpe.data)) rpe.data.forEach(c => claveMapaPeriodo(c).forEach(k => { if (!periodo.has(k)) periodo.set(k, c); }));
    // Turnos de acreditaciones (24-nov): quien tiene el contrato de su turno de esta fecha (lo manda la grilla del panel con la P).
    const rtu = await sbJson(servicio, `contratos?select=id,persona_id,doc_nucleo,cuil,estado,origen,turno_id&conv_id=eq.${conv.id}&origen=eq.turno&fecha_show=eq.${fecha}&estado=neq.anulado`);
    if (rtu.ok && Array.isArray(rtu.data)) rtu.data.forEach(c => claveMapaPeriodo(c).forEach(k => { if (!periodo.has(k)) periodo.set(k, c); }));
    // El del pago por el total del período (7-dic): cubre todos sus días, no sólo el primero (su fecha_show).
    const rpt = await sbJson(servicio, `contratos?select=id,persona_id,doc_nucleo,cuil,estado,origen,turno_id&conv_id=eq.${conv.id}&origen=eq.turno&turno_id=like.periodo%3A*&estado=neq.anulado`);
    if (rpt.ok && Array.isArray(rpt.data)) rpt.data.forEach(c => claveMapaPeriodo(c).forEach(k => { if (!periodo.has(k)) periodo.set(k, c); }));
  }
  const ctx = { personas, contratos, porId, porPersona, antes, cfg, fechas, plantilla, conv, fecha, disponibilidad: Number(cuerpo.disponibilidad) > 0, ext, tarifas, periodo };
  // 23-dic (Thomas: «lo más seguro para evitar mandar contratos a partir de una copia de un show que no empezó»). La copia
  // de la planilla de un show, renombrada en dos pasos, queda un rato sin «Copia de» y con el nombre y la fecha de la
  // original. Sólo en el Arena, si el script manda el archivo y las filas se leyeron con el área (la lectura de repuesto
  // trae también las de Externos, que no son otra planilla):
  //  · Cada persona de una fecha es de la planilla que armó su contrato vivo (meta.archivo del evento 'creado') o, sin eso,
  //    de la que escribió su fila. Otra planilla de esa fecha no le anula el contrato y, sin la «P», no le toca la fila.
  //  · R2 (arriba): en su primera lectura del día del show, si la fecha ya tiene otra planilla o si trae alguna «P» de otro
  //    día, ninguna «P» que trae vale (queda retenida, a la vista) hasta que la borren y la vuelvan a poner en esa planilla.
  //    Las que se marcan después, como siempre, salvo (24-dic) la que llega puesta en una fila que cambió de persona o de
  //    CUIL (ver nueva). R1 (arriba): igual, la primera lectura de una fecha que ya pasó y que ya tiene otra planilla.
  //  · Con otra planilla en la fecha, esas «P» retenidas no se escriben sobre las filas de la otra, y una planilla con
  //    lista anula sólo lo que armó ella.
  //  · La «P» en una fila que otra planilla dejó retenida o sin la «P» cuenta como anotada antes (regla del día).
  // Quién armó cada contrato se pide una vez, sólo si otra planilla escribió la fecha o si esta lectura anula algo. Queda
  // sin resolver: la planilla que reemplaza a otra el día del show tampoco suelta las «P» que trae (hay que borrarlas y
  // volver a ponerlas); si dos planillas vivas tienen la «P» sin contrato de la misma persona, se pelean su fila (se suelta
  // sacando la «P» de la que no corresponde); una «P» que marcan en la copia después de su primera lectura vale; y el
  // baile hecho en la copia y no en la planilla de la fila (el panel lleva el link a ésa) arma el contrato desde la copia.
  const mirarDuena = conArea && !ext && !!archivo && ([...antes.values()].some(x => x.archivo_id && x.archivo_id !== archivo)
    || (!cuerpo.simular && filas.some(f => (decidir(f, ctx) || {}).resultado === 'anular')));
  const creadores = new Map();   // id del contrato → la planilla que lo armó
  if (mirarDuena) {
    try {
      const re = await sbJson(servicio, `contratos?select=id,contrato_eventos(meta)&fecha_show=eq.${fecha}&origen=eq.${origen}&estado=neq.anulado&contrato_eventos.tipo=eq.creado`);
      (re.ok && Array.isArray(re.data) ? re.data : []).forEach(c => {
        const a = (Array.isArray(c && c.contrato_eventos) ? c.contrato_eventos : []).map(e => e && e.meta && e.meta.archivo).find(x => typeof x === 'string' && x);
        if (a) creadores.set(c.id, a);
      });
    } catch (_) {}
  }
  // ¿Es de otra planilla? c: el contrato vivo de la persona, si tiene; x: su fila de esta fecha, si hay.
  const deOtra = (c, x) => { const d = mirarDuena ? (c && creadores.get(c.id)) || (x && x.archivo_id) || '' : ''; return !!d && d !== archivo; };
  const filaDeOtra = f => mirarDuena && deOtra(contratoDe(f, personas.get(f.cuil), ctx), antes.get(f.cuil));
  // La «P» en una fila que otra planilla dejó sin la «P» (ausente, anulado, borrada) cuenta como anotada antes (regla del
  // día): lo que esta planilla tenía de esa fila no quedó escrito, y así otra planilla no suelta una «P» copiada.
  const anotadaAca = x => !!x && (x.resultado === ANTES_DEL_SHOW || (mirarDuena && !!x.archivo_id && x.archivo_id !== archivo
    && (SIN_LA_P.includes(x.resultado) || x.resultado === 'fila_borrada')));
  // R2: ¿la traía en su primera lectura (o no se pudo leer la lista)? El detalle dice si la fecha tiene otra planilla.
  const traida = f => (conLista || dudas || L.traidas.has(f.cuil)) ? (otraEscribio ? DETALLE_OTRA : DETALLE_TRAIDA) : '';
  // 24-dic (revisión), en una planilla con lista: la «P» que trae una fila después de la primera lectura sin que la
  // plataforma la haya visto antes sin la «P» (le cambiaron la persona o el CUIL y la «P» quedó puesta; ver DETALLE_NUEVA).
  // Con la hora en HORARIO: si es de antes de la primera lectura (con el margen de L.desde); sin la hora, si nunca vio ese
  // CUIL sin la «P» en esta planilla. No las soltadas por el baile ni las que esta planilla dejó sin la «P».
  // Si la primera lectura fue después del día del show (R1), cualquier «P» puesta después, hasta el baile (DETALLE_TARDE):
  // la copia de un show que ya fue, todavía con su nombre, es donde marcan las «P» del show siguiente.
  // La soltada vale hasta que esta planilla le manda el contrato: si después se lo borran (la fila sigue diciendo «enviado»),
  // vuelve a pasar por la regla, como con vistaSinP.
  const CON_CONTRATO = ['enviado', 'por_google', 'ya_tenia', 'firmado'];
  const sinPAca = f => { const x = antes.get(f.cuil); return vistaSinP(x, archivo, primeraVez) || (L.soltadas.has(f.cuil) && !(x && x.archivo_id === archivo && CON_CONTRATO.includes(x.resultado))); };
  const diaLectura = (() => { const d = new Date(L.desde.replace(' ', 'T') + 'Z'); return isNaN(d.getTime()) ? '' : new Date(d.getTime() + 2 * 60000).toISOString().slice(0, 10); })();
  const nueva = f => {
    if (!hayLista || !L.completa || L.traidas.has(f.cuil) || sinPAca(f)) return false;
    if (diaLectura > fecha) return DETALLE_TARDE;
    const m = momentoDeHorario(f.horario), fh = fechaDeHorario(f.horario), dia = L.desde.slice(0, 10);
    if (m) return m < L.desde;
    if (fh && fh !== dia) return fh < dia;
    return !L.vistas.has(f.cuil);
  };
  // Con otra planilla en la fecha, la «P» copiada (la de la lista o una nueva) que queda retenida no se escribe sobre la fila
  // de otra planilla que dice «retenida» o «sin la P»: la otra tiene que poder soltar la suya y en el panel se ve la de ella,
  // con su link. 24-dic (revisión), tampoco sobre la que tiene la «P» sin contrato (sin mail, sin monto, por salir…) si esa
  // planilla se sigue leyendo (la escribió hace menos de 30 minutos: con un problema, el script la manda en cada vuelta):
  // le tapaba «Sin mail» y, cargado el mail, se lo retenía. Si no (la tiraron a la papelera), se escribe como antes, para
  // que se vea y el baile la suelte. Las demás retenidas, también como antes (así, con el baile, la planilla que reemplaza
  // a otra se queda con la fila). Y una planilla con lista (sospechosa) anula sólo lo que armó ella.
  const sospechosa = hayLista && otraEscribio;
  const QUEDA = [ANTES_DEL_SHOW, 'fila_borrada'].concat(SIN_LA_P), P_SIN_CONTRATO = ['sin_persona', 'cuil_incompleto', 'sin_mail', 'sin_monto', 'sin_show', 'sin_plantilla', 'en_espera', 'pendiente', 'error_mail'];
  const copiadaAjena = (f, x) => otraEscribio && f.marca === 'P' && !!x && !!x.archivo_id && x.archivo_id !== archivo && (!!traida(f) || nueva(f));
  const vivas = new Set();   // CUIL con la «P» sin contrato en la fila de otra planilla que se sigue leyendo
  const dudosas = cuerpo.simular ? [] : filas.filter(f => copiadaAjena(f, antes.get(f.cuil)) && P_SIN_CONTRATO.includes(antes.get(f.cuil).resultado)).map(f => f.cuil);
  if (dudosas.length) {
    const hace = encodeURIComponent(new Date(Date.now() - 30 * 60000).toISOString());
    const rv = await sbJson(servicio, `planilla_presentes?select=cuil&area=eq.${area}&fecha=eq.${fecha}&actualizado=gte.${hace}&cuil=in.(${dudosas.join(',')})`).catch(() => null);
    (rv && rv.ok && Array.isArray(rv.data) ? rv.data.map(x => x.cuil) : dudosas).forEach(c => vivas.add(c));   // si no se pudo leer, no se pisa
  }
  const noPisar = (f, x) => copiadaAjena(f, x) && (QUEDA.includes(x.resultado) || vivas.has(f.cuil));
  let deOtraPlanilla = 0;   // las filas de esta planilla que se saltean por eso (la respuesta lo dice, si hay)

  // Revisar (desde el script, antes del show): qué pasaría si todos tuvieran "P", sin mandar ni guardar nada.
  if (cuerpo.simular) {
    const porResultado = {}, problemas = [], futura = !ext && fecha > hoyBA;
    for (const f of filas) {
      const d = decidir(Object.assign({}, f, { marca: 'P' }), ctx);
      // La «P» que ya está puesta antes del día del show (o que quedó anotada): no va a mandar nada hasta que la borren y la pongan de nuevo.
      const motivo = !ext && f.marca === 'P' && !d.contrato ? (futura ? DETALLE_ANTES : motivoRetenida({ horario: f.horario, fecha, anotada: anotadaAca(antes.get(f.cuil)), primeraVez, regla: reglaDia, sinP: sinPAca(f), traida: traida(f), nueva: nueva(f) })) : '';
      const retenida = !!motivo;
      // 23-dic: si ya tiene el contrato de otra planilla de esta fecha (ver deOtra), de ésta sólo saldría el mail que no salió.
      if (filaDeOtra(f) && d.contrato && d.resultado !== 'mandar') { porResultado['de otra planilla'] = (porResultado['de otra planilla'] || 0) + 1; continue; }
      const k = retenida ? ANTES_DEL_SHOW : d.resultado === 'mandar' ? 'saldria' : d.resultado;
      porResultado[k] = (porResultado[k] || 0) + 1;
      if (k !== 'saldria' && k !== 'ya_tenia' && k !== 'firmado') problemas.push({ sector: f.sector, apellido: f.apellido, nombre: f.nombre, resultado: k, detalle: retenida ? motivo : d.detalle || '' });
      if (retenida) continue;
      if (d.resultado === 'mandar' && d.tarifa) porResultado['puesto: ' + d.tarifa.puesto] = (porResultado['puesto: ' + d.tarifa.puesto] || 0) + 1;
      if (d.resultado === 'mandar' && d.persona && d.persona.mailDe === 'disponibilidad') porResultado['con el mail de la disponibilidad'] = (porResultado['con el mail de la disponibilidad'] || 0) + 1;
      if (d.resultado === 'mandar' && d.persona && d.persona.mailDe === 'corregido') porResultado['con el mail corregido a mano'] = (porResultado['con el mail corregido a mano'] || 0) + 1;
    }
    return res.status(200).json({ ok: true, simulacion: true, fecha, show: (conv && conv.nombre) || '', filas: filas.length, porResultado, problemas: problemas.slice(0, 80), cuiles: cuilesACorregir(filas, personas, ctx) });
  }
  const registro = [], cuenta = { enviados: 0, anulados: 0, pendientes: 0, problemas: 0, porGoogle: 0 };
  const ahora = () => new Date().toISOString();
  let completo = true, guardado = true;   // se recorrieron todas las filas y quedó guardado lo que pasó (para dar la planilla por leída)
  for (const fila of filas) {
    const dec = decidir(fila, ctx);
    // La «P» que quedó anotada antes del día del show y sigue puesta: no arma ni manda el contrato. Se suelta sola cuando la
    // planilla llega sin esa «P» (queda «Sin marca») y la vuelven a poner. En el registro va sin marca: todavía no cuenta
    // como presente (los informes y el historial cuentan las «P» de ahí).
    // Desde el 21-dic (ver REGLA_DEL_DIA) también la que dice otro día en su HORARIO y, sin esa hora, las que ya traía la
    // planilla la primera vez que se leyó, el mismo día del show; la que tiene la hora del día del show vale siempre.
    const motivo = !ext && dec && fila.marca === 'P' && !dec.contrato ? motivoRetenida({ horario: fila.horario, fecha, anotada: anotadaAca(antes.get(fila.cuil)), primeraVez, regla: reglaDia, sinP: sinPAca(fila), traida: traida(fila), nueva: nueva(fila) }) : '';
    // 23-dic: si es de otra planilla de esta fecha (ver deOtra): sin la «P», no se toca (no se anula ni se escribe); con la
    // «P», si ya tiene el contrato de la otra, sólo se le vuelve a mandar el mail si no salió. Sin contrato, como siempre.
    if (filaDeOtra(fila) && (fila.marca !== 'P' || (dec.contrato && dec.resultado !== 'mandar'))) { deOtraPlanilla++; continue; }
    if (sospechosa && dec && dec.resultado === 'anular' && creadores.get(dec.contrato.id) !== archivo) { deOtraPlanilla++; continue; }
    if (!dec) { if (antes.has(fila.cuil)) registro.push({ fila, resultado: 'ausente', detalle: 'Sin marca', persona: personas.get(fila.cuil) }); continue; }
    if (motivo) {
      // En una planilla con lista, la retenida que no estaba en la lista queda anotada para que el baile la suelte.
      if (hayLista && L.completa && !L.traidas.has(fila.cuil) && !L.nuevas.has(fila.cuil)) { L.nuevas.add(fila.cuil); listaCambio = true; }
      if (noPisar(fila, antes.get(fila.cuil))) { cuenta.problemas++; continue; }
      registro.push({ fila: Object.assign({}, fila, { marca: '' }), resultado: ANTES_DEL_SHOW, detalle: motivo, persona: personas.get(fila.cuil), contratoId: null });
      cuenta.problemas++; continue;
    }
    // Externos (21-dic, Thomas: «si el evento empieza mañana, hoy no pueden salir»): la «P» de un día que todavía no llegó
    // no arma ni manda el contrato. Queda dicha (sin marca) y, como va con «problemas», el script la vuelve a mandar en
    // cada vuelta: sale sola ese día, si sigue puesta. Lo que ya había salido no se toca.
    if (ext && fecha > hoyBA && fila.marca === 'P' && (!dec.contrato || dec.resultado === 'mandar')) {
      registro.push({ fila: Object.assign({}, fila, { marca: '' }), resultado: ANTES_DEL_SHOW, detalle: DETALLE_EXT_FUTURO, persona: personas.get(fila.cuil), contratoId: dec.contrato ? dec.contrato.id : null });
      cuenta.problemas++; continue;
    }
    let resultado = dec.resultado, detalle = dec.detalle || null, contratoId = dec.contrato ? dec.contrato.id : null;
    if (resultado === 'mandar') {
      if (cuenta.enviados >= MAX_ENVIOS) { resultado = 'pendiente'; detalle = 'Sale en la próxima vuelta'; cuenta.pendientes++; }
      else {
        let c = dec.contrato;
        if (!c) {
          const p = dec.persona, t = dec.tarifa, dia = fechaLarga(fecha);
          const datos = {
            nombre: String(p.nombre || (fila.nombre + ' ' + fila.apellido)).trim(), cuil: String(p.cuit || '').length === 11 ? p.cuit : fila.cuil.length === 11 ? fila.cuil : (p.cuit || fila.cuil),
            puesto: t.puesto || tituloSector(fila.sector),
            venue: ext ? String((conv && conv.venue) || lugar || '') : String(cfg.venue || (conv && conv.venue) || 'Movistar Arena'),
            fecha_inicio: dia, fecha_fin: dia, anio: fecha.slice(0, 4),
            monto_letras: numeroALetras(t.monto), monto_numero: montoFormateado(t.monto), fecha_firma_doc: hoyLarga()
          };
          const ri = await sbJson(servicio, 'contratos', {
            method: 'POST', headers: { 'Prefer': 'return=representation' },
            body: Object.assign({}, datos, { conv_id: conv.id, persona_id: p.id || null, doc_nucleo: p.nucleo, email: p.email, texto_contrato: armarTexto(plantilla, datos), estado: 'pendiente', firma_empleador_img: FIRMA_CONTRATO, fecha_show: fecha, origen, sector: fila.sector || null })
          });
          if (!ri.ok || !Array.isArray(ri.data) || !ri.data[0]) {
            // Otra vuelta lo creó al mismo tiempo (uno por persona y por fecha): queda para la próxima.
            resultado = ri.status === 409 ? 'pendiente' : 'error_mail'; detalle = ri.status === 409 ? 'Ya se estaba armando' : 'No se pudo crear el contrato: ' + ((ri.data && ri.data.message) || ri.status);
            registro.push({ fila, resultado, detalle, persona: p, contratoId: null }); if (resultado === 'pendiente') cuenta.pendientes++; else cuenta.problemas++;
            continue;
          }
          c = ri.data[0];
          await sbFetch(servicio, 'contrato_eventos', { method: 'POST', body: { contrato_id: c.id, tipo: 'creado', meta: Object.assign({ origen, archivo, sector: fila.sector || null }, t.deLaFecha ? { valores: 'de la fecha' } : {}) } });
          contratos.set(p.nucleo, c); creadores.set(c.id, archivo);
        }
        contratoId = c.id;
        // Hotmail, Outlook, Live (19-nov): Microsoft frena lo que llega por Resend ("Delivery Delayed"). Queda en la fila
        // y el script lo manda por Google en esta misma vuelta (api/correo-google.js). Sólo si el script lo sabe hacer.
        const para = c.email || dec.persona.email;
        if (cuerpo.google === true && esMicrosoft(para)) {
          const ya = await sbJson(servicio, `contrato_eventos?select=id&contrato_id=eq.${c.id}&tipo=eq.${TIPO_GOOGLE}&limit=1`);
          if (!(ya.ok && Array.isArray(ya.data) && ya.data.length))
            await sbFetch(servicio, 'contrato_eventos', { method: 'POST', body: { contrato_id: c.id, tipo: TIPO_GOOGLE, meta: { motivo: 'contrato', origen, show: show || (conv && conv.nombre) || '', lugar: ext ? ((conv && conv.venue) || lugar || '') : null } } });
          resultado = 'por_google'; detalle = 'Sale por Google (Hotmail y Outlook frenan los mails del sistema)'; cuenta.porGoogle++;
          registro.push({ fila, resultado, detalle, persona: dec.persona, contratoId });
          continue;
        }
        if (cuenta.enviados) await espera(600);   // Resend: 2 por segundo para toda la cuenta
        const mail = armarMail({ nombre: c.nombre || dec.persona.nombre, fecha, show: show || (conv && conv.nombre), link: `${SITIO}/contrato.html?t=${c.token}`, lugar: ext ? ((conv && conv.venue) || lugar) : undefined });
        const envio = await mandarMail(resend, c.email || dec.persona.email, mail, ext ? REMITENTE_EXT : REMITENTE);
        if (envio.ok) {
          await sbFetch(servicio, `contratos?id=eq.${c.id}`, { method: 'PATCH', body: { estado: 'enviado', fecha_envio: ahora() } });
          await sbFetch(servicio, 'contrato_eventos', { method: 'POST', body: { contrato_id: c.id, tipo: 'enviado', meta: { origen } } });
          resultado = 'enviado'; detalle = null; cuenta.enviados++;
        } else {
          resultado = envio.tope ? 'pendiente' : 'error_mail'; detalle = envio.tope ? 'Resend pidió esperar: sale en la próxima vuelta' : 'No salió el mail: ' + envio.error;
          if (envio.tope) cuenta.pendientes++; else cuenta.problemas++;
          if (envio.tope) { registro.push({ fila, resultado, detalle, persona: dec.persona, contratoId }); completo = false; break; }
        }
      }
    } else if (resultado === 'anular') {
      const motivo = fila.marca === 'A' ? 'Ausente en la planilla' : 'Le sacaron el presente en la planilla';
      const ra = await sbFetch(servicio, `contratos?id=eq.${dec.contrato.id}&estado=neq.firmado`, { method: 'PATCH', body: { estado: 'anulado', vence_el: ahora(), anulado_at: ahora(), anulado_motivo: motivo } });
      if (ra.ok) { await sbFetch(servicio, 'contrato_eventos', { method: 'POST', body: { contrato_id: dec.contrato.id, tipo: 'anulado', meta: { origen, motivo } } }); contratos.delete(dec.contrato.doc_nucleo || ((personas.get(fila.cuil) || {}).nucleo)); resultado = 'anulado'; detalle = motivo; cuenta.anulados++; }
      else { resultado = 'error_mail'; detalle = 'No se pudo anular'; cuenta.problemas++; }
    } else if (['sin_persona', 'cuil_incompleto', 'sin_mail', 'sin_monto', 'sin_show', 'sin_plantilla', 'firmado_ausente'].includes(resultado)) cuenta.problemas++;
    registro.push({ fila, resultado, detalle, persona: personas.get(fila.cuil), contratoId });
  }

  // Las filas que ya no están en la planilla con ese CUIL (se corrigió el número o se borró la fila) quedan como
  // "fila_borrada" y dejan de figurar entre lo que hay que corregir (1-dic: la fila con el CUIL incompleto de una
  // persona seguía en "Dos documentos: revisar" después de corregirlo). Los contratos no se tocan.
  // 23-dic: sólo las de esta planilla (o sin dueña); las de otra planilla de esta fecha, no (ver deOtra).
  const borradas = filasBorradas(filas, mirarDuena ? new Map([...antes].filter(([, x]) => !deOtra(porId.get(x.contrato_id), x))) : antes);
  if (borradas.length) {
    const cuerpoB = borradas.map(x => ({ fecha, cuil: x.cuil, marca: null, resultado: 'fila_borrada', detalle: 'Ya no está en la planilla con ese CUIL (se corrigió el número o se borró la fila)', actualizado: ahora() }));
    if (conArea) await sbFetch(servicio, 'planilla_presentes?on_conflict=area,fecha,cuil', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates' }, body: cuerpoB.map(x => Object.assign({ area }, x)) });
    else await sbFetch(servicio, 'planilla_presentes?on_conflict=fecha,cuil', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates' }, body: cuerpoB });
  }
  // Lo que pasó con cada fila, para el panel.
  if (registro.length) {
    const filasReg = registro.map(({ fila, resultado, detalle, persona, contratoId }) => ({
      fecha, show: show || null, archivo_id: archivo || null, sector: fila.sector || null, cuil: fila.cuil, apellido: fila.apellido || null, nombre: fila.nombre || null,
      marca: fila.marca || null, persona_id: (persona && !persona.ambigua && persona.id) || null, contrato_id: contratoId || null, resultado, detalle, actualizado: ahora()
    }));
    // Con la columna "area", una fila por área, fecha y CUIL; sin ella (el SQL de Externos sin correr), como antes.
    let w;
    if (conArea) w = await sbFetch(servicio, 'planilla_presentes?on_conflict=area,fecha,cuil', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates' }, body: filasReg.map(x => Object.assign({ area }, x)) });
    else w = await sbFetch(servicio, 'planilla_presentes?on_conflict=fecha,cuil', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates' }, body: filasReg });
    guardado = !!(w && w.ok);
  }
  // La primera lectura del día del show quedó entera y guardada: la planilla ya está leída. Si no, la próxima vuelta
  // sigue siendo la primera (las «P» que traía siguen sin valer).
  if (primeraVez && completo && guardado) await anotarArchivo(servicio, { fecha, show, archivo, estado: 'visto', lista: lista() });
  else if ((salen.length || listaCambio) && !(await anotarArchivo(servicio, { fecha, show, archivo, estado: primeraVez ? 'leyendo' : (marcaArchivo && marcaArchivo.resultado) || 'visto', lista: lista() }))) cuenta.problemas++;
  return res.status(200).json(Object.assign({ ok: true, fecha, show: show || (conv && conv.nombre) || '', filas: filas.length }, cuenta, { borradas: borradas.length, cuiles: cuilesACorregir(filas, personas, ctx) }, primeraVez ? { primera_vez: true } : {},
    deOtraPlanilla ? { de_otra_planilla: deOtraPlanilla } : {}));
}
// La planilla de un show que todavía no fue (Arena): no se manda ni se anula nada, pero las «P» que trae quedan anotadas
// (ANTES_DEL_SHOW), sin marca. Las que estaban anotadas y ya no tienen la «P» quedan limpias, y las que ya no están en la
// planilla, «fila_borrada». Lo ya anotado no se escribe de nuevo. Devuelve si quedó todo guardado.
export async function anotarAntesDelShow(servicio, { fecha, show, archivo, area, filas, marcar, salteadas }) {
  const conMarca = !!(marcar && archivo), cols = archivo ? 'cuil,resultado,archivo_id' : 'cuil,resultado';
  const rp = await sbJson(servicio, conMarca ? `planilla_presentes?select=${cols},area&fecha=eq.${fecha}&area=in.(${area},${AREA_ARCHIVOS})` : `planilla_presentes?select=${cols}&fecha=eq.${fecha}&area=eq.${area}`);
  if (!rp.ok || !Array.isArray(rp.data)) return false;
  const vista = conMarca && rp.data.some(x => x.area === AREA_ARCHIVOS && x.cuil === claveArchivo(archivo) && x.resultado === 'visto');
  const antes = new Map(rp.data.filter(x => x.area !== AREA_ARCHIVOS).map(x => [x.cuil, x])), enPlanilla = new Set(filas.map(f => f.cuil)), ahora = new Date().toISOString();
  // 23-dic (Thomas; ver deOtra en el handler): lo que anotó otra planilla de esta fecha no se pisa ni se da de baja. Acá no
  // hay contratos: la dueña es la que escribió la fila. En salteadas.n, cuántos cambios no se hicieron por eso.
  const ajena = x => !!(archivo && x && x.archivo_id && x.archivo_id !== archivo), suyas = [...antes.values()].filter(x => !ajena(x));
  const anotada = cuil => (antes.get(cuil) || {}).resultado === ANTES_DEL_SHOW;
  const fila = (f, resultado, detalle, marca) => ({ area, fecha, show: show || null, archivo_id: archivo || null, sector: f.sector || null, cuil: f.cuil, apellido: f.apellido || null, nombre: f.nombre || null,
    marca, contrato_id: null, resultado, detalle, actualizado: ahora });
  const todos = filas.filter(f => f.marca === 'P' && !anotada(f.cuil)).map(f => fila(f, ANTES_DEL_SHOW, DETALLE_ANTES, null))
    .concat(filas.filter(f => f.marca !== 'P' && anotada(f.cuil)).map(f => fila(f, 'ausente', 'Sin marca', f.marca || null)));
  const cambios = todos.filter(x => !ajena(antes.get(x.cuil)));
  if (salteadas) salteadas.n = todos.length - cambios.length;
  const entera = filas.length > 0 && filas.length * 2 >= suyas.length;   // una lectura a medias no da de baja a nadie (como filasBorradas)
  const idas = !entera ? [] : suyas.filter(x => x.resultado === ANTES_DEL_SHOW && !enPlanilla.has(x.cuil))
    .map(x => ({ area, fecha, cuil: x.cuil, marca: null, resultado: 'fila_borrada', detalle: 'Ya no está en la planilla con ese CUIL (se corrigió el número o se borró la fila)', actualizado: ahora }));
  let ok = true;
  for (const lote of [cambios, idas]) {
    if (!lote.length) continue;
    const w = await sbFetch(servicio, 'planilla_presentes?on_conflict=area,fecha,cuil', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates' }, body: lote });
    if (!w.ok) ok = false;
  }
  // La planilla ya se leyó de esta fecha (21-dic): el día del show no va a ser «la primera vez». Sólo si lo de arriba quedó
  // guardado; si no se puede anotar, se contesta que no para que el script insista.
  if (ok && conMarca && !vista) ok = await anotarArchivo(servicio, { fecha, show, archivo, estado: 'visto' });
  return ok;
}
// Anota en planilla_presentes (área AREA_ARCHIVOS) que esa planilla se está leyendo por primera vez («leyendo») o que ya se
// leyó («visto») de esa fecha. Con lista (R2 del handler; ver listaDe), la lista. Devuelve si quedó guardado.
// Una lista vieja (sólo las traidas) que quedó vacía se borra, como antes; la de ahora queda aunque no tenga traidas.
export async function anotarArchivo(servicio, { fecha, show, archivo, estado, lista }) {
  if (!archivo) return false;
  const con = !!lista && (lista.completa || lista.traidas.size > 0);
  try {
    const w = await sbFetch(servicio, 'planilla_presentes?on_conflict=area,fecha,cuil', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates' },
      body: [{ area: AREA_ARCHIVOS, fecha, cuil: claveArchivo(archivo), show: show || null, archivo_id: archivo, marca: con ? 'traidas' : null, resultado: estado,
        detalle: con ? textoLista(lista) : null, actualizado: new Date().toISOString() }] });
    return !!(w && w.ok);
  } catch (_) { return false; }
}
// Las filas registradas de esa fecha que ya no vienen en la planilla. Sólo si el script mandó la planilla entera
// (al menos la mitad de lo que había): una lectura a medias no tiene que dar de baja a nadie.
export function filasBorradas(filas, antes) {
  const ahora = new Set((filas || []).map(f => f.cuil));
  if (!filas || !filas.length || filas.length * 2 < antes.size) return [];
  return [...antes.values()].filter(x => !ahora.has(x.cuil) && x.resultado !== 'fila_borrada');
}
