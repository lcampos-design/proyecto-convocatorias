// La imagen de referencia de cada puesto (9-dic, Mercedes: «poder adjuntar una imagen por puesto, por ejemplo la
// vestimenta de referencia, y que vaya en el mail»). El panel la achica y la manda acá; se guarda en la carpeta pública
// «mail-imagenes» de Supabase Storage (se crea sola la primera vez, sin SQL) y el puesto guarda sólo el link. Al mandar
// el mail, send-email.js la baja de ahí y la adjunta. Sólo imágenes de esa carpeta: nada de links de afuera.
import crypto from 'crypto';

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const CARPETA = 'mail-imagenes';
export const PREFIJO_PUBLICO = `${SB_URL}/storage/v1/object/public/${CARPETA}/`;
const TIPOS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_BYTES = 3 * 1024 * 1024;
const hdr = servicio => ({ apikey: servicio, Authorization: `Bearer ${servicio}` });

// La carpeta, pública (las imágenes se ven con el link). Si ya existe, Supabase dice que ya está: se sigue.
let carpetaLista = false;
async function asegurarCarpeta(servicio) {
  if (carpetaLista) return;
  const r = await fetch(`${SB_URL}/storage/v1/bucket`, {
    method: 'POST', headers: Object.assign(hdr(servicio), { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ id: CARPETA, name: CARPETA, public: true, file_size_limit: MAX_BYTES, allowed_mime_types: Object.keys(TIPOS) })
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    if (!/already exists|duplicate/i.test(t) && r.status !== 409) throw new Error('no se pudo crear la carpeta de imágenes (' + r.status + ' ' + t.slice(0, 120) + ')');
  }
  carpetaLista = true;
}

// { nombre, tipo, base64 } → { url, nombre }
export async function subirImagenMail(servicio, img) {
  const tipo = String((img && img.tipo) || '').toLowerCase();
  if (!TIPOS[tipo]) throw new Error('Tiene que ser una imagen JPG, PNG o WEBP');
  const bytes = Buffer.from(String((img && img.base64) || '').replace(/^data:[^,]*,/, ''), 'base64');
  if (!bytes.length) throw new Error('La imagen llegó vacía');
  if (bytes.length > MAX_BYTES) throw new Error('La imagen es muy grande (máximo 3 MB)');
  await asegurarCarpeta(servicio);
  const base = String((img && img.nombre) || 'imagen').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\.[a-z0-9]+$/i, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'imagen';
  const ruta = new Date().toISOString().slice(0, 7) + '/' + crypto.randomBytes(6).toString('hex') + '-' + base + '.' + TIPOS[tipo];
  const r = await fetch(`${SB_URL}/storage/v1/object/${CARPETA}/${ruta}`, {
    method: 'POST', headers: Object.assign(hdr(servicio), { 'Content-Type': tipo, 'x-upsert': 'true', 'cache-control': '31536000' }), body: bytes
  });
  if (!r.ok) throw new Error('no se pudo guardar la imagen (' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 120) + ')');
  return { url: PREFIJO_PUBLICO + ruta, nombre: base + '.' + TIPOS[tipo] };
}

// Un adjunto { filename, url } con una imagen de la carpeta → { filename, content } (base64), como lo pide Resend.
// Con un link que no es de la carpeta, o si no se puede bajar, null (el mail sale sin esa imagen).
export async function adjuntoDeImagen(a) {
  const url = String((a && a.url) || '');
  if (!url.startsWith(PREFIJO_PUBLICO) || /\.\.|[?#]/.test(url.slice(PREFIJO_PUBLICO.length))) return null;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const b = Buffer.from(await r.arrayBuffer());
    if (!b.length || b.length > MAX_BYTES) return null;
    const ext = (url.match(/\.([a-z0-9]+)$/i) || [])[1] || 'jpg';
    const nombre = String((a && a.filename) || '').replace(/[^\w .()-]+/g, '').trim() || 'imagen.' + ext;
    return { filename: /\.[a-z0-9]+$/i.test(nombre) ? nombre : nombre + '.' + ext, content: b.toString('base64') };
  } catch (_) { return null; }
}
