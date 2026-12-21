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
// Qué carpetas se miran y qué archivos se leen primero lo decide la base (recibos_que). El mes sale del recibo; si no
// lo dice, del nombre del archivo o de su carpeta («11-2026», «9. Noviembre duplicado 2026»). La empresa, del nombre
// («SBS», «LEG»); en el legajo se completa por el CUIT de la empresa.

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

export async function recibosHandler(cuerpo, servicio, res) {
  const que = String(cuerpo.recibos || '');

  if (que === 'que') {
    const raices = (Array.isArray(cuerpo.raices) ? cuerpo.raices : []).map(String).filter(x => ID.test(x)).slice(0, 10);
    if (!raices.length) return res.status(400).json({ ok: false, error: 'Falta la carpeta de los recibos' });
    const r = await rpc(servicio, 'recibos_que', { p: { raices, forzar: cuerpo.forzar === true, todo: cuerpo.todo === true, contar: cuerpo.contar === true } });
    if (!r.ok || !r.data) return falla(res, r, 'preguntar qué leer');
    return res.status(200).json(r.data);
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
