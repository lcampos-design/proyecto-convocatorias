// Los recibos de sueldo, en el legajo de cada persona (21-dic-2026).
//
// Thomas: «que dentro de legajos se puedan incorporar los recibos de sueldo de cada uno que están en Drive… que no
// estén cargados en el disco, que quede todo en Drive, pero que se pueda hacer visible».
//
// Los PDF no salen de Drive. El script de Google (apps-script/planilla-presentes.gs, «leer_recibos») abre cada uno ahí
// y manda sólo de quién es cada hoja: el CUIL, el mes y el CUIT de la empresa que trae el recibo. Acá se guarda ese
// índice (recibos.sql) con el código del archivo; el legajo muestra la lista y «Ver» abre el archivo en Drive, que lo
// deja ver a quien ya tiene permiso sobre la carpeta. Ni el texto ni los importes pasan por acá.
//
// No es una función aparte (Vercel admite 12): la atiende api/contratos-firmados.js cuando el pedido trae { recibos },
// con la misma clave (PRESENTES_CLAVE).
//   { recibos: 'que', raices: [carpetas], forzar, todo, contar } → { ok, listar: [{ id, nombre }], leer: [{ id, nombre, tam }], quedan: { carpetas, archivos, rotos } }
//   { recibos: 'carpeta', id, nombre, carpetas: [{ id, nombre, creada }], archivos: [{ id, nombre, tam, mod, creada }] } | { recibos: 'carpeta', id, error }
//   { recibos: 'leidos', archivos: [{ id, hojas, filas: [{ h, c, n, p, e, f }] } | { id, error }] } → { ok, archivos, filas, fallas }
// Qué carpetas se miran y qué archivos se leen primero lo decide la base (recibos_que); desde el 23-dic, antes van los
// del Corporativo (más abajo). El mes sale del recibo; si no lo dice, del nombre del archivo o de su carpeta
// («11-2026», «9. Noviembre duplicado 2026»). La empresa, del nombre («SBS», «LEG»); en el legajo se completa por el
// CUIT de la empresa.

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const ID = /^[A-Za-z0-9_-]{10,80}$/;
const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
const sinTildes = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export function cuilValido(c) {
  c = String(c == null ? '' : c);
  if (!/^\d{11}$/.test(c)) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let s = 0;
  for (let i = 0; i < 10; i++) s += pesos[i] * Number(c[i]);
  const r = 11 - (s % 11);
  return (r === 11 ? 0 : r) === Number(c[10]);
}
// Un mes razonable para un recibo: desde 2015 y hasta el año que viene.
export function mesOk(ym, hoy) {
  const m = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(String(ym || ''));
  return !!m && Number(m[1]) >= 2015 && Number(m[1]) <= (hoy || new Date()).getUTCFullYear() + 1;
}
// El mes que dice un nombre de archivo o de carpeta: «Recibos SBS 11-2026 199-398», «9. Noviembre duplicado 2026»,
// «RECIBOS CONVENIO DICIEMB 2025 DUPLICADOS-1066». Devuelve 'AAAA-MM' o null.
export function periodoDeTexto(t) {
  const s = sinTildes(t).toUpperCase().replace(/\.PDF$/, '');
  const n = /(?:^|[^0-9])(0?[1-9]|1[0-2])\s*[-\/_.]\s*(20\d{2})(?![0-9])/.exec(s);
  if (n) return n[2] + '-' + ('0' + n[1]).slice(-2);
  const a = /(?:^|[^0-9])(20\d{2})\s*[-\/_.]\s*(0[1-9]|1[0-2])(?![0-9])/.exec(s);
  if (a) return a[1] + '-' + a[2];
  const re = /(?:^|[^A-Z])([A-Z]{3,})\.?(?:\s+(?:DE|DEL|DUPLICADO|DUPLICADOS))*\s*[-_]?\s*(20\d{2})(?![0-9])/g;
  let m;
  while ((m = re.exec(s))) {
    const w = m[1], i = w === 'SET' || w === 'SETIEMBRE' ? 8 : MESES.findIndex(x => x.startsWith(w));
    if (i >= 0) return m[2] + '-' + ('0' + (i + 1)).slice(-2);
    re.lastIndex = m.index + 1;   // la palabra no era un mes: se sigue desde la letra siguiente
  }
  return null;
}
export function empresaDeTexto(t) {
  const s = ' ' + sinTildes(t).toUpperCase().replace(/[^A-Z0-9]+/g, ' ') + ' ';
  return s.includes(' SBS ') ? 'SBS' : s.includes(' LEG ') ? 'LEG' : null;
}
// Del nombre del archivo y, si no, de sus carpetas, de la más cercana a la más lejana.
export function pistas(nombre, ruta) {
  const partes = [String(nombre || '')].concat(String(ruta || '').split(' / ').reverse());
  let periodo = null, empresa = null;
  for (const x of partes) { if (!periodo) periodo = periodoDeTexto(x); if (!empresa) empresa = empresaDeTexto(x); }
  return { periodo, empresa };
}
// Las filas a guardar de un archivo leído: sólo las hojas con un CUIL de persona válido (y uno solo).
// El mes: el que dice el recibo si dice uno solo; si no, el del nombre; si el recibo nombra varios y el nombre no
// ayuda, el último.
export function filasDe(a, info, hoy) {
  const p = pistas(info && info.nombre, info && info.ruta), pista = mesOk(p.periodo, hoy) ? p.periodo : null;
  const hojas = Math.max(0, Math.min(20000, Math.floor(Number(a.hojas) || 0)));
  const vistas = new Set(), filas = [];
  (Array.isArray(a.filas) ? a.filas : []).slice(0, 20000).forEach(f => {
    const h = Math.floor(Number(f && f.h) || 0), c = String((f && f.c) || '');
    if (h < 1 || h > Math.max(hojas, 1) || vistas.has(h) || !cuilValido(c) || !/^(20|23|24|27)/.test(c)) return;
    vistas.add(h);
    const ps = (Array.isArray(f.p) ? f.p : []).map(String).filter(x => mesOk(x, hoy)).slice(0, 12).sort();
    const mes = ps.length === 1 ? ps[0] : pista && (!ps.length || ps.includes(pista)) ? pista : ps.length ? ps[ps.length - 1] : pista;
    const e = String((f && f.e) || '');
    filas.push({ h, cuil: c, periodo: mes ? mes + '-01' : null, empresa: p.empresa, cuit: cuilValido(e) && /^(30|33|34)/.test(e) ? e : null, huella: /^[0-9a-f]{16}$/.test(String((f && f.f) || '')) ? f.f : null });
  });
  return { id: a.id, hojas, filas };
}

async function rpc(servicio, fn, args) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: servicio, Authorization: `Bearer ${servicio}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (_) {}
  return { ok: r.ok, status: r.status, data: j };
}
const fecha = s => { const t = Date.parse(String(s || '')); return isNaN(t) ? null : new Date(t).toISOString(); };
const texto = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
function falla(res, r, que) {
  const d = JSON.stringify((r && r.data) || '');
  const sinSql = (r && r.status === 404) || /PGRST202|recibos_|does not exist|schema cache/i.test(d);
  return res.status(500).json({ ok: false, error: sinSql ? 'Falta correr recibos.sql en Supabase' : 'No se pudo ' + que, detalle: sinSql ? '' : d.slice(0, 300) });
}

// ── 23-dic: primero, los recibos del Corporativo ──
// Thomas: en Legajos › Corporativo nadie tenía recibos todavía. El script lee primero lo último que se subió y lo último
// son miles de recibos sueltos de los eventuales (octubre y noviembre, partidos a mano el 22-dic, sin el nombre de la
// persona en el archivo): a ese ritmo, los del Corporativo («RECIBO SUELDO NOVIEMBRE 2026 - APELLIDO NOMBRE.pdf») iban a
// llegar en unas dos semanas. Ahora, al contestar «que», van primero los PDF pendientes que tienen en el nombre el de
// alguien de la lista del Corporativo y después lo de siempre (recibos_que), con sus mismos topes: hasta 60 y 30 MB
// (siempre al menos uno), sin repetidos. Sin SQL nuevo: con la clave del servidor se lee la lista y, de los pendientes,
// sólo los que pueden coincidir (un pedido; unos pocos si la lista es muy larga).
// Si algo de esto falla o tarda más de 5 segundos (no está la tabla, la base contesta mal, no hay nadie en la lista), va
// lo de recibos_que tal cual: la lectura de siempre no se frena ni cambia. Tampoco se busca en «contar», ni mientras haya
// carpetas para mirar (el script no lee nada hasta que no queda ninguna).
// Se adelanta sólo lo que nunca se intentó leer: sin leer, sin marcar como faltante y sin intentos (un archivo así
// también está pendiente para recibos_que, con «forzar» o sin), lo último que se subió primero, como ahí. Lo que ya
// falló una vez (un PDF dañado, uno de más de 40 MB, uno grande que no se terminó de leer) va en su lugar de siempre,
// también con «forzar». Adelante, cortaba la lectura: en una misma vuelta el script no vuelve a probar lo que ya probó
// y, si «que» le trae sólo eso, la termina; uno de esos que por sí solo llena los 30 MB la cortaba cada vez, sin leer
// nada más (cada hora, hasta su tercer intento; con «leer_recibos» a mano, siempre). Tampoco se adelanta lo ya leído
// que cambió en Drive (en el pedido a la base no se pueden comparar dos columnas): va en su lugar de siempre.
// Y van de a 4, con uno de los de siempre en el medio y sin quedar al final de una respuesta (mezclar, más abajo): el
// script corta la vuelta con 5 archivos fallados seguidos, así que si los del Corporativo fallaran (PDF dañados, por
// ejemplo), la lectura de los demás sigue.
//
// De quién puede ser un archivo, por su nombre: sin mayúsculas ni tildes, por palabras, en cualquier orden. Del nombre de
// la persona no cuentan las partículas (de, del, la, y…) ni las iniciales. Alcanza con que el archivo tenga dos palabras
// de su nombre, o todas si tiene una o dos. Lo que dice cualquier recibo (recibo, sueldo, el mes, el año, SBS, LEG,
// duplicado…) no es el nombre de nadie: sólo con eso no alcanza; pero si alguien se llama como un mes (Julio, Abril), esa
// palabra cuenta. Que se adelante el recibo de un eventual que se llama igual o parecido no hace daño (igual se iba a
// leer); que se escape uno del Corporativo, sí.
const CORP_ESPERA = 5000;   // lo que se espera cada pedido de esto a la base: si tarda más, va lo de siempre
const CORP_TOPE = 300;      // cuántos pendientes que pueden ser del Corporativo se traen por pedido
const CORP_LARGO = 5700;    // el largo de lo que se le pregunta en cada pedido: con lo demás, la dirección queda por debajo
                            // de las 6.000 letras (la base no acepta direcciones muy largas)
const CORP_PEDIDOS = 4;     // cuántos pedidos como mucho, si la lista es muy larga (con 22 personas alcanza con uno)
const SEGUIDOS = 4;         // cuántos del Corporativo seguidos, como mucho, mientras haya de los de siempre
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'lo', 'le', 'el', 'y', 'e', 'i', 'da', 'das', 'do', 'dos', 'di', 'du', 'van', 'von', 'der', 'den']);
const DE_RECIBO = new Set(['recibo', 'recibos', 'sueldo', 'sueldos', 'haberes', 'liquidacion', 'duplicado', 'duplicados', 'original', 'firmado',
  'copia', 'pdf', 'sac', 'aguinaldo', 'vacaciones', 'final', 'quincena', 'mensual', 'mensuales', 'mes', 'ano', 'bono', 'ajuste', 'sbs', 'leg',
  'srl', 'sas', 'convenio', 'fuera', 'contratados', 'eventuales', 'indeterminados', 'parte', 'pagina', 'hoja']);
const MESES_MIN = MESES.map(m => m.toLowerCase()).concat('setiembre');
// Una palabra que dice cualquier recibo: un número (el año, el mes, las hojas), el mes o su comienzo («dic»), la empresa…
const deRecibo = w => /\d/.test(w) || DE_RECIBO.has(w) || (w.length >= 3 && MESES_MIN.some(m => m.startsWith(w)));
const pegar = l => l.map(x => x[0]).join('');
// Una letra que del otro lado puede tener tilde o ser ñ: las vocales, la n y las que en la lista tienen tilde.
const libre = x => x[1] || 'aeioun'.includes(x[0]);

// Un texto, en palabras: de cada una, sus letras sin tilde ([letra, si tenía tilde o era ñ]) y dónde tenía apóstrofo.
function partir(s) {
  const out = []; let p = null;
  for (const ch of String(s == null ? '' : s).normalize('NFC').toLowerCase()) {
    const b = sinTildes(ch);
    if (/^[a-z0-9]$/.test(b)) { if (!p) out.push(p = { l: [], cortes: [] }); p.l.push([b, b !== ch]); }
    else if (p && /^[\u0300-\u036f]$/.test(ch)) p.l[p.l.length - 1][1] = true;
    else if (p && /^['’‘´`]$/.test(ch)) p.cortes.push(p.l.length);
    else p = null;
  }
  return out;
}
// Los pedazos de una palabra con apóstrofo: d'angelo → d, angelo.
function pedazos(p) {
  const r = []; let a = 0;
  for (const c of p.cortes.concat(p.l.length)) { if (c > a) r.push(p.l.slice(a, c)); a = c; }
  return r;
}
// Las palabras del nombre de un archivo (ahí el apóstrofo separa, como un espacio).
function palabrasDeArchivo(nombre) {
  const ws = new Set();
  for (const p of partir(String(nombre == null ? '' : nombre).replace(/\.pdf\s*$/i, ''))) for (const t of pedazos(p)) ws.add(pegar(t));
  return ws;
}
// Cómo se busca una palabra en la base, con ilike («_» es una letra cualquiera, con tilde o sin): con tres letras fijas o
// más, con las vocales y la n libres («gomez» → g_m_z); si no, libres las que en la lista tienen tilde o ñ («inés» →
// in_s) o, si no tiene ninguna, de a una: la tilde puede estar en cualquier vocal y la ñ en cualquier n («sosa» → s_sa,
// sos_). Y, mientras queden tres letras fijas, la tilde y la ñ juntas, si en la lista falta una de las dos o las dos: una
// vocal con una n de las que van antes de una vocal, que es donde puede ir una ñ («nunez» → __nez, n__ez, _un_z, nu__z;
// «nuñez» → n__ez, nu__z). 23-dic: con «Nunez» o «Nuñez» en la lista, el archivo que decía «NÚÑEZ» no aparecía (dos
// letras distintas en una palabra corta: pasaba con Núñez, Ibáñez y Yáñez).
function variantes(l) {
  if (l.filter(x => !libre(x)).length >= 3) return [l.map(x => (libre(x) ? '_' : x[0])).join('')];
  const vocal = i => 'aeiou'.includes(l[i][0]), ene = i => l[i][0] === 'n' && i + 1 < l.length && vocal(i + 1);
  const marcadas = [], otras = [];
  l.forEach((x, i) => { if (x[1]) marcadas.push(i); else if (libre(x)) otras.push(i); });
  // Cada variante, por las letras que van libres: las de siempre y, aparte, la tilde con la ñ.
  const vs = marcadas.length ? [marcadas] : otras.map(i => [i]), juntas = [];
  const tilde = marcadas.some(vocal), enie = marcadas.some(i => l[i][0] === 'n');
  if (!marcadas.length) otras.filter(vocal).forEach(i => otras.filter(ene).forEach(j => juntas.push([i, j])));
  else if (enie && !tilde) otras.filter(vocal).forEach(i => juntas.push(marcadas.concat(i)));
  else if (tilde && !enie) otras.filter(ene).forEach(i => juntas.push(marcadas.concat(i)));
  juntas.forEach(v => { if (l.length - v.length >= 3) vs.push(v); });
  // Sin las que ya entran en otra («n_nez» entra en «n__ez»).
  const out = vs.filter(v => !vs.some(o => o.length > v.length && v.every(i => o.includes(i))))
    .map(v => l.map((x, i) => (v.includes(i) ? '_' : x[0])).join(''));
  return out.length ? [...new Set(out)] : [pegar(l)];
}
// Una persona de la lista: sus palabras (la que tiene apóstrofo, junta o en pedazos), cuántas tienen que estar y qué se
// le pregunta a la base (un archivo suyo tiene dos de esas palabras, o la única, como pedazo del nombre y con cualquier
// tilde). Hasta 6 palabras.
function personaDe(nombre) {
  const grupos = [], vistas = new Set(), sirve = t => t.length >= 2 && !PARTICULAS.has(pegar(t)) && !/^\d+$/.test(pegar(t));
  for (const p of partir(nombre)) {
    const w = pegar(p.l), partes = (p.cortes.length ? pedazos(p) : [p.l]).filter(sirve);
    if (!partes.length || !sirve(p.l) || vistas.has(w)) continue;
    vistas.add(w);
    const alts = [...new Set([w].concat(partes.map(pegar)))];
    const ilikes = [...new Set([].concat(...partes.map(variantes)))].map(v => 'nombre.ilike.*' + v + '*');
    grupos.push({ alts, deRecibo: alts.every(deRecibo), filtro: ilikes.length > 1 ? 'or(' + ilikes.join(',') + ')' : ilikes[0] });
    if (grupos.length === 6) break;
  }
  if (!grupos.length) return null;
  const filtros = grupos.length === 1 ? [grupos[0].filtro] : [];
  for (let i = 0; i < grupos.length; i++) for (let j = i + 1; j < grupos.length; j++) filtros.push('and(' + grupos[i].filtro + ',' + grupos[j].filtro + ')');
  return { grupos, basta: Math.min(2, grupos.length), propias: grupos.some(g => !g.deRecibo), filtro: filtros.join(',') };
}
// Si un archivo (las palabras de su nombre) puede ser de la persona.
function esDe(p, ws) {
  let n = 0, propia = false;
  for (const g of p.grupos) if (g.alts.some(a => ws.has(a))) { n++; if (!g.deRecibo) propia = true; }
  if (n < p.basta) return false;
  if (p.propias) return propia;                                    // con sólo lo que dice cualquier recibo no alcanza
  return p.grupos.length > 1 || [...ws].some(w => !deRecibo(w));     // se llama «Abril» y nada más: algo más tiene que haber
}
// Las preguntas a la base: las personas, en tandas que entren en una dirección; las de una sola palabra, aparte (pueden
// traer muchos pendientes que no son de ellas: así no tapan a las demás).
function pedidosDe(personas) {
  const out = [];
  for (const lista of [personas.filter(p => p.grupos.length > 1), personas.filter(p => p.grupos.length === 1)]) {
    let f = '';
    for (const p of lista) {
      if (p.filtro.length > CORP_LARGO) continue;
      if (f && f.length + 1 + p.filtro.length > CORP_LARGO) { out.push(f); f = ''; }
      f = f ? f + ',' + p.filtro : p.filtro;
    }
    if (f) out.push(f);
  }
  return out.slice(0, CORP_PEDIDOS);
}
// Los pendientes que pueden ser de alguien de la lista y nunca se intentaron leer (lo que ya falló va en su lugar de
// siempre: más arriba), en el orden de recibos_que: lo último que se subió primero.
const pendientes = f => 'recibos_archivos?select=id,nombre,tam,creada&falta_at=is.null&leido_at=is.null&intentos=eq.0' +
  '&or=(' + f + ')&order=creada.desc.nullslast,id.asc&limit=' + CORP_TOPE;
async function leerSb(servicio, ruta) {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/${ruta}`, { headers: { apikey: servicio, Authorization: `Bearer ${servicio}` }, signal: AbortSignal.timeout(CORP_ESPERA) });
    if (!r.ok) return null;
    const j = JSON.parse(await r.text());
    return Array.isArray(j) ? j : null;
  } catch (_) { return null; }
}
// Lo que contestó recibos_que, con los del Corporativo adelante (null si no hay ninguno, o si algo falló: va tal cual).
async function conCorporativo(servicio, data, lista) {
  const base = Array.isArray(data.leer) ? data.leer : null;
  if (!base || !base.length || !Array.isArray(data.listar) || data.listar.length) return null;
  const filas = await lista;
  if (!filas) return null;
  const personas = [], vistas = new Set();
  for (const x of filas) { const p = personaDe(x && x.nombre); if (p && !vistas.has(p.filtro)) { vistas.add(p.filtro); personas.push(p); } }
  const pedidos = pedidosDe(personas);
  if (!pedidos.length) return null;
  const rs = await Promise.all(pedidos.map(f => leerSb(servicio, pendientes(f))));
  if (rs.some(x => !x)) return null;
  const vistos = new Set(), prio = [];
  for (const a of [].concat(...rs)) {
    if (!a || typeof a.id !== 'string' || vistos.has(a.id)) continue;
    vistos.add(a.id);
    const ws = palabrasDeArchivo(a.nombre);
    if (personas.some(p => esDe(p, ws))) prio.push(a);
  }
  if (!prio.length) return null;
  // En el orden de recibos_que: lo último que se subió primero (sin fecha, al final).
  const t = a => { const v = Date.parse(a.creada || ''); return isNaN(v) ? -Infinity : v; };
  prio.sort((a, b) => t(b) - t(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return mezclar(prio.map(a => ({ id: a.id, nombre: a.nombre, tam: a.tam })), base);
}
// Los del Corporativo adelante, de a SEGUIDOS con uno de los de siempre en el medio, y después lo demás de siempre, sin
// repetir; con los topes de recibos_que: hasta 60 y 30 MB (siempre al menos uno). Mientras queden de los de siempre,
// uno del Corporativo entra sólo si después de él todavía entra el de siempre que le sigue, también el primero; si no,
// queda para el «que» siguiente y se sigue con los de siempre. Así la respuesta termina con uno de los de siempre y la
// siguiente no sigue la fila de los del Corporativo (23-dic: con 5 del Corporativo dañados de 8 MB entraban 3, la
// respuesta siguiente empezaba con los otros 2 y eran 5 fallados seguidos: la vuelta se cortaba sin leer nada más; y
// con uno de los de siempre de 30 MB primero, cada respuesta era un solo recibo del Corporativo: con 5 dañados, igual).
// El del Corporativo que no deja lugar para el de siempre que sigue (30 MB o casi) no se adelanta: va en su lugar.
function mezclar(prio, base) {
  const ids = new Set(prio.map(a => a.id)), resto = base.filter(a => !(a && ids.has(a.id))), leer = [];
  const peso = a => Math.max(0, Number(a && a.tam) || 0);
  let i = 0, j = 0, seguidos = 0, acum = 0;
  while (leer.length < 60 && (i < prio.length || j < resto.length)) {
    const delCorp = i < prio.length && (seguidos < SEGUIDOS || j >= resto.length), a = delCorp ? prio[i++] : resto[j++], t = peso(a);
    if (delCorp && j < resto.length && (leer.length + 2 > 60 || acum + t + peso(resto[j]) > 30000000)) continue;
    if (leer.length && acum + t > 30000000) break;
    leer.push(a); acum += t; seguidos = delCorp ? seguidos + 1 : 0;
  }
  return leer;
}

export async function recibosHandler(cuerpo, servicio, res) {
  const que = String(cuerpo.recibos || '');

  if (que === 'que') {
    const raices = (Array.isArray(cuerpo.raices) ? cuerpo.raices : []).map(String).filter(x => ID.test(x)).slice(0, 10);
    if (!raices.length) return res.status(400).json({ ok: false, error: 'Falta la carpeta de los recibos' });
    const contar = cuerpo.contar === true;
    // 23-dic: la lista del Corporativo, a la vez, para adelantar sus recibos (más arriba). En «contar» no hace falta.
    const lista = contar ? null : leerSb(servicio, 'corporativo?select=nombre&limit=500');
    const r = await rpc(servicio, 'recibos_que', { p: { raices, forzar: cuerpo.forzar === true, todo: cuerpo.todo === true, contar } });
    if (!r.ok || !r.data) return falla(res, r, 'preguntar qué leer');
    const leer = lista && r.data.ok === true ? await conCorporativo(servicio, r.data, lista).catch(() => null) : null;
    return res.status(200).json(leer ? Object.assign({}, r.data, { leer }) : r.data);
  }

  if (que === 'carpeta') {
    const id = String(cuerpo.id || '');
    if (!ID.test(id)) return res.status(400).json({ ok: false, error: 'Falta la carpeta' });
    let p;
    if (cuerpo.error) p = { id, error: texto(cuerpo.error, 300) || 'no se pudo abrir' };
    else {
      const carpetas = (Array.isArray(cuerpo.carpetas) ? cuerpo.carpetas : []).filter(x => x && ID.test(String(x.id))).slice(0, 2000)
        .map(x => ({ id: String(x.id), nombre: texto(x.nombre, 200), creada: fecha(x.creada) }));
      const archivos = (Array.isArray(cuerpo.archivos) ? cuerpo.archivos : []).filter(x => x && ID.test(String(x.id))).slice(0, 20000)
        .map(x => ({ id: String(x.id), nombre: texto(x.nombre, 300), tam: Math.max(0, Math.floor(Number(x.tam) || 0)), modif: fecha(x.mod), creada: fecha(x.creada) }));
      p = { id, nombre: texto(cuerpo.nombre, 200), carpetas, archivos, parcial: cuerpo.parcial === true };
    }
    const r = await rpc(servicio, 'recibos_carpeta', { p });
    if (!r.ok || !r.data) return falla(res, r, 'guardar la carpeta');
    return res.status(r.data.ok === false ? 404 : 200).json(r.data);
  }

  if (que === 'leidos') {
    const lista = (Array.isArray(cuerpo.archivos) ? cuerpo.archivos : []).filter(a => a && ID.test(String(a.id))).slice(0, 80);
    if (!lista.length) return res.status(200).json({ ok: true, archivos: 0, filas: 0, fallas: 0 });
    const ri = await rpc(servicio, 'recibos_info', { p_ids: lista.map(a => String(a.id)) });
    if (!ri.ok || !Array.isArray(ri.data)) return falla(res, ri, 'leer los archivos');
    const info = new Map(ri.data.map(x => [x.id, x])), hoy = new Date();
    const archivos = lista.filter(a => info.has(String(a.id))).map(a => a.error ? { id: String(a.id), error: texto(a.error, 300) || 'no se pudo leer' } : filasDe(Object.assign({}, a, { id: String(a.id) }), info.get(String(a.id)), hoy));
    const r = await rpc(servicio, 'recibos_guardar', { p: { archivos } });
    if (!r.ok || !r.data) return falla(res, r, 'guardar lo leído');
    return res.status(200).json(r.data);
  }

  return res.status(400).json({ ok: false, error: 'Pedido de recibos desconocido' });
}
