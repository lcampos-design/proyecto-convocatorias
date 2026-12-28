// Los contratos firmados, para guardarlos en el Drive compartido de RR. HH. (18-nov-2026).
//
// Pedido de Mercedes: "contratos: armar una carpeta de descarga y guardado automático cuando estén todos
// firmados, o a la 1:30, en el Drive de las compartidas, tanto del Arena como de Externos". Thomas: dentro de
// la carpeta compartida de Mercedes (las carpetas "CONTRATOS DIGITALES" que armó para el Arena y Externos).
//
// Lo llama el script de la planilla (apps-script/planilla-presentes.gs) con la clave de los presentes
// (PRESENTES_CLAVE). Devuelve los firmados después de "desde" (la hora de la firma), en orden y de a pocos,
// con el PDF; el script los guarda en <carpeta del área>/<show y fecha>/ y sigue desde el último.
// Sólo lee: no cambia nada en la base. Uno firmado hace menos de 10 minutos espera a la vuelta siguiente
// (el PDF se guarda unos segundos después de la firma).
//
// { area: 'arena' | 'externos' | 'espana', desde: ISO } → { ok, contratos: [{ id, carpeta_mes, carpeta_show,
//   archivo, firmado_at, pdf }], cursor, mas } (cursor: hasta dónde miró; el script sigue desde ahí)
// { area, desde, contar: true } → { ok, pendientes, carpetas: { "mes/show": n } } (sin los PDF).
// 10-dic (Thomas: «dejar los PDF en Drive, en todo caso anclar el link»): el script avisa dónde quedó cada uno.
// { enlaces: [{ id, link }] } → { ok, anotados } (guarda el link del Drive en contratos.pdf_drive; contratos-drive.sql)
// { area, desde, enlazar: true } → { ok, contratos: [{ id, firmado_at, anio, carpeta_show, archivo }], cursor, mas }
//   (los firmados que todavía no tienen el link, sin el PDF: para anotar el de los que ya estaban guardados).
// Arena son los de los shows del Arena y de "ambas áreas" (como el mail del contrato); Externos y España, los suyos.
// 23-dic, los contratos rehechos: si se borra un contrato firmado que ya estaba en el Drive y se rehace el de la misma persona
// y la misma fecha, el PDF nuevo se llama igual que el viejo. El script ahora pone en cada PDF el id de su contrato (en la
// descripción del archivo) y, si el del mismo nombre es de otro, guarda el nuevo aparte. Para eso:
// - En cada contrato de la lista, «borrados»: los firmados que se borraron (contratos_borrados) de la misma persona en el
//   mismo show, [{ id, firmado_at }] (sólo si hay alguno; el script de antes no lo mira).
//   23-dic (revisión): también los firmados que se anularon sin borrarlos ({ …, anulado: true }), y la huella de cada PDF
//   para que el script sepa de quién es un archivo del Drive que no lleva el id: «bytes» y «sha256» (el tamaño y el SHA-256
//   del PDF como queda en el Drive) en cada uno de «borrados» y en el contrato mismo. Sin la huella no van los «borrados».
// { reparar: true, area, desde } → { ok, candidatos: [{ id, firmado_at, pdf_drive, anio, carpeta_show, archivo, borrados,
//   bytes, sha256 }], cursor, mas }: los firmados con link que tienen un borrado o un anulado así, sin el PDF (para revisar
//   los que guardó el script de antes). Hasta 25 por pedido: si hay más, «mas» y el cursor en el último que va.
// { pdfs: [id…] } → { ok, contratos: [{ id, pdf }], sin_pdf: [id…], no_estan: [id…] }: hasta 8 por pedido y 3 MB.
// El script manda esos dos con «enlaces: []»: el servidor de antes los toma como un aviso de links vacío y no hace nada.
// 27-dic, Thomas: «contratos firmados de LEG: si son de Externos, en Externos; si no, en la carpeta de Servicios fijos». Va por
// el tipo de convocatoria, no por la empresa: los de los servicios fijos (esFijo: Teatro Colón y los «fijo_…»), de SBS o de
// LEG, a su carpeta. Lo pide sólo el script nuevo, cuando tiene la propiedad CARPETA_FIRMADOS_FIJOS:
// - { area: 'fijos', … }: sólo los de los servicios fijos. En la lista y en «contar», sólo los que todavía no tienen el link
//   del Drive: los que ya se guardaron (en la carpeta de Externos, hasta hoy) no se vuelven a guardar. La carpeta, una por
//   convocatoria (cada una es un mes) sin la lista de días: "Colón Fábrica · Enero 2027 - Contratos" (ver ubicacion). En cada
//   contrato va también «carpeta_externos», la de ese mismo contrato en Externos (con los días), para buscar lo que ya estaba.
// - { area: 'externos', fijos_aparte: true, … }: Externos sin los servicios fijos.
// Vale para la lista, «contar», «enlazar» y «reparar»; la respuesta lo repite («fijos_aparte: true»). Sin eso, 'externos' sigue
// trayendo también los fijos, como siempre (el script de antes no cambia en nada). El servidor de antes toma 'fijos' como
// 'arena' y contesta «area: 'arena'»: el script nuevo mira el área de la respuesta antes de guardar nada.

import crypto from 'crypto';
import { cvsHandler } from './_lib/cvs.js';
import { bbvaHandler } from './_lib/bbva.js';
import { recibosHandler } from './_lib/recibos.js';
import { esFijo } from './_lib/areas.js';

export const config = { maxDuration: 60 };

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const TZ = 'America/Argentina/Buenos_Aires';
const POR_PEDIDO = 8, TOPE_BYTES = 3000000;   // Vercel no deja contestar más de 4,5 MB

const LISTA = 'id,nombre,cuil,conv_id,fecha_show,fecha_firma,solo_documentos,convocatorias(nombre,area,fecha)';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const diaAR = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const limpio = s => String(s == null ? '' : s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();

// El área del contrato, por su show: Externos (y los servicios fijos, 9-dic) y España, las suyas; lo demás (Arena y
// "ambas"), Arena. 27-dic: con fijosAparte, los servicios fijos son 'fijos' (van a su carpeta).
export function areaDe(c, fijosAparte) {
  const a = String((c && c.convocatorias && c.convocatorias.area) || '').toLowerCase();
  if (esFijo(a)) return fijosAparte ? 'fijos' : 'externos';
  return a === 'externos' ? 'externos' : a === 'espana' ? 'espana' : 'arena';
}
// 27-dic: el área que pide el script y si los servicios fijos van aparte ('fijos', o 'externos' con «fijos_aparte: true»).
// Un área que no se conoce, como siempre: 'arena'.
export function areaPedida(cuerpo) {
  const area = ['arena', 'externos', 'espana', 'fijos'].includes(cuerpo && cuerpo.area) ? cuerpo.area : 'arena';
  return { area, aparte: area === 'fijos' || (area === 'externos' && !!cuerpo && cuerpo.fijos_aparte === true) };
}
const conAparte = (aparte, o) => (aparte ? Object.assign(o, { fijos_aparte: true }) : o);
// La fecha del contrato: la del show (por presente) o, si no, la primera del show; si no tiene, la de la firma.
export function fechaDe(c) {
  if (/^\d{4}-\d{2}-\d{2}/.test(String(c.fecha_show || ''))) return String(c.fecha_show).slice(0, 10);
  const fs = String((c.convocatorias && c.convocatorias.fecha) || '').split(',').map(x => x.trim()).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort();
  return fs[0] || (c.fecha_firma ? diaAR(new Date(c.fecha_firma)) : diaAR(new Date()));
}
// Dónde va y cómo se llama, como lo que RR. HH. ya guardaba a mano (18-nov):
//   Arena: "MARÍA BECERRA 13 /11" (una carpeta por fecha) · Externos y España: "Cancillería 08,09 /11 - Contratos"
//   (una por evento, con sus días del mes) · el archivo: "Nombre - Contrato 13-11.pdf" ("Documento" si es sólo eso).
// 27-dic: en la carpeta de los servicios fijos ('fijos'), una por convocatoria, sin la lista de días: "Colón Fábrica · Enero
// 2027 - Contratos". Si el nombre de la convocatoria no trae el mes y el año del contrato, se le agregan ("· enero 2027"; si
// trae uno solo, el que falta).
// El script le pone adelante el número que sigue ("01- …") si la carpeta todavía no está.
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const sinTildes = s => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function ubicacion(c, area) {
  const f = fechaDe(c), [a, m, d] = f.split('-');
  const nombreShow = limpio(String((c.convocatorias && c.convocatorias.nombre) || 'Sin show').split(' — ')[0]) || 'Sin show';
  const nombre = limpio(c.nombre) || 'Sin nombre';
  let carpeta;
  if ((area || areaDe(c)) === 'arena') carpeta = nombreShow.toUpperCase() + ' ' + d + ' /' + m;
  else if (area === 'fijos') {
    const mes = MESES[Number(m) - 1] || m, plano = sinTildes(nombreShow);
    const conMes = new RegExp('(^|[^a-z])' + mes + '([^a-z]|$)').test(plano), conAnio = new RegExp('(^|[^0-9])' + a + '([^0-9]|$)').test(plano);
    carpeta = nombreShow + (conMes && conAnio ? '' : conMes ? ' ' + a : conAnio ? ' · ' + mes : ' · ' + mes + ' ' + a) + ' - Contratos';
  } else {
    // El nombre sin los pedazos que son sólo fechas ("Cancillería · Palacio Libertad y UCA · 8 y 9 11"): los días ya van al final.
    const sinFechas = nombreShow.split(/\s+·\s+/).filter(p => !/^\d{1,2}(\s*(y|,|-|al|a)\s*\d{1,2})*(\s*[\/.-]?\s*\d{1,2})?(\s*[\/.-]\s*\d{2,4})?$/i.test(p.trim())).join(' · ') || nombreShow;
    const dias = String((c.convocatorias && c.convocatorias.fecha) || '').split(',').map(x => x.trim()).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x) && x.slice(0, 7) === f.slice(0, 7)).sort().map(x => x.slice(8));
    carpeta = sinFechas + ' ' + (dias.length ? [...new Set(dias)].join(',') : d) + ' /' + m + ' - Contratos';
  }
  return { anio: a, carpeta_show: carpeta, archivo: nombre + ' - ' + (c.solo_documentos ? 'Documento' : 'Contrato') + ' ' + d + '-' + m + '.pdf' };
}
// Lo que va al script de cada contrato: en 'fijos', también dónde estaría en Externos (con los días, como se guardaban).
const ubicacionDe = (c, area) => Object.assign(ubicacion(c, area), area === 'fijos' ? { carpeta_externos: ubicacion(c, 'externos').carpeta_show } : {});
export function sinPrefijo(pdf) { return String(pdf || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, ''); }

function claveOk(dada, esperada) {
  const a = Buffer.from(String(dada || '')), b = Buffer.from(String(esperada || ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function sb(servicio, ruta) {
  const r = await fetch(`${SB_URL}/rest/v1/${ruta}`, { headers: { apikey: servicio, Authorization: `Bearer ${servicio}` } });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (_) {}
  return { ok: r.ok, data: j };
}

// 23-dic: la misma persona en dos contratos: el DNI que lleva el CUIL o las palabras del nombre (sin tildes y en cualquier
// orden, como compara el script los nombres de los archivos). Revisión: el nombre vale aunque los dos CUIL no coincidan (un
// CUIL corregido en el rehecho, o alguien con el mismo nombre): uno de más no hace daño, porque el script no decide por esto
// sino por el id o por el contenido de cada archivo (la huella), y el de otra persona no coincide.
const nucleoDe = cuil => { const d = String(cuil || '').replace(/\D/g, ''); return d.length === 11 ? d.slice(2, 10) : d.length === 7 || d.length === 8 ? d : ''; };
const nombreClave = n => limpio(n).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(' ').filter(Boolean).sort().join(' ');
// Los anteriores (anteriores(): firmados que se borraron o se anularon) del mismo show (conv_id) y de la misma persona que el
// contrato c. La fecha no está en contratos_borrados: en el Arena cada show es una fecha; en un evento de Externos de varios
// días puede ser de otro día (el script lo resuelve con el contenido o las fechas de los archivos).
export function gemelos(c, borrados) {
  if (!c || !c.conv_id) return [];
  const nu = nucleoDe(c.cuil), nc = nombreClave(c.nombre);
  return (borrados || []).filter(d => d && d.conv_id === c.conv_id && d.contrato_id !== c.id && ((nu && nucleoDe(d.cuil) === nu) || (nc && nombreClave(d.nombre) === nc)));
}
// Los firmados que ya no valen, de los shows de convs (sin el texto ni el PDF):
// - los que estaban firmados cuando se borraron (contrato_borrar() deja la copia en contratos_borrados), también el firmado
//   que se anuló y después se borró;
// - 23-dic (revisión): los firmados que se anularon sin borrarlos (siguen en contratos, con la fecha de firma). El 7-dic
//   contratos-75-firmados.sql anuló así los firmados por $75 y la revisión automática les mandó el contrato nuevo, con la
//   misma fecha y el mismo nombre de archivo.
// De a 100 shows por pedido, para que la dirección no sea muy larga. Cada uno: { contrato_id, nombre, cuil, conv_id,
// fecha_firma, anulado, tabla, fila } (tabla y fila: dónde está su PDF). null si no se pudieron leer.
async function anteriores(servicio, convs) {
  const todos = [];
  const leer = async (ruta, cada) => {
    for (let pag = 0; pag < 20; pag++) {
      const r = await sb(servicio, `${ruta}&limit=1000&offset=${pag * 1000}`);
      if (!r.ok || !Array.isArray(r.data)) return false;
      r.data.forEach(d => todos.push(cada(d)));
      if (r.data.length < 1000) break;
    }
    return true;
  };
  for (let i = 0; i < convs.length; i += 100) {
    const estos = convs.slice(i, i + 100).join(',');
    const ok = await leer(`contratos_borrados?select=id,contrato_id,nombre,cuil,conv_id,fecha_firma&estado=in.(firmado,anulado)&fecha_firma=not.is.null&conv_id=in.(${estos})&order=borrado_at.asc,id.asc`,
      d => ({ contrato_id: d.contrato_id, nombre: d.nombre, cuil: d.cuil, conv_id: d.conv_id, fecha_firma: d.fecha_firma, anulado: false, tabla: 'contratos_borrados', fila: d.id }))
      && await leer(`contratos?select=id,nombre,cuil,conv_id,fecha_firma&estado=eq.anulado&fecha_firma=not.is.null&conv_id=in.(${estos})&order=fecha_firma.asc,id.asc`,
        d => ({ contrato_id: d.id, nombre: d.nombre, cuil: d.cuil, conv_id: d.conv_id, fecha_firma: d.fecha_firma, anulado: true, tabla: 'contratos', fila: d.id }));
    if (!ok) return null;
  }
  return todos;
}
// 23-dic (revisión): la huella de un PDF, para que el script sepa de quién es un archivo del Drive que no lleva el id (los
// que guardó el script de antes y los que sube RR. HH. a mano): el tamaño y el SHA-256 de los bytes, como quedan en el Drive.
// Con la fecha sola no alcanzaba: un PDF creado después de las dos firmas puede ser del anterior, y uno creado entre las dos,
// de otra persona con el mismo nombre.
function huellaDe(pdf) {
  const s = sinPrefijo(pdf);
  if (!s) return null;
  const b = Buffer.from(s, 'base64');
  return b.length ? { bytes: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') } : null;
}
// La huella del PDF de esas filas de la tabla, leídas de a 5 (cada PDF pesa cientos de KB; no sale de acá). { id: huella o
// null si no tiene el PDF }, o null si no se pudieron leer.
async function huellas(servicio, tabla, ids) {
  const de = {}, unicos = [...new Set(ids.map(String))];
  for (let i = 0; i < unicos.length; i += 5) {
    const r = await sb(servicio, `${tabla}?select=id,pdf_firmado&id=in.(${unicos.slice(i, i + 5).join(',')})`);
    if (!r.ok || !Array.isArray(r.data)) return null;
    r.data.forEach(x => { de[String(x.id)] = huellaDe(x.pdf_firmado); });
  }
  return de;
}
// A cada anterior de la lista, la huella de su PDF (d.huella: null si ya no lo tiene). false si no se pudieron leer.
async function conHuellas(servicio, lista) {
  for (const tabla of ['contratos_borrados', 'contratos']) {
    const estos = lista.filter(d => d.tabla === tabla);
    if (!estos.length) continue;
    const de = await huellas(servicio, tabla, estos.map(d => d.fila));
    if (!de) return false;
    estos.forEach(d => { d.huella = de[String(d.fila)] || null; });
  }
  return true;
}
// Lo que va al script de cada anterior: el id del contrato, cuándo se firmó, la huella de su PDF (si lo tiene) y si es un
// anulado que sigue en contratos (el script lo nombra «(contrato anulado)»; los de Borrados, «(contrato borrado)»).
const anteriorSale = d => Object.assign({ id: d.contrato_id, firmado_at: d.fecha_firma }, d.huella ? { bytes: d.huella.bytes, sha256: d.huella.sha256 } : {}, d.anulado ? { anulado: true } : {});
// En cada contrato de la lista, sus anteriores (si tiene), con la huella de cada PDF y la del suyo. Si algo no se puede leer,
// la lista sale como antes (sin «borrados»): el script guarda el nuevo con otro nombre en vez de renombrar el viejo.
async function sumarBorrados(servicio, contratos, filas) {
  try {
    const de = {}; filas.forEach(c => { de[c.id] = c; });
    const convs = [...new Set(contratos.map(x => de[x.id] && de[x.id].conv_id).filter(Boolean))];
    if (!convs.length) return;
    const bs = await anteriores(servicio, convs);
    if (!bs || !bs.length) return;
    const g = contratos.map(x => gemelos(de[x.id], bs)), usados = [...new Set(g.flat())];
    if (!usados.length || !(await conHuellas(servicio, usados))) return;
    contratos.forEach((x, i) => {
      const h = g[i].length ? huellaDe(x.pdf) : null;
      if (h) Object.assign(x, { borrados: g[i].map(anteriorSale), bytes: h.bytes, sha256: h.sha256 });
    });
  } catch (_) { /* sin los borrados */ }
}
// { reparar: true, area, desde }: los firmados con link del Drive que tienen un borrado o un anulado de la misma persona en
// el mismo show (los que el script de antes pudo haber dejado con el link del PDF del anterior: lo decide el script, mirando
// el archivo). De a TANDA en orden de firma, como «enlazar», y los anteriores sólo de los shows de esa tanda: cuando el
// script ya miró todo, cada pedido lee sólo lo firmado desde la vez anterior. cursor: hasta dónde miró. 23-dic (revisión):
// cada candidato lleva la huella de su PDF y de los de sus anteriores, que se leen acá: hasta 25 candidatos por pedido.
async function repararHandler(cuerpo, servicio, res) {
  const { area, aparte } = areaPedida(cuerpo);
  const desde = String(cuerpo.desde || '2026-01-01T00:00:00Z');
  if (isNaN(new Date(desde).getTime())) return res.status(400).json({ error: 'La fecha "desde" no es válida' });
  const hasta = new Date(Date.now() - 10 * 60000).toISOString(), TANDA = 300;
  const r = await sb(servicio, `contratos?select=${LISTA},pdf_drive&estado=eq.firmado&pdf_drive=not.is.null&fecha_firma=gt.${encodeURIComponent(desde)}&fecha_firma=lt.${encodeURIComponent(hasta)}&order=fecha_firma.asc,id.asc&limit=${TANDA}`);
  if (!r.ok) return res.status(500).json({ error: 'No se pudieron leer los contratos', detalle: (r.data && r.data.message) || '' });
  const todos = r.data || [], del = todos.filter(c => areaDe(c, aparte) === area), elegidos = [], TOPE_CANDIDATOS = 25;
  const convs = [...new Set(del.map(c => c.conv_id).filter(Boolean))];
  const bs = convs.length ? await anteriores(servicio, convs) : [];
  if (!bs) return res.status(500).json({ error: 'No se pudieron leer los contratos borrados' });
  let cursor = todos.length ? todos[todos.length - 1].fecha_firma : null, mas = todos.length === TANDA;
  for (const c of del) {
    const g = gemelos(c, bs);
    if (!g.length) continue;
    // Uno más de los que van: el pedido siguiente sigue desde el último que va.
    if (elegidos.length === TOPE_CANDIDATOS) { cursor = elegidos[TOPE_CANDIDATOS - 1].c.fecha_firma; mas = true; break; }
    elegidos.push({ c, g });
  }
  const hc = elegidos.length ? await huellas(servicio, 'contratos', elegidos.map(e => e.c.id)) : {};
  if (!hc || !(await conHuellas(servicio, [...new Set(elegidos.flatMap(e => e.g))]))) return res.status(500).json({ error: 'No se pudieron leer los PDF de los contratos rehechos' });
  const candidatos = elegidos.map(({ c, g }) => {
    const h = hc[String(c.id)];
    return Object.assign({ id: c.id, firmado_at: c.fecha_firma, pdf_drive: c.pdf_drive }, ubicacionDe(c, area), { borrados: g.map(anteriorSale) }, h ? { bytes: h.bytes, sha256: h.sha256 } : {});
  });
  return res.status(200).json(conAparte(aparte, { ok: true, area, candidatos, cursor, mas }));
}
// { pdfs: [id…] }: el PDF de esos firmados, de a pocos (Vercel no deja contestar más de 4,5 MB). El que no entra en los 3 MB
// queda para el pedido siguiente; sin_pdf: el PDF ya no está en la base; no_estan: no es un contrato firmado (o se borró).
async function pdfsHandler(cuerpo, servicio, res) {
  const ids = [...new Set(cuerpo.pdfs.map(String))].filter(x => UUID.test(x)).slice(0, POR_PEDIDO);
  if (!ids.length) return res.status(200).json({ ok: true, contratos: [], sin_pdf: [], no_estan: [] });
  const rp = await sb(servicio, `contratos?select=id,pdf_firmado&estado=eq.firmado&id=in.(${ids.join(',')})`);
  if (!rp.ok) return res.status(500).json({ error: 'No se pudieron leer los PDF', detalle: (rp.data && rp.data.message) || '' });
  const de = {}; (rp.data || []).forEach(x => { de[String(x.id).toLowerCase()] = sinPrefijo(x.pdf_firmado); });
  const contratos = [], sin_pdf = [], no_estan = [];
  let bytes = 0;
  for (const id of ids) {
    const pdf = de[id.toLowerCase()];
    if (pdf === undefined) no_estan.push(id);
    else if (!pdf) sin_pdf.push(id);
    else if (!contratos.length || bytes + pdf.length <= TOPE_BYTES) { bytes += pdf.length; contratos.push({ id, pdf }); }
  }
  return res.status(200).json({ ok: true, contratos, sin_pdf, no_estan });
}

export default async function handler(req, res) {
  // 7-dic: la mudanza de los CV al almacenamiento (api/_lib/cvs.js) va por acá, con ?cvs=1: Vercel no deja más de 12 funciones.
  if (/[?&]cvs=/.test(String(req.url || '')) || (req.query && req.query.cvs !== undefined)) return cvsHandler(req, res);
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Método no permitido' }); }
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '', clave = process.env.PRESENTES_CLAVE || '';
  if (!clave) return res.status(500).json({ error: 'Falta configurar PRESENTES_CLAVE en Vercel' });
  if (!claveOk(req.headers['x-clave'], clave)) return res.status(401).json({ error: 'Clave incorrecta' });
  if (!servicio) return res.status(500).json({ error: 'Falta configurar en Vercel la clave de Supabase' });
  let cuerpo;
  try { cuerpo = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (_) { return res.status(400).json({ error: 'El pedido no es JSON' }); }
  // 14-dic: los pedidos de cuenta en el BBVA, para la planilla del banco (api/_lib/bbva.js). Sólo lee.
  if (cuerpo.bbva) return bbvaHandler(cuerpo, servicio, res);
  // 21-dic: los recibos de sueldo que están en Drive, para el legajo (api/_lib/recibos.js). Guarda sólo el índice.
  if (cuerpo.recibos) return recibosHandler(cuerpo, servicio, res);
  // 23-dic: los contratos rehechos (ver arriba). Antes que «enlaces»: el script los manda con «enlaces: []».
  if (cuerpo.reparar) return repararHandler(cuerpo, servicio, res);
  if (Array.isArray(cuerpo.pdfs)) return pdfsHandler(cuerpo, servicio, res);
  // El link del Drive de los que el script acaba de guardar (o de encontrar ya guardados). No toca nada más del contrato.
  if (Array.isArray(cuerpo.enlaces)) {
    const validos = cuerpo.enlaces.filter(x => x && /^[\w-]{6,64}$/.test(String(x.id)) && /^https:\/\/drive\.google\.com\/[\w\-./?=&%]+$/.test(String(x.link))).slice(0, 300);
    let anotados = 0, detalle = '';
    for (let i = 0; i < validos.length; i += 10) {
      await Promise.all(validos.slice(i, i + 10).map(async x => {
        const r = await fetch(`${SB_URL}/rest/v1/contratos?id=eq.${encodeURIComponent(x.id)}&estado=eq.firmado`, { method: 'PATCH', headers: { apikey: servicio, Authorization: `Bearer ${servicio}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ pdf_drive: String(x.link) }) });
        if (r.ok) anotados++; else if (!detalle) detalle = (await r.text()).slice(0, 300);
      }));
    }
    return res.status(detalle && !anotados ? 500 : 200).json({ ok: !detalle || anotados > 0, anotados, recibidos: validos.length, detalle: /pdf_drive/.test(detalle) ? 'Falta correr contratos-drive.sql en Supabase (la columna pdf_drive)' : detalle });
  }
  const { area, aparte } = areaPedida(cuerpo);
  const desde = new Date(cuerpo.desde || '2026-01-01T00:00:00Z');
  if (isNaN(desde.getTime())) return res.status(400).json({ error: 'La fecha "desde" no es válida' });
  const hasta = new Date(Date.now() - 10 * 60000).toISOString();
  // 27-dic: los de los servicios fijos, sólo si todavía no tienen el link del Drive (los ya guardados con Externos quedan ahí).
  const base = `estado=eq.firmado&pdf_firmado=not.is.null${area === 'fijos' ? '&pdf_drive=is.null' : ''}&fecha_firma=gt.${encodeURIComponent(cuerpo.desde || desde.toISOString())}&fecha_firma=lt.${encodeURIComponent(hasta)}`;

  // Los firmados que todavía no tienen anotado el link del Drive (sin el PDF): el script busca el archivo ya guardado.
  if (cuerpo.enlazar) {
    const TANDA = 300;
    const r = await sb(servicio, `contratos?select=${LISTA}&estado=eq.firmado&pdf_drive=is.null&fecha_firma=gt.${encodeURIComponent(cuerpo.desde || desde.toISOString())}&fecha_firma=lt.${encodeURIComponent(hasta)}&order=fecha_firma.asc,id.asc&limit=${TANDA}`);
    if (!r.ok) return res.status(500).json({ error: /pdf_drive/.test(JSON.stringify(r.data || '')) ? 'Falta correr contratos-drive.sql en Supabase (la columna pdf_drive)' : 'No se pudieron leer los contratos', detalle: (r.data && r.data.message) || '' });
    const todos = r.data || [];
    return res.status(200).json(conAparte(aparte, { ok: true, area, contratos: todos.filter(c => areaDe(c, aparte) === area).map(c => Object.assign({ id: c.id, firmado_at: c.fecha_firma }, ubicacionDe(c, area))), cursor: todos.length ? todos[todos.length - 1].fecha_firma : null, mas: todos.length === TANDA }));
  }

  if (cuerpo.contar) {
    const r = await sb(servicio, `contratos?select=${LISTA}&${base}&order=fecha_firma.asc&limit=5000`);
    if (!r.ok) return res.status(500).json({ error: 'No se pudieron leer los contratos', detalle: (r.data && r.data.message) || '' });
    const carpetas = {}, del = (r.data || []).filter(c => areaDe(c, aparte) === area);
    del.forEach(c => { const u = ubicacion(c, area), k = u.anio + ' · ' + u.carpeta_show; carpetas[k] = (carpetas[k] || 0) + 1; });
    return res.status(200).json(conAparte(aparte, { ok: true, area, pendientes: del.length, carpetas }));
  }

  // Primero, los que siguen (sin los PDF), y de ésos los del área; después, los PDF de esos pocos.
  const VENTANA = 200;
  const rl = await sb(servicio, `contratos?select=${LISTA}&${base}&order=fecha_firma.asc,id.asc&limit=${VENTANA}`);
  if (!rl.ok) return res.status(500).json({ error: 'No se pudieron leer los contratos', detalle: (rl.data && rl.data.message) || '' });
  const lista = rl.data || [], toca = [];
  let cursor = null, i = 0;
  for (; i < lista.length && toca.length < POR_PEDIDO; i++) { if (areaDe(lista[i], aparte) === area) toca.push(lista[i]); else cursor = lista[i].fecha_firma; }
  if (!toca.length) return res.status(200).json(conAparte(aparte, { ok: true, area, contratos: [], cursor, mas: lista.length === VENTANA }));
  const rp = await sb(servicio, `contratos?select=id,pdf_firmado&id=in.(${toca.map(c => c.id).join(',')})`);
  if (!rp.ok) return res.status(500).json({ error: 'No se pudieron leer los PDF', detalle: (rp.data && rp.data.message) || '' });
  const pdfDe = {}; (rp.data || []).forEach(x => { pdfDe[x.id] = sinPrefijo(x.pdf_firmado); });
  const contratos = [];
  let bytes = 0;
  for (const c of toca) {
    const pdf = pdfDe[c.id] || '';
    if (contratos.length && bytes + pdf.length > TOPE_BYTES) break;
    bytes += pdf.length;
    contratos.push(Object.assign({ id: c.id, firmado_at: c.fecha_firma, pdf }, ubicacionDe(c, area)));
  }
  // 23-dic: a cada uno, los firmados que se borraron o se anularon de la misma persona en el mismo show (si hay), con la huella.
  await sumarBorrados(servicio, contratos, toca);
  // Se sigue desde el último que va (los de otra área anteriores ya quedaron mirados).
  cursor = contratos[contratos.length - 1].firmado_at;
  return res.status(200).json(conAparte(aparte, { ok: true, area, contratos, cursor, mas: contratos.length < toca.length || i < lista.length || lista.length === VENTANA }));
}
