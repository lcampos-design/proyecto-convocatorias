// El código por mail para entrar al panel (15-dic, Thomas: «tengo miedo de que se roben usuarios, contraseñas…
// ¿doble verificación para ingresar?»; por mail, y sólo desde un aparato nuevo).
//
// Después de la clave, el panel pregunta acá si ese aparato ya está verificado para ese usuario. Si no, sale un código
// de 6 números a la casilla del usuario (vale 10 minutos, 5 intentos) y, con el código bien, el aparato queda
// verificado por 30 días. El «aparato» es un secreto al azar que el navegador guarda; la base guarda sólo su huella.
//
// Se prende desde la base (ingreso-codigo.sql, tabla ingreso_ajustes): 'apagado', 'prueba' (sólo a quien entra con
// ?probar-codigo en la dirección, para probarlo sin molestar a nadie) o 'todos'. Sin el SQL, o si la base no contesta,
// deja pasar: que un problema de acá no deje a nadie afuera del panel en medio de un evento.
//
// Va por api/mis-datos.js ({ ingreso: 'estado' | 'verificar' | 'reenviar' }): Vercel está en el tope de funciones.
// Por ahora es la puerta del panel; que la base también lo exija (por sesión) es el paso siguiente.

import { createHash, randomInt, randomUUID } from 'node:crypto';
import { armarMail } from './mail-sbs.js';

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
export const DIAS_APARATO = 30, MIN_CODIGO = 10, INTENTOS = 5, POR_HORA = 6, SEG_ENTRE = 45;

export const huellaDe = (userId, secreto) => createHash('sha256').update(userId + ':' + secreto).digest('hex');
export const huellaCodigo = (id, codigo) => createHash('sha256').update(id + ':' + codigo).digest('hex');
export function enmascarar(email) {
  const [u, dom] = String(email || '').split('@');
  if (!dom) return '';
  return u.slice(0, Math.min(2, u.length)) + '***@' + dom;
}
// «Chrome en Windows», «Safari en iPhone»: para que el mail diga desde dónde se quiso entrar.
export function aparatoTxt(ua) {
  ua = String(ua || '');
  const eq = /iphone/i.test(ua) ? 'iPhone' : /ipad/i.test(ua) ? 'iPad' : /android/i.test(ua) ? 'Android' : /windows/i.test(ua) ? 'Windows' : /mac os/i.test(ua) ? 'Mac' : /linux/i.test(ua) ? 'Linux' : '';
  const nav = /edg\//i.test(ua) ? 'Edge' : /opr\//i.test(ua) ? 'Opera' : /crios\//i.test(ua) ? 'Chrome' : /fxios\/|firefox\//i.test(ua) ? 'Firefox' : /chrome\//i.test(ua) ? 'Chrome' : /safari\//i.test(ua) ? 'Safari' : '';
  return nav && eq ? nav + ' en ' + eq : nav || eq || 'un navegador';
}
export function mailCodigo(codigo, aparato) {
  const m = armarMail({
    titulo: 'Tu código para entrar',
    hola: 'Hola',
    parrafos: ['Estás entrando al panel desde un aparato que todavía no conocemos (' + aparato + '). Escribí este código en la pantalla de ingreso:'],
    codigo,
    pie: 'Vale ' + MIN_CODIGO + ' minutos. Si no fuiste vos, alguien tiene tu contraseña: cambiala ahora y avisá a RR. HH. Sin este código no puede entrar.'
  });
  return { subject: 'Tu código para entrar: ' + codigo, text: m.text, html: m.html };
}

// La lógica, con la base y el mail por afuera (así se prueba sin tocar nada).
//   db.modo() → 'apagado' | 'prueba' | 'todos' | null (sin SQL)
//   db.aparato(userId, huella) → fila vigente o null · db.guardarAparato(userId, huella, vence, navegador, ip)
//   db.codigos(userId, desde) → filas de la última hora, la más nueva primero · db.crearCodigo(fila)
//   db.tocarCodigo(id, cambios) · mandar({ to, subject, text, html }) → true/false
export async function ingreso({ accion, user, secreto, codigo, probar, ua, ip }, { db, mandar, ahora = () => Date.now() }) {
  let modo;
  try { modo = await db.modo(); } catch (_) { modo = null; }
  if (modo !== 'todos' && !(modo === 'prueba' && probar)) return { ok: true, apagado: true };
  if (!user || !user.id || !user.email) return { ok: false, status: 401, error: 'Sesión inválida o vencida' };
  if (String(secreto || '').length < 20) return { ok: false, status: 400, error: 'Falta el aparato' };
  const huella = huellaDe(user.id, String(secreto)), t = ahora(), mail = enmascarar(user.email);

  if (accion === 'estado' || accion === 'reenviar') {
    if (accion === 'estado' && await db.aparato(user.id, huella)) return { ok: true };
    const ult = await db.codigos(user.id, new Date(t - 3600e3).toISOString());
    const mio = ult.find(c => c.huella === huella && !c.usado && Date.parse(c.vence) > t);
    // Uno recién mandado a este aparato: no se manda otro (recargar la página no llena la casilla).
    if (mio && (accion === 'estado' || t - Date.parse(mio.creado) < SEG_ENTRE * 1000)) return { ok: false, falta: true, mail, ya: true };
    if (ult.length >= POR_HORA) return { ok: false, falta: true, mail, status: 429, error: 'Ya salieron varios códigos en la última hora. Revisá la casilla (y el correo no deseado) o probá más tarde.' };
    const id = randomUUID(), cod = String(randomInt(0, 1000000)).padStart(6, '0');
    await db.crearCodigo({ id, user_id: user.id, huella, codigo: huellaCodigo(id, cod), vence: new Date(t + MIN_CODIGO * 60e3).toISOString() });
    const m = mailCodigo(cod, aparatoTxt(ua));
    const salio = await mandar({ to: user.email, subject: m.subject, text: m.text, html: m.html });
    if (!salio) { try { await db.tocarCodigo(id, { usado: true }); } catch (_) {} return { ok: false, falta: true, mail, status: 502, error: 'No pudimos mandarte el código. Tocá «Mandar otro» en un momento.' }; }
    return { ok: false, falta: true, mail };
  }

  if (accion === 'verificar') {
    const dig = String(codigo || '').replace(/\D/g, '');
    if (dig.length !== 6) return { ok: false, falta: true, mail, error: 'El código tiene 6 números.' };
    const ult = await db.codigos(user.id, new Date(t - 3600e3).toISOString());
    const c = ult.find(x => x.huella === huella && !x.usado && Date.parse(x.vence) > t);
    if (!c) return { ok: false, falta: true, mail, vencido: true, error: 'El código venció. Tocá «Mandar otro».' };
    if ((c.intentos || 0) >= INTENTOS) return { ok: false, falta: true, mail, vencido: true, error: 'Demasiados intentos. Tocá «Mandar otro».' };
    if (huellaCodigo(c.id, dig) !== c.codigo) {
      const q = INTENTOS - (c.intentos || 0) - 1;
      await db.tocarCodigo(c.id, { intentos: (c.intentos || 0) + 1 });
      return { ok: false, falta: true, mail, vencido: q <= 0, error: q > 0 ? 'Ese no es el código. Te ' + (q === 1 ? 'queda 1 intento' : 'quedan ' + q + ' intentos') + '.' : 'Demasiados intentos. Tocá «Mandar otro».' };
    }
    await db.tocarCodigo(c.id, { usado: true });
    await db.guardarAparato(user.id, huella, new Date(t + DIAS_APARATO * 86400e3).toISOString(), aparatoTxt(ua), ip || null);
    return { ok: true, verificado: true };
  }
  return { ok: false, status: 400, error: 'Pedido desconocido' };
}

// ── Lo de verdad: la base (con la clave de servidor) y Resend ──
function baseDe(servicio) {
  const h = { apikey: servicio, Authorization: `Bearer ${servicio}`, 'Content-Type': 'application/json' };
  const pedir = async (ruta, op = {}) => {
    const r = await fetch(`${SB_URL}/rest/v1/${ruta}`, { method: op.method || 'GET', headers: Object.assign({}, h, op.headers || {}), body: op.body ? JSON.stringify(op.body) : undefined });
    if (!r.ok) throw new Error('base ' + r.status);
    const t = await r.text(); return t ? JSON.parse(t) : null;
  };
  const e = encodeURIComponent;
  return {
    modo: async () => { const f = await pedir('ingreso_ajustes?select=modo&id=eq.1'); return f && f[0] ? f[0].modo : null; },
    aparato: async (u, hu) => { const f = await pedir(`ingreso_aparatos?select=id&user_id=eq.${e(u)}&huella=eq.${e(hu)}&vence=gt.${e(new Date().toISOString())}&limit=1`); return f && f[0] ? f[0] : null; },
    guardarAparato: (u, hu, vence, navegador, ip) => pedir('ingreso_aparatos?on_conflict=user_id,huella', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { user_id: u, huella: hu, vence, navegador, ip, verificado: new Date().toISOString() } }),
    codigos: async (u, desde) => (await pedir(`ingreso_codigos?select=id,huella,codigo,creado,vence,intentos,usado&user_id=eq.${e(u)}&creado=gte.${e(desde)}&order=creado.desc&limit=50`)) || [],
    crearCodigo: fila => pedir('ingreso_codigos', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: fila }),
    tocarCodigo: (id, cambios) => pedir(`ingreso_codigos?id=eq.${e(id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: cambios })
  };
}
async function mandarPorResend(resend, { to, subject, text, html }) {
  // Desde la otra casilla de la que recibe: una casilla no se manda el código a sí misma.
  const from = /^convocatorias\.externos@/i.test(to) ? 'convocatorias.arena@show-bs.com' : 'convocatorias.externos@show-bs.com';
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${resend}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to: [to], subject, text, html }) });
      if (r.ok) return true;
      if (r.status !== 429) return false;
    } catch (_) {}
    await new Promise(ok => setTimeout(ok, 1200));
  }
  return false;
}

export async function manejarIngreso(req, cuerpo, res, { servicio, resend, anon }) {
  const token = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
  let user = null;
  if (token) {
    try { const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { Authorization: `Bearer ${token}`, apikey: anon } }); if (r.ok) user = await r.json(); } catch (_) {}
  }
  if (!user) return res.status(401).json({ ok: false, error: 'Sesión inválida o vencida' });
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  let r;
  try {
    r = await ingreso({ accion: String(cuerpo.ingreso), user, secreto: cuerpo.aparato, codigo: cuerpo.codigo, probar: !!cuerpo.probar, ua: req.headers['user-agent'], ip },
      { db: baseDe(servicio), mandar: m => mandarPorResend(resend, m) });
  } catch (_) {
    // La base no contestó: se deja pasar (ver arriba).
    return res.status(200).json({ ok: true, apagado: true, sin_base: true });
  }
  const st = r.status || 200; delete r.status;
  return res.status(st === 429 || st === 502 ? 200 : st).json(r);
}
