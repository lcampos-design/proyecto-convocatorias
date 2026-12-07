// Los CV, de la base al almacenamiento de archivos (7-dic-2026). Ver cvs-almacenamiento.sql.
//
// Los CV (y los otros archivos que sube la gente: carnet, certificados) se guardaban adentro de la base, en base64:
// 5,5 GB de 5,7, con un tope de 8 GB. Acá se mudan a la carpeta privada «cvs» del almacenamiento de Supabase, de a
// pocos: cada archivo se sube, se vuelve a bajar y se compara byte a byte (sha1), y recién ahí se cambia en la fila
// el «datos» por la «ruta». Si la fila cambió mientras tanto (alguien subió otro CV), no se toca: queda marcada y la
// próxima vuelta la vuelve a tomar.
//
// Vercel (plan Hobby) admite hasta 12 funciones y ya estaban las 12: esto no es una función aparte, lo atiende
// api/contratos-firmados.js cuando la dirección trae ?cvs=1 (POST /api/contratos-firmados?cvs=1).
//
// Lo llama el panel con la sesión de admin:
//   { accion: 'estado' }                → cuántas inscripciones y fichas faltan
//   { accion: 'mover', cantidad }       → muda una tanda (hasta ~40 s o ~40 MB) y devuelve lo hecho y lo que falta
// El panel hace una tanda chica cada tanto mientras está abierto, y Herramientas › Mudar los CV, de corrido.
//
// Variables de entorno en Vercel: SUPABASE_SERVICE_ROLE_KEY (la de siempre).

import crypto from 'node:crypto';

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SB_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rbW1pZnl6bGlpaW1tdGx6ZXFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExMjM0MTAsImV4cCI6MjA5NjY5OTQxMH0.QU5JBRH_rbTzUu12oeWmCDmJv6B3UUVKPA5HyeuuzSg';
const ROLES_PANEL = ['admin', 'admin_movistar', 'admin_externos'];
const CARPETA = 'cvs';
const TABLAS = ['solicitudes', 'personas'];
const TOPE_MS = 40000, TOPE_BYTES = 40 * 1024 * 1024, A_LA_VEZ = 3;

const hdrServicio = s => ({ 'apikey': s, 'Authorization': `Bearer ${s}` });
async function rpc(servicio, fn, args) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: Object.assign(hdrServicio(servicio), { 'Content-Type': 'application/json' }), body: JSON.stringify(args || {}) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (_) {}
  return { ok: r.ok, status: r.status, data: j };
}

// Quien llama: logueado y del panel (el token se verifica con /auth/v1/user; el rol, con la clave de servidor).
async function esDelPanel(req, servicio) {
  const token = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return false;
  try {
    const ru = await fetch(`${SB_URL}/auth/v1/user`, { headers: { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY } });
    if (!ru.ok) return false;
    const user = await ru.json();
    const rp = await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(user.id)}&select=rol`, { headers: hdrServicio(servicio) });
    const f = rp.ok ? await rp.json() : [];
    return Array.isArray(f) && !!f[0] && ROLES_PANEL.includes(f[0].rol);
  } catch (_) { return false; }
}

// "data:application/pdf;base64,JVBER..." → bytes y tipo. Lo que no es un data URL se guarda tal cual (texto) y se
// anota «crudo», para devolverlo igual que estaba.
export function leerDatos(datos) {
  const s = String(datos == null ? '' : datos);
  const m = /^data:([^,]*?),/.exec(s.slice(0, 300));
  if (!m) return { bytes: Buffer.from(s, 'utf8'), tipo: 'text/plain', crudo: true };
  const meta = m[1] || '', cuerpo = s.slice(m[0].length), b64 = /;base64$/i.test(meta) || /;base64;/i.test(meta);
  const tipo = (meta.split(';')[0] || '').trim() || 'application/octet-stream';
  const tal = { bytes: Buffer.from(s, 'utf8'), tipo: 'text/plain', crudo: true };
  try {
    if (!b64) return { bytes: Buffer.from(decodeURIComponent(cuerpo), 'utf8'), tipo };
    const limpio = cuerpo.replace(/\s+/g, ''), bytes = Buffer.from(limpio, 'base64'), sinRelleno = t => t.replace(/=+$/, '');
    // Si al volver a armarlo no da lo mismo (algo raro adentro), se guarda tal cual.
    return sinRelleno(bytes.toString('base64')) === sinRelleno(limpio) ? { bytes, tipo } : tal;
  } catch (_) { return tal; }
}
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
// Nombres de archivo sólo con letras, números, punto, guion y guion bajo (el almacenamiento no acepta cualquier cosa).
export function nombreSeguro(n) {
  const t = String(n || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^[._]+/, '');
  return (t || 'archivo').slice(-80);
}

// Los lugares donde puede haber un archivo, como cv_tiene_datos en la base.
export function archivosDe(cv) {
  const l = [];
  if (!cv || typeof cv !== 'object' || Array.isArray(cv)) return l;
  if ('datos' in cv) l.push({ obj: cv, lugar: 'cv' });
  if (cv.archivo && typeof cv.archivo === 'object' && 'datos' in cv.archivo) l.push({ obj: cv.archivo, lugar: 'archivo' });
  (Array.isArray(cv.extras) ? cv.extras : []).forEach((x, i) => { if (x && typeof x === 'object' && 'datos' in x) l.push({ obj: x, lugar: 'extra-' + i }); });
  (Array.isArray(cv.adjuntos) ? cv.adjuntos : []).forEach((x, i) => { if (x && typeof x === 'object' && 'datos' in x) l.push({ obj: x, lugar: 'adjunto-' + i }); });
  return l;
}

async function subir(servicio, ruta, bytes, tipo) {
  const url = `${SB_URL}/storage/v1/object/${CARPETA}/${ruta}`;
  const r = await fetch(url, { method: 'POST', headers: Object.assign(hdrServicio(servicio), { 'Content-Type': tipo || 'application/octet-stream', 'x-upsert': 'true', 'cache-control': '3600' }), body: bytes });
  if (!r.ok) return 'no se pudo subir (' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 160) + ')';
  // Se vuelve a bajar y se compara: recién ahí se saca de la base.
  const b = await fetch(url, { headers: hdrServicio(servicio) });
  if (!b.ok) return 'no se pudo volver a bajar (' + b.status + ')';
  const vuelta = Buffer.from(await b.arrayBuffer());
  if (vuelta.length !== bytes.length || sha1(vuelta) !== sha1(bytes)) return 'lo que se subió no coincide';
  return '';
}

// Una fila: sube sus archivos y guarda la fila con las rutas (sólo si no cambió mientras tanto).
async function moverFila(servicio, tabla, id) {
  const r = await rpc(servicio, 'cv_de', { p_tabla: tabla, p_id: id });
  if (!r.ok) return { error: 'no se pudo leer (' + r.status + ')' };
  if (!r.data) return { archivos: 0, bytes: 0, sinCambio: true };           // ya no está
  const cv = r.data.cv, firma = r.data.firma;
  let archivos = 0, bytes = 0;
  for (const { obj, lugar } of archivosDe(cv)) {
    const datos = obj.datos;
    if (datos === null || datos === undefined || datos === '') { delete obj.datos; continue; }   // sin contenido
    const x = leerDatos(datos), h = sha1(x.bytes);
    const ruta = `${tabla}/${id}/${lugar}-${h.slice(0, 10)}-${nombreSeguro(obj.nombre)}`;
    const mal = await subir(servicio, ruta, x.bytes, x.tipo);
    if (mal) return { error: lugar + ': ' + mal, archivos, bytes };
    delete obj.datos; obj.ruta = ruta;
    if (x.crudo) obj.crudo = true; else if (!obj.tipo && x.tipo !== 'application/octet-stream') obj.tipo = x.tipo;
    archivos++; bytes += x.bytes.length;
  }
  // Se guarda igual aunque no haya tenido archivos: así se desmarca.
  const g = await rpc(servicio, 'cv_guardar_ruta', { p_tabla: tabla, p_id: id, p_nuevo: cv, p_firma: firma });
  if (!g.ok) return { error: 'no se pudo guardar (' + g.status + ')', archivos, bytes };
  return { archivos, bytes, cambio: g.data !== true };
}

async function quedan(servicio) {
  const r = await rpc(servicio, 'cv_quedan', {});
  return r.ok && r.data ? r.data : null;
}

export async function mover(servicio, cantidad) {
  const inicio = Date.now(), n = Math.min(Math.max(parseInt(cantidad, 10) || 20, 1), 50);
  const salida = { ok: true, movidas: 0, archivos: 0, bytes: 0, cambiaron: 0, errores: [] };
  for (const tabla of TABLAS) {
    if (Date.now() - inicio > TOPE_MS || salida.bytes > TOPE_BYTES) break;
    const p = await rpc(servicio, 'cv_pendientes', { p_tabla: tabla, p_cantidad: n });
    if (!p.ok) {
      if (p.status === 404) return { ok: false, falta_sql: true, error: 'Falta correr cvs-almacenamiento.sql en Supabase' };
      salida.errores.push({ tabla, error: 'no se pudo ver qué falta (' + p.status + ')' }); continue;
    }
    const ids = Array.isArray(p.data) ? p.data.slice() : [];
    // De a tres a la vez, hasta el tope de tiempo o de peso.
    const trabajar = async () => {
      while (ids.length && Date.now() - inicio < TOPE_MS && salida.bytes < TOPE_BYTES) {
        const id = ids.shift();
        let x;
        try { x = await moverFila(servicio, tabla, id); } catch (e) { x = { error: String((e && e.message) || e).slice(0, 200) }; }
        salida.archivos += x.archivos || 0; salida.bytes += x.bytes || 0;
        if (x.error) salida.errores.push({ tabla, id, error: x.error });
        else if (x.cambio) salida.cambiaron++;
        else salida.movidas++;
      }
    };
    await Promise.all(Array.from({ length: A_LA_VEZ }, trabajar));
    if (salida.movidas + salida.errores.length >= n) break;   // una tanda por llamada
  }
  salida.quedan = await quedan(servicio);
  salida.ms = Date.now() - inicio;
  return salida;
}

export async function cvsHandler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Método no permitido' }); }
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!servicio) return res.status(500).json({ error: 'Falta configurar en Vercel la clave de Supabase' });
  let cuerpo;
  try { cuerpo = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (_) { return res.status(400).json({ error: 'El pedido no es JSON' }); }
  if (!(await esDelPanel(req, servicio))) return res.status(401).json({ error: 'Hace falta la sesión del panel' });
  if (cuerpo.accion === 'estado') {
    const q = await quedan(servicio);
    return q ? res.status(200).json({ ok: true, quedan: q }) : res.status(200).json({ ok: false, falta_sql: true, error: 'Falta correr cvs-almacenamiento.sql en Supabase' });
  }
  if (cuerpo.accion === 'mover') {
    try { return res.status(200).json(await mover(servicio, cuerpo.cantidad)); }
    catch (e) { return res.status(500).json({ ok: false, error: String((e && e.message) || e).slice(0, 200) }); }
  }
  return res.status(400).json({ error: 'Acción desconocida' });
}
