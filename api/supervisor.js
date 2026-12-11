// Alta y baja de supervisores y de la gerencia del Movistar Arena.
//
// Las dos son cuentas "de afuera del panel": el supervisor usa su app y la
// gerencia el Centro de Control. Ninguna de las dos es admin (ver
// centro-control.sql), así que la base no les deja ver el resto.
//
// Crear o borrar una cuenta necesita la clave de servidor de Supabase, que no
// puede estar en el panel: el panel se descarga entero en el navegador de
// quien lo abre. Por eso pasa por acá, igual que el envío de correo.
//
// Antes esto se intentaba desde el panel con la clave pública, así que nunca
// funcionó; y la contraseña que generaba era al azar y no se mostraba en
// ningún lado, de modo que ni el admin ni el supervisor la sabían.
import { randomInt, createHmac, timingSafeEqual } from 'crypto';
import { armarMail } from './_lib/mail-sbs.js';

const SITIO = 'https://convocatorias.show-bs.com';
// El mail para poner la contraseña (3-dic), con el diseño de los mails de SBS, desde la casilla de Externos.
// Primero llevaba a un link de Supabase, que dura una hora y sirve una sola vez: a los coordinadores les quedaba el ingreso
// común ("te tira directo a que completes con una"; también con "Olvidé mi contraseña"), seguramente porque el correo
// revisa los links al recibirlos y lo gasta. Ahora el botón abre /clave, una página nuestra: firmado, sirve 7 días y
// hasta que la persona elige su contraseña, que se guarda desde acá con la clave de servidor. Sin links de un solo uso.
const DIAS_ACCESO = 7;
const firmaAcceso = (clave, p) => createHmac('sha256', clave).update('acceso|' + p).digest('base64url').slice(0, 32);
export function linkAcceso(servicio, email, ahora = Date.now()) {
  const p = Buffer.from(JSON.stringify({ e: email, t: ahora, x: ahora + DIAS_ACCESO * 864e5 })).toString('base64url');
  return SITIO + '/clave?acceso=' + p + '.' + firmaAcceso(servicio, p);
}
// El link es nuestro y está vigente; de quién es (su ficha) y si ya eligió la contraseña después de este mail.
async function validarAcceso(servicio, valor) {
  const [p, f] = String(valor || '').split('.');
  let d = null;
  try {
    const bien = firmaAcceso(servicio, p || '');
    if (p && f && f.length === bien.length && timingSafeEqual(Buffer.from(f), Buffer.from(bien))) d = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch (_) {}
  if (!d || !d.e) return { ok: false, motivo: 'invalido' };
  let perfil = null, usado = false;
  try {
    const fp = await fetch(`${SB_URL}/rest/v1/user_profiles?email=eq.${encodeURIComponent(d.e)}&select=id,rol,nombre`, { headers: conServicio(servicio) });
    perfil = ((await fp.json().catch(() => [])) || [])[0] || null;
    if (perfil && perfil.id) {
      const u = await (await fetch(`${SB_URL}/auth/v1/admin/users/${perfil.id}`, { headers: conServicio(servicio) })).json().catch(() => ({}));
      usado = (Number(((u && u.user_metadata) || {}).clave_elegida) || 0) > Number(d.t);
    }
  } catch (_) {}
  const base = { d, id: perfil && perfil.id, rol: perfil && perfil.rol, nombre: (perfil && perfil.nombre) || '' };
  if (usado) return Object.assign(base, { ok: false, motivo: 'usado' });
  if (!(Number(d.x) > Date.now())) return Object.assign(base, { ok: false, motivo: 'vencido' });
  if (!base.id) return Object.assign(base, { ok: false, motivo: 'sin_cuenta' });
  return Object.assign(base, { ok: true });
}
// Guardar la contraseña que eligió (la página /clave). Sólo cuentas de la app (supervisor o gerencia), nunca del panel.
async function elegirClave(servicio, valor, clave, res) {
  const v = await validarAcceso(servicio, valor);
  if (!v.ok) return res.status(400).json({ motivo: v.motivo, error: v.motivo === 'usado' ? 'Ya elegiste tu contraseña' : v.motivo === 'vencido' ? 'El link venció' : 'El link no sirve' });
  if (!ROLES_CUENTA.includes(v.rol)) return res.status(403).json({ motivo: 'invalido', error: 'Esta cuenta se maneja desde el panel' });
  const c = String(clave || '');
  if (c.length < 6) return res.status(400).json({ error: 'Tiene que tener al menos 6 caracteres' });
  const r = await fetch(`${SB_URL}/auth/v1/admin/users/${v.id}`, { method: 'PUT', headers: conServicio(servicio), body: JSON.stringify({ password: c, user_metadata: { clave_elegida: Date.now() } }) });
  if (!r.ok) {
    const e = await r.json().catch(() => ({})), msg = String(e.msg || e.message || e.error_description || '');
    return res.status(/weak|short|password/i.test(msg) ? 400 : 500).json({ error: /weak|short|password/i.test(msg) ? 'No acepta esa contraseña: probá con una más larga, con letras y números' : 'No se pudo guardar: probá de nuevo' });
  }
  return res.status(200).json({ ok: true, email: v.d.e, rol: v.rol });
}
// "Olvidé mi contraseña" (el ingreso del panel): a las cuentas de la app les llega este mismo mail; a las demás, el de
// Supabase de siempre. La respuesta es la misma en los dos casos.
async function olvideClave(servicio, email, res) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'El mail no parece válido' });
  let p = null;
  try { p = ((await (await fetch(`${SB_URL}/rest/v1/user_profiles?email=eq.${encodeURIComponent(email)}&select=rol,zona,nombre`, { headers: conServicio(servicio) })).json().catch(() => [])) || [])[0] || null; } catch (_) {}
  if (p && ROLES_CUENTA.includes(p.rol) && !p.zona) {
    const m = await mandarAcceso(servicio, email, p.nombre, p.rol === 'gerencia', true);
    return m.ok ? res.status(200).json({ ok: true }) : res.status(500).json({ error: 'No se pudo mandar el mail: probá de nuevo en un rato' });
  }
  const r = await fetch(`${SB_URL}/auth/v1/recover?redirect_to=${encodeURIComponent(SITIO + '/admin')}`, { method: 'POST', headers: { 'apikey': SB_ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }).catch(() => null);
  if (r && r.status === 429) return res.status(429).json({ error: 'Se pidieron muchos mails seguidos: probá de nuevo en un rato' });
  return res.status(200).json({ ok: true });
}

async function mandarAcceso(servicio, email, nombre, conArena, olvido) {
  const link = linkAcceso(servicio, email);
  const resend = process.env.RESEND_API_KEY || '';
  if (!resend) return { ok: false, error: 'Falta configurar RESEND_API_KEY en Vercel' };
  const pila = String(nombre || '').trim().split(/\s+/)[0] || '', sitio = SITIO.replace('https://', '');
  const mail = armarMail({
    kicker: 'Eventos externos', titulo: olvido ? 'Tu contraseña' : 'Tu acceso a la app', hola: 'Hola' + (pila ? ' ' + pila : ''),
    parrafos: [olvido ? 'Pediste elegir una contraseña nueva para la app de Eventos externos de SBS.' : 'Te dimos acceso a la app de Eventos externos de SBS: ahí pasás lista, cargás el feedback y ves los contratos de cada evento.',
      'Tocá el botón para elegir tu contraseña. Después entrás desde el celular en ' + sitio + '/externos con tu mail y esa contraseña.']
      // Las cuentas de gerencia (3-dic: todos los usuarios propios de Externos): también el Centro de Control del Arena.
      .concat(conArena ? ['Con el mismo usuario entrás también al Centro de Control del Arena, en ' + sitio + '/arena: los shows en vivo y sus informes.'] : []),
    boton: 'Elegir mi contraseña', link, copiar: true,
    pie: 'El link sirve por ' + DIAS_ACCESO + ' días, hasta que elijas tu contraseña. Si venció, pedile a Recursos Humanos que te lo vuelvan a mandar.'
  });
  const env = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Authorization': `Bearer ${resend}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'convocatorias.externos@show-bs.com', to: [email], subject: olvido ? 'Tu contraseña nueva · SBS' : conArena ? 'Tu acceso a Eventos externos y al Centro de Control · SBS' : 'Tu acceso a Eventos externos · SBS', html: mail.html, text: mail.text }) });
  if (!env.ok) { const e = await env.json().catch(() => ({})); return { ok: false, error: 'No salió el mail: ' + (e.message || e.error || env.status) }; }
  return { ok: true };
}

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SB_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rbW1pZnl6bGlpaW1tdGx6ZXFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExMjM0MTAsImV4cCI6MjA5NjY5OTQxMH0.QU5JBRH_rbTzUu12oeWmCDmJv6B3UUVKPA5HyeuuzSg';

const ROLES_PERMITIDOS = ['admin', 'admin_movistar', 'admin_externos'];
// Las cuentas que se pueden crear y borrar por acá.
const ROLES_CUENTA = ['supervisor', 'gerencia'];
// Y las del panel (30-nov, Mercedes: "hagámosle un usuario a Martu en la plataforma de convocatorias"): todo el
// panel, sólo Externos o sólo el Arena. Las crea, les cambia la contraseña y las quita sólo un admin de todo el panel.
// Llevan ficha: sin ficha, el panel las trata como admin pero el servidor no les deja mandar mails ni contratos.
const ROLES_PANEL = ['admin', 'admin_externos', 'admin_movistar'];
// Las cuentas de zona (cuentas-zona.sql): una por zona, compartida por quien supervisa
// esa zona ese día. El usuario es corto ("plateabaja") y la app le agrega el dominio.
const ZONAS = { calle: 'Calle', cortatickets: 'Cortatickets', anillo: 'Anillo', bowl: 'Bowl', platea_baja: 'Platea baja', platea_alta: 'Platea alta', vip: 'VIP', coordinador: 'Coordinador', corporativo: 'Corporativo',
  // Las de Eventos externos (2-dic, cuentas-externos.sql): pasan lista en los eventos de Externos que les asigna el panel.
  servicios: 'Encargado de Servicios', acreditaciones: 'Encargado de Acreditaciones', asistente_acreditaciones: 'Asistente de Acreditaciones',
  // La genérica de los supervisores de Externos (11-dic, pedidos-mercedes-11dic.sql).
  supervisores: 'Supervisor',
  // El Corporativo de Externos, aparte del del Arena (cuentas-externos-corporativo.sql): ve todos los eventos de Externos.
  corporativo_externos: 'Corporativo' };
const EXTERNOS = ['servicios', 'acreditaciones', 'asistente_acreditaciones', 'supervisores', 'corporativo_externos'];
// Coordinador y Corporativo (cuentas-coordinador-corporativo.sql): como las de zona, pero sin un
// sector propio; su nombre es ése solo ("Coordinador"), no "Supervisor Coordinador".
const SIN_SECTOR = ['coordinador', 'corporativo'].concat(EXTERNOS);
const DOMINIO_ZONAS = 'zonas.show-bs.com';
const usuarioDeZona = z => z.replace(/_/g, '');
// Son cuentas de la empresa, con contraseñas genéricas: el panel las muestra
// (cuentas-zona-claves.sql). Se pueden poner a mano; si no, se genera una.
// Sólo las de las cuentas por zona: las de cada persona y las de la gerencia no se guardan.
function claveElegida(c) {
  if (c == null || c === '') return { ok: true, clave: null };
  const s = String(c);
  if (s.length < 8 || s.length > 64 || /\s/.test(s)) return { ok: false, error: 'La contraseña tiene que tener entre 8 y 64 caracteres, sin espacios' };
  return { ok: true, clave: s };
}
async function guardarClaveZona(servicio, zona, clave, por) {
  const r = await fetch(`${SB_URL}/rest/v1/cuentas_zona_claves?on_conflict=zona`, {
    method: 'POST',
    headers: { ...conServicio(servicio), 'Prefer': 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ zona, usuario: usuarioDeZona(zona), clave, actualizada: new Date().toISOString(), por: por || null })
  }).catch(() => null);
  return !!(r && r.ok);
}

// Quien llama tiene que estar logueado Y tener ficha de admin. El panel decide
// el rol en el navegador, y ahí no se puede confiar.
async function verificarAdmin(req) {
  const token = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { ok: false, status: 401, error: 'Falta sesión de admin' };
  try {
    const userRes = await fetch(`${SB_URL}/auth/v1/user`, {
      headers: { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY }
    });
    if (!userRes.ok) return { ok: false, status: 401, error: 'Sesión inválida o vencida' };
    const user = await userRes.json();

    const perfilRes = await fetch(
      `${SB_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(user.id)}&select=rol`,
      { headers: { 'Authorization': `Bearer ${token}`, 'apikey': SB_ANON_KEY } }
    );
    if (!perfilRes.ok) return { ok: false, status: 403, error: 'No se pudo verificar el permiso' };
    const perfil = await perfilRes.json();
    const rol = Array.isArray(perfil) && perfil[0] ? perfil[0].rol : null;
    if (!ROLES_PERMITIDOS.includes(rol)) {
      return { ok: false, status: 403, error: 'Tu usuario no tiene permiso para dar de alta supervisores' };
    }
    return { ok: true, user, rol, token };
  } catch (_) {
    return { ok: false, status: 401, error: 'No se pudo validar la sesión' };
  }
}

// Una contraseña que se pueda dictar por teléfono o pasar por WhatsApp sin
// que nadie se equivoque: sin la ele y el uno, sin la o y el cero, sin la i
// mayúscula. Doce caracteres, elegidos con el generador del sistema.
function generarClave() {
  const minus = 'abcdefghijkmnpqrstuvwxyz';
  const mayus = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const nums  = '23456789';
  const todos = minus + mayus + nums;
  // Se asegura al menos una de cada tipo, que es lo que suelen pedir las
  // reglas de contraseña, y el resto al azar.
  const chars = [
    minus[randomInt(minus.length)],
    mayus[randomInt(mayus.length)],
    nums[randomInt(nums.length)]
  ];
  while (chars.length < 12) chars.push(todos[randomInt(todos.length)]);
  // Mezcla, para que el orden no delate el patrón de arriba.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const conServicio = clave => ({
  'apikey': clave,
  'Authorization': `Bearer ${clave}`,
  'Content-Type': 'application/json'
});

export default async function handler(req, res) {
  // Sin sesión: la página /clave (el botón del mail de acceso) y "Olvidé mi contraseña".
  const servicioSin = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (req.method === 'GET') {
    const q = req.query || {}, valor = q.acceso || (String(req.url || '').match(/[?&]acceso=([^&#]+)/) || [])[1];
    if (valor && servicioSin) {
      const acceso = decodeURIComponent(String(valor));
      res.setHeader('Cache-Control', 'no-store');
      if (q.datos) { const v = await validarAcceso(servicioSin, acceso); return res.status(200).json({ ok: !!v.ok, motivo: v.motivo || null, nombre: v.nombre || '', email: v.d ? v.d.e : '', rol: v.rol || null }); }
      // Los mails del rato en que el botón venía acá (3-dic): a la página.
      res.setHeader('Location', SITIO + '/clave?acceso=' + encodeURIComponent(acceso)); return res.status(302).end();
    }
  }
  if (req.method === 'POST' && servicioSin) {
    let c0 = req.body || {};
    if (typeof c0 === 'string') { try { c0 = JSON.parse(c0 || '{}'); } catch (_) { c0 = {}; } }
    if (c0.acceso) return elegirClave(servicioSin, String(c0.acceso), c0.clave, res);
    if (c0.olvide) return olvideClave(servicioSin, String(c0.olvide), res);
  }
  // Las cuentas que existen (3-dic, Centro de Control › Usuarios): para ver también a las del panel que no tienen ficha.
  if (req.method === 'GET' && (req.query || {}).usuarios && servicioSin) {
    const auth = await verificarAdmin(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    if (auth.rol !== 'admin') return res.status(403).json({ error: 'Sólo un admin de todo el panel' });
    const r = await fetch(`${SB_URL}/auth/v1/admin/users?page=1&per_page=1000`, { headers: conServicio(servicioSin) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(500).json({ error: 'No se pudo leer la lista' });
    const us = Array.isArray(j) ? j : (j.users || []);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ ok: true, usuarios: us.map(u => ({ id: u.id, email: u.email || '', nombre: ((u.user_metadata || {}).nombre) || '', ultimo: u.last_sign_in_at || null })) });
  }
  if (req.method !== 'POST' && req.method !== 'DELETE' && req.method !== 'PUT') {
    res.setHeader('Allow', 'POST, PUT, DELETE');
    return res.status(405).json({ error: 'Método no permitido' });
  }

  const auth = await verificarAdmin(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!servicio) {
    return res.status(500).json({
      error: 'Falta configurar SUPABASE_SERVICE_ROLE_KEY en Vercel',
      detalle: 'Es la clave "service_role" de Supabase → Settings → API. Va como variable de entorno, nunca en el código.'
    });
  }

  const cuerpo = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});

  // ── VOLVER A MANDAR EL MAIL PARA LA CONTRASEÑA (3-dic, usuarios de Eventos externos) ──
  if (req.method === 'POST' && cuerpo.reinvitar) {
    const email = String(cuerpo.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'El mail no parece válido' });
    const fichas = await fetch(`${SB_URL}/rest/v1/user_profiles?email=eq.${encodeURIComponent(email)}&select=rol`, { headers: conServicio(servicio) }).then(r => r.ok ? r.json() : []).catch(() => []);
    const m = await mandarAcceso(servicio, email, cuerpo.nombre, Array.isArray(fichas) && fichas.some(f => f.rol === 'gerencia'));
    return m.ok ? res.status(200).json({ ok: true, email }) : res.status(500).json({ error: m.error });
  }

  // ── ALTA ──
  if (req.method === 'POST') {
    const zona = cuerpo.zona == null || cuerpo.zona === '' ? null : String(cuerpo.zona);
    if (zona && !ZONAS[zona]) return res.status(400).json({ error: 'Esa zona no existe' });
    // La de una zona: el mail y el nombre salen de la zona.
    const email = zona ? usuarioDeZona(zona) + '@' + DOMINIO_ZONAS : String(cuerpo.email || '').trim().toLowerCase();
    const nombre = zona ? (SIN_SECTOR.includes(zona) ? ZONAS[zona] : 'Supervisor ' + ZONAS[zona]) : String(cuerpo.nombre || '').trim();
    const rolNuevo = zona ? 'supervisor' : cuerpo.rol == null || cuerpo.rol === '' ? 'supervisor' : String(cuerpo.rol);
    const esPanel = !zona && ROLES_PANEL.includes(rolNuevo);
    if (!ROLES_CUENTA.includes(rolNuevo) && !esPanel) return res.status(400).json({ error: 'Ese tipo de cuenta no se puede crear por acá' });
    if (esPanel && auth.rol !== 'admin') return res.status(403).json({ error: 'Sólo un admin de todo el panel puede crear usuarios del panel' });
    // Una cuenta de gerencia sólo deja de ser admin con la regla de centro-control.sql.
    // Sin esa regla, vería el panel entero: no se crea.
    if (rolNuevo === 'gerencia') {
      const regla = await fetch(`${SB_URL}/rest/v1/rpc/mi_rol`, {
        method: 'POST', headers: { 'Authorization': `Bearer ${auth.token}`, 'apikey': SB_ANON_KEY, 'Content-Type': 'application/json' }, body: '{}'
      }).catch(() => null);
      if (!regla || !regla.ok) return res.status(409).json({ error: 'Primero hay que correr centro-control.sql en Supabase' });
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'El mail no parece válido' });
    if (!nombre) return res.status(400).json({ error: 'Falta el nombre' });
    // La de una zona puede venir con su contraseña (genérica); las personales también (3-dic: la pone RR. HH.); si no, generada.
    const elegida = zona || ROLES_CUENTA.includes(rolNuevo) ? claveElegida(cuerpo.password) : { ok: true, clave: null };
    if (!elegida.ok) return res.status(400).json({ error: elegida.error });

    // Al panel, alguien que ya tiene su cuenta personal (de la gerencia o de Externos; 9-dic, Thomas): no se crea
    // otra, se le cambia el tipo a la que tiene. Sigue entrando con su misma contraseña, y a las apps como admin.
    if (esPanel) {
      const ya = await fetch(`${SB_URL}/rest/v1/user_profiles?email=eq.${encodeURIComponent(email)}&select=id,rol,zona,nombre`, { headers: conServicio(servicio) }).then(r => r.ok ? r.json() : []).catch(() => []);
      const f = Array.isArray(ya) ? ya.find(x => !x.zona) : null;
      if (f) {
        if (f.id === auth.user.id) return res.status(400).json({ error: 'Ese usuario sos vos' });
        if (f.rol === rolNuevo) return res.status(409).json({ error: 'Ya es usuario del panel con ese acceso' });
        const cambio = await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${f.id}`, {
          method: 'PATCH', headers: { ...conServicio(servicio), 'Prefer': 'return=minimal' }, body: JSON.stringify({ rol: rolNuevo })
        });
        if (!cambio.ok) return res.status(500).json({ error: 'No se pudo pasar la cuenta al panel' });
        return res.status(200).json({ ok: true, id: f.id, email, nombre: f.nombre || nombre, rol: rolNuevo, existente: true });
      }
    }

    const password = elegida.clave || generarClave();
    const crear =await fetch(`${SB_URL}/auth/v1/admin/users`, {
      method: 'POST',
      headers: conServicio(servicio),
      body: JSON.stringify(Object.assign({ email, password, email_confirm: true }, (cuerpo.invitar || cuerpo.app === 'externos') && !zona ? { user_metadata: { nombre, app: 'externos' } } : {}))
    });
    const creado = await crear.json().catch(() => ({}));
    if (!crear.ok) {
      const msg = String(creado.msg || creado.message || creado.error_description || 'No se pudo crear el usuario');
      const yaExiste = /already|registered|exists/i.test(msg);
      return res.status(crear.status === 422 || yaExiste ? 409 : 500).json({
        error: yaExiste ? (zona ? 'Esa zona ya tiene su cuenta: si no tenés la contraseña, pedí una nueva' : 'Ya existe un usuario con ese mail') : msg
      });
    }

    // La ficha es la que lo marca como supervisor o gerencia. Si esto
    // fallara, quedaría una cuenta sin ficha, que para la base es un admin:
    // por eso, si falla, se borra la cuenta recién creada antes de contestar.
    // El mail va en la ficha para mostrarlo en el panel; si la columna todavía
    // no existe (falta correr centro-control.sql), se guarda sin el mail.
    const guardarFicha = ficha => fetch(`${SB_URL}/rest/v1/user_profiles`, {
      method: 'POST',
      headers: { ...conServicio(servicio), 'Prefer': 'return=minimal' },
      body: JSON.stringify(ficha)
    });
    // La de una zona no se guarda sin la zona (sería la de una persona): sin cuentas-zona.sql, no se crea.
    let perfil = await guardarFicha(zona ? { id: creado.id, nombre, rol: rolNuevo, email, zona } : { id: creado.id, nombre, rol: rolNuevo, email });
    if (!perfil.ok && !zona) perfil = await guardarFicha({ id: creado.id, nombre, rol: rolNuevo });
    if (!perfil.ok) {
      await fetch(`${SB_URL}/auth/v1/admin/users/${creado.id}`, { method: 'DELETE', headers: conServicio(servicio) }).catch(() => {});
      return res.status(zona ? 409 : 500).json({ error: zona ? (zona === 'supervisores' ? 'Primero hay que correr pedidos-mercedes-11dic.sql en Supabase' : zona === 'corporativo_externos' ? 'Primero hay que correr cuentas-externos-corporativo.sql en Supabase' : EXTERNOS.includes(zona) ? 'Primero hay que correr cuentas-externos.sql en Supabase' : SIN_SECTOR.includes(zona) ? 'Primero hay que correr cuentas-coordinador-corporativo.sql en Supabase' : 'Primero hay que correr cuentas-zona.sql en Supabase') : 'Se creó la cuenta pero no la ficha. Se deshizo todo; probá de nuevo.' });
    }

    const guardada = zona ? await guardarClaveZona(servicio, zona, password, auth.user.email) : false;
    // Invitado (3-dic): no se muestra ninguna contraseña; le llega el mail para elegir la suya.
    if (cuerpo.invitar && !zona) {
      const m = await mandarAcceso(servicio, email, nombre, rolNuevo === 'gerencia');
      return res.status(200).json({ ok: true, id: creado.id, email, nombre, rol: rolNuevo, zona: null, invitado: m.ok, error_mail: m.ok ? null : m.error });
    }
    return res.status(200).json({ ok: true, id: creado.id, email, nombre, rol: rolNuevo, password, zona, usuario: zona ? usuarioDeZona(zona) : email, guardada });
  }

  // ── CONTRASEÑA NUEVA ──
  // Para las cuentas compartidas (las de zona) sobre todo: si alguien se la lleva, se cambia
  // y se le pasa la nueva a quien siga. Sólo para supervisores y la gerencia.
  if (req.method === 'PUT') {
    const id = String(cuerpo.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'Falta el id de la cuenta' });
    const fichaRes = await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${id}&select=rol,email,zona`, { headers: conServicio(servicio) });
    let ficha = (await fichaRes.json().catch(() => []))[0];
    if (!fichaRes.ok) ficha = (await (await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${id}&select=rol,email`, { headers: conServicio(servicio) })).json().catch(() => []))[0];
    const fichaPanel = !!ficha && ROLES_PANEL.includes(ficha.rol);
    if (!ficha || (!ROLES_CUENTA.includes(ficha.rol) && !fichaPanel)) return res.status(400).json({ error: 'Por acá sólo se les cambia la contraseña a los supervisores, la gerencia y los usuarios del panel' });
    if (fichaPanel && auth.rol !== 'admin') return res.status(403).json({ error: 'Sólo un admin de todo el panel puede cambiarle la contraseña a un usuario del panel' });
    if (fichaPanel && id === auth.user.id) return res.status(400).json({ error: 'La tuya se cambia con la llave de arriba' });
    // A la de una zona se le puede poner una a mano (genérica); a las personales también (3-dic, Thomas: "dejame que yo
    // les ponga las contraseñas, y que después la puedan cambiar"); si no, se genera.
    const elegida = claveElegida(cuerpo.password);
    if (!elegida.ok) return res.status(400).json({ error: elegida.error });
    const password = elegida.clave || generarClave();
    // Cerrar las sesiones (3-dic): desde ahora, la app saca a los celulares que entraron antes (app_metadata.sesiones_desde).
    const cambio = await fetch(`${SB_URL}/auth/v1/admin/users/${id}`, { method: 'PUT', headers: conServicio(servicio), body: JSON.stringify(cuerpo.cerrar ? { password, app_metadata: { sesiones_desde: Date.now() } } : { password }) });
    if (!cambio.ok) {
      const d = await cambio.json().catch(() => ({}));
      const msg = String(d.msg || d.message || d.error_description || '');
      return res.status(/weak|short|password/i.test(msg) ? 400 : 500).json({ error: /weak|short|password/i.test(msg) ? 'Supabase no acepta esa contraseña: probá con una más larga o con números' : 'No se pudo cambiar la contraseña' });
    }
    const guardada = ficha.zona ? await guardarClaveZona(servicio, ficha.zona, password, auth.user.email) : false;
    return res.status(200).json({ ok: true, id, email: ficha.email || '', zona: ficha.zona || null, usuario: ficha.zona ? usuarioDeZona(ficha.zona) : (ficha.email || ''), password, guardada });
  }

  // ── BAJA ──
  // Borrar sólo la ficha dejaba la cuenta viva y sin rol, y una cuenta sin
  // ficha, para la base, es un admin: el supervisor dado de baja terminaba
  // con más permisos que antes. Por eso se borra también la cuenta.
  const id = String(cuerpo.id || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'Falta el id del supervisor' });
  if (id === auth.user.id) return res.status(400).json({ error: 'No podés borrarte a vos mismo' });

  const esSup = await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${id}&select=rol`, { headers: conServicio(servicio) });
  const filas = await esSup.json().catch(() => []);
  const rol = Array.isArray(filas) && filas[0] ? filas[0].rol : null;
  const bajaPanel = ROLES_PANEL.includes(rol);
  if (!ROLES_CUENTA.includes(rol) && !bajaPanel) {
    return res.status(400).json({ error: 'Esa cuenta no es de un supervisor, de la gerencia ni del panel. Por acá sólo se dan de baja esas.' });
  }
  if (bajaPanel && auth.rol !== 'admin') return res.status(403).json({ error: 'Sólo un admin de todo el panel puede quitarle el acceso a un usuario del panel' });

  await fetch(`${SB_URL}/rest/v1/supervisor_convocatorias?supervisor_id=eq.${id}`, { method: 'DELETE', headers: conServicio(servicio) }).catch(() => {});
  await fetch(`${SB_URL}/rest/v1/user_profiles?id=eq.${id}`, { method: 'DELETE', headers: conServicio(servicio) }).catch(() => {});
  const borrar = await fetch(`${SB_URL}/auth/v1/admin/users/${id}`, { method: 'DELETE', headers: conServicio(servicio) });
  if (!borrar.ok) {
    return res.status(500).json({ error: 'Se borró la ficha pero no la cuenta. Borrala a mano en Supabase → Authentication.' });
  }

  return res.status(200).json({ ok: true });
}
