// Back-ups en automático (11-dic-2026).
//
// Pedido (Mercedes): «tenemos un pedido de 50, los cargamos y cargamos otros 100 de back para los que no confirmen, y
// que vaya en automático: resolvemos un súper embudo, que es ir sumando a mano a medida que nos faltan confirmaciones».
//
// Cómo funciona: en el panel, en la lista de un puesto, se prende «Back-ups en automático» y se deja guardado el mail de
// confirmación de cada back-up (backups_cola: el panel lo arma igual que el que manda a mano, con su botón de confirmar).
// Esta pasada, que llama el script de Google cada 5 minutos (api/recordatorios.js, accion «backups»), mira cada puesto
// prendido:
//   · lugares libres en el cupo (alguien dijo que no o lo sacaron) → sube un back-up;
//   · alguien del cupo recibió el mail hace más del tiempo de ese puesto y no respondió → baja a back-up y sube otro.
// Sube primero a los back-ups que ya confirmaron; después, por orden de llegada, a los que tienen el mail guardado: a
// esos les manda ese mail en el momento. Un back-up sin mail guardado no sube solo. Quien bajó no vuelve a subir solo
// (si no, giraría): si confirma después, sí.
// Sólo de 8 a 22, eventos que no pasaron ni están archivados, y hasta TOPE mails por pasada.
import { armarMail as armarMailSBS } from './mail-sbs.js';
import { adjuntoDeImagen } from './mail-imagen.js';
import { esExterno } from './areas.js';

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
const SITIO = 'https://convocatorias.show-bs.com';
const TZ = 'America/Argentina/Buenos_Aires';
export const TOPE = 20;
const FALLO = ['fallo', 'failed', 'canceled', 'suppressed', 'bounced', 'complained'];
const CUENTAN = ['confirmacion', 'recordatorio'];

const respondio = p => p.estado === 'confirmado' || p.confirmacion === 'si' || Object.values((p.asignaciones && typeof p.asignaciones === 'object') ? p.asignaciones : {}).includes('confirmado');

// Servicios fijos (28-dic): el panel anota en el mail guardado los días que dice («<!--dias:id,id-->»). Al mandarlo, el comentario
// se saca, los días quedan en turnos_mails y los que siguen «Sin mail» pasan a «Mail enviado». Sin el comentario (el Arena, los
// demás eventos y lo guardado antes), todo como antes.
const DIAS_RE = /<!--dias:([\w,-]*)-->/;
export function diasDelGuardado(html) { const m = DIAS_RE.exec(String(html || '')); return m ? m[1].split(',').filter(Boolean) : []; }
export function sinDiasGuardados(html) { return String(html || '').replace(new RegExp(DIAS_RE.source, 'g'), ''); }
// Sus asignaciones con esos días de «Sin mail» a «Mail enviado», o null si no cambia nada.
export function avisadosDe(asig, dias) {
  if (!asig || typeof asig !== 'object' || Array.isArray(asig)) return null;
  const m = Object.assign({}, asig); let n = 0;
  (dias || []).forEach(k => { if (m[k] === 'propuesto') { m[k] = 'avisado'; n++; } });
  return n ? m : null;
}

// Qué hay que hacer en un puesto. Sin tocar nada: sólo decide.
// posts: las postulaciones del puesto · mails: turnos_mails de esas postulaciones · cola: backups_cola del puesto.
export function planPuesto({ cupos, posts, mails, cola, horas, ahora, tope }) {
  const vivos = (posts || []).filter(p => p.estado !== 'rechazado' && p.confirmacion !== 'no');
  const titulares = (posts || []).filter(p => p.estado !== 'rechazado' && !p.backup);
  const primerMail = new Map();
  (mails || []).filter(m => CUENTAN.includes(m.tipo) && !FALLO.includes(String(m.estado || '').toLowerCase())).forEach(m => {
    const t = Date.parse(m.fecha); if (isNaN(t)) return;
    const a = primerMail.get(m.postulacion_id); if (a == null || t < a) primerMail.set(m.postulacion_id, t);
  });
  const limite = Math.max(0, Number(horas) || 0) * 36e5;
  const vencidos = limite > 0 ? titulares.filter(p => !respondio(p) && primerMail.has(p.id) && ahora - primerMail.get(p.id) >= limite)
    .sort((a, b) => primerMail.get(a.id) - primerMail.get(b.id)) : [];
  const enCola = new Map((cola || []).filter(q => !q.enviado_at && String(q.email || '').includes('@')).map(q => [q.postulacion_id, q]));
  const backups = vivos.filter(p => p.backup);
  const cands = backups.filter(p => respondio(p) || enCola.has(p.id))
    .sort((a, b) => (respondio(b) ? 1 : 0) - (respondio(a) ? 1 : 0) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const libres = Math.max(0, (Number(cupos) || 0) - titulares.length);
  const n = Math.max(0, Math.min(cands.length, libres + vencidos.length, tope == null ? TOPE : tope));
  return {
    libres, vencidos: vencidos.map(p => p.id),
    suben: cands.slice(0, n).map(p => ({ id: p.id, mandar: !respondio(p) })),
    sinPreparar: backups.filter(p => !respondio(p) && !enCola.has(p.id)).length,
    faltan: Math.max(0, libres + vencidos.length - n)
  };
}

// ── Supabase y Resend ──
function sbFetch(servicio, ruta, op = {}) {
  return fetch(`${SB_URL}/rest/v1/${ruta}`, {
    method: op.method || 'GET',
    headers: Object.assign({ 'apikey': servicio, 'Authorization': `Bearer ${servicio}`, 'Content-Type': 'application/json' }, op.headers || {}),
    body: op.body === undefined ? undefined : JSON.stringify(op.body)
  });
}
async function sbJson(servicio, ruta, op) { const r = await sbFetch(servicio, ruta, op); const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (_) {} return { ok: r.ok, status: r.status, data: j }; }
const espera = ms => new Promise(r => setTimeout(r, ms));
async function mandar(resend, mail) {
  for (let intento = 0; ; intento++) {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Authorization': `Bearer ${resend}`, 'Content-Type': 'application/json' }, body: JSON.stringify(mail) });
    const cuerpo = await r.json().catch(() => null);
    if (r.ok) return { ok: true, id: (cuerpo && cuerpo.id) || null };
    if (intento === 0 && r.status === 429) { await espera(1500); continue; }
    return { ok: false, tope: r.status === 429, error: (cuerpo && (cuerpo.message || cuerpo.error)) || ('Resend contestó ' + r.status) };
  }
}
const diaAR = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const horaAR = d => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(d));
const ids = l => l.map(x => encodeURIComponent(x)).join(',');

// El aviso a quien perdió el lugar (Mercedes: «sería bueno avisar, porque gente que no nos confirmó fue igual»).
export function avisoDeBaja(nombre, conv, puesto) {
  const area = esExterno(conv.area) ? 'externos' : 'arena', pila = String(nombre || '').trim().split(/\s+/)[0] || '';
  const hola = pila ? 'Hola, ' + pila.charAt(0).toUpperCase() + pila.slice(1).toLowerCase() : 'Hola';
  const donde = String(conv.nombre || '').split(' — ')[0].trim() + (puesto && puesto.nombre ? ' · ' + puesto.nombre : '');
  const parrafos = ['No recibimos tu confirmación para ' + donde + ' y tuvimos que darle tu lugar a otra persona.',
    'Por favor, no te presentes. Si todavía podés y querés quedar en lista de espera, respondé este mail y te avisamos si se libera un lugar.'];
  const m = armarMailSBS({ kicker: area === 'externos' ? 'Externos' : 'Movistar Arena', titulo: 'Tu lugar fue reasignado', hola, parrafos, firma: `${SITIO}/firmas/firma-rrhh.jpg`, instagram: true });
  return { from: area === 'externos' ? 'convocatorias.externos@show-bs.com' : 'convocatorias.arena@show-bs.com', subject: 'Tu lugar fue reasignado · ' + String(conv.nombre || '').split(' — ')[0].trim(), text: m.text, html: m.html };
}

export async function pasadaBackups({ servicio, resend, simular }) {
  const ahora = new Date(), hora = horaAR(ahora), hoy = diaAR(ahora);
  const ra = await sbJson(servicio, 'backups_auto?select=puesto_id,conv_id,avisar_baja&activo=eq.true&limit=200');
  if (!ra.ok) return { ok: false, error: 'No se pudo leer backups_auto (¿falta correr backups-auto.sql?)', detalle: (ra.data && ra.data.message) || '' };
  const autos = ra.data || [];
  if (!autos.length) return { ok: true, puestos: 0, subieron: 0, mails: 0 };
  if (!simular && (hora < 8 || hora >= 22)) return { ok: true, fuera_de_hora: true, puestos: autos.length, subieron: 0, mails: 0 };

  const rc = await sbJson(servicio, 'config?select=key,value&key=in.(backups_horas,archivadas)');
  const cfg = Object.fromEntries(((rc.ok && rc.data) || []).map(x => [x.key, x.value]));
  const horasGen = Number((cfg.backups_horas || {}).horas) > 0 ? Number(cfg.backups_horas.horas) : 24, horasPu = (cfg.backups_horas || {}).puestos || {};
  // 11-dic (Thomas: «que cuando alguien rechaza, se mande automático, para evitar tener que hacerlo manual»): un puesto puede
  // estar prendido sólo para los rechazos (config.backups_horas.solo_rechazo): sube un back-up cuando se libera un lugar,
  // y a los que no responden no los toca (eso sigue a mano).
  const soloRechazo = (cfg.backups_horas || {}).solo_rechazo || {};
  const archivadas = new Set(Array.isArray(cfg.archivadas) ? cfg.archivadas.map(String) : []);
  const [rv, rp] = await Promise.all([
    sbJson(servicio, `convocatorias?select=id,nombre,area,fecha&id=in.(${ids([...new Set(autos.map(a => a.conv_id))])})`),
    sbJson(servicio, `puestos?select=id,nombre,cupos,conv_id&id=in.(${ids(autos.map(a => a.puesto_id))})`)
  ]);
  if (!rv.ok || !rp.ok) return { ok: false, error: 'No se pudieron leer los eventos o los puestos' };
  const convDe = new Map((rv.data || []).map(c => [c.id, c])), puestoDe = new Map((rp.data || []).map(p => [p.id, p]));

  const total = { ok: true, puestos: 0, subieron: 0, bajaron: 0, mails: 0, avisos: 0, problemas: 0, detalle: [] };
  let quedan = TOPE;
  for (const a of autos) {
    const conv = convDe.get(a.conv_id), puesto = puestoDe.get(a.puesto_id);
    if (!conv || !puesto || archivadas.has(String(conv.id))) continue;
    const fechas = String(conv.fecha || '').split(',').map(x => x.trim()).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort();
    if (fechas.length && fechas[fechas.length - 1] < hoy) continue;   // ya pasó
    total.puestos++;
    const rpo = await sbJson(servicio, `postulaciones?select=id,persona_id,nombre,estado,confirmacion,backup,created_at,asignaciones&conv_id=eq.${conv.id}&puesto_id=eq.${puesto.id}&limit=2000`);
    if (!rpo.ok) { total.problemas++; continue; }
    const posts = rpo.data || [];
    const [rm, rq] = await Promise.all([
      sbJson(servicio, `turnos_mails?select=postulacion_id,fecha,estado,tipo&conv_id=eq.${conv.id}&tipo=in.(${CUENTAN.join(',')})&limit=10000`),
      sbJson(servicio, `backups_cola?select=postulacion_id,email,de,asunto,html,texto,cc,adjuntos,enviado_at&puesto_id=eq.${puesto.id}&enviado_at=is.null&limit=2000`)
    ]);
    if (!rm.ok || !rq.ok) { total.problemas++; continue; }
    const deEstePuesto = new Set(posts.map(p => p.id));
    const plan = planPuesto({ cupos: puesto.cupos, posts, mails: (rm.data || []).filter(m => deEstePuesto.has(m.postulacion_id)), cola: rq.data || [], horas: soloRechazo[puesto.id] ? 0 : Number(horasPu[puesto.id]) > 0 ? Number(horasPu[puesto.id]) : horasGen, ahora: ahora.getTime(), tope: quedan });
    const fila = { evento: conv.nombre, puesto: puesto.nombre, libres: plan.libres, vencidos: plan.vencidos.length, subirian: plan.suben.length, sin_mail_preparado: plan.sinPreparar, faltan: plan.faltan, subieron: 0, bajaron: 0 };
    total.detalle.push(fila);
    if (simular) continue;
    if (!plan.suben.length) { await sbFetch(servicio, `backups_auto?puesto_id=eq.${puesto.id}`, { method: 'PATCH', body: { ultima_pasada: new Date().toISOString() } }); continue; }

    const postDe = new Map(posts.map(p => [p.id, p])), colaDe = new Map((rq.data || []).map(q => [q.postulacion_id, q]));
    let hechos = 0, cortar = false;
    for (const s of plan.suben) {
      const p = postDe.get(s.id), q = colaDe.get(s.id);
      let resendId = null, mandado = false;
      const dias = q ? diasDelGuardado(q.html) : [];
      if (s.mandar) {
        if (!q) continue;
        let adjuntos = [];
        for (const ad of (Array.isArray(q.adjuntos) ? q.adjuntos : [])) { if (ad && ad.url) { try { const x = await adjuntoDeImagen(ad); if (x) adjuntos.push(x); } catch (_) {} } }
        const cc = (Array.isArray(q.cc) ? q.cc : []).filter(x => String(x || '').includes('@'));
        const envio = await mandar(resend, Object.assign({ from: q.de, to: [String(q.email).trim()], subject: q.asunto, text: q.texto, html: sinDiasGuardados(q.html) }, cc.length ? { cc } : {}, adjuntos.length ? { attachments: adjuntos } : {}));
        if (!envio.ok) {
          if (envio.tope) { cortar = true; break; }   // Resend pidió esperar: sigue en la próxima pasada
          total.problemas++;
          await sbFetch(servicio, `backups_cola?postulacion_id=eq.${s.id}`, { method: 'PATCH', body: { error: String(envio.error || '').slice(0, 200) } });
          continue;
        }
        resendId = envio.id; mandado = true; total.mails++; quedan--;
        await sbFetch(servicio, `backups_cola?postulacion_id=eq.${s.id}`, { method: 'PATCH', body: { enviado_at: new Date().toISOString(), error: null } });
        await sbFetch(servicio, 'turnos_mails', { method: 'POST', body: { conv_id: conv.id, postulacion_id: s.id, persona_id: p.persona_id || null, email: q.email, turnos: (/<!--preaviso-->/.test(String(q.html || '')) ? ['preaviso'] : []).concat(dias), tipo: 'confirmacion', enviado_por: 'Automático (back-ups)', resend_id: resendId, estado: 'sent' } });
        await espera(550);
      }
      // Servicios fijos: los días que llevó el mail pasan a «Mail enviado» (leídos justo antes; si no se pueden leer, no se tocan).
      const cambio = { backup: false };
      if (mandado && dias.length) {
        const ra = await sbJson(servicio, `postulaciones?select=asignaciones&id=eq.${s.id}`);
        const m = ra.ok && Array.isArray(ra.data) && ra.data[0] ? avisadosDe(ra.data[0].asignaciones, dias) : null;
        if (m) cambio.asignaciones = m;
      }
      const sube = await sbFetch(servicio, `postulaciones?id=eq.${s.id}`, { method: 'PATCH', body: cambio });
      if (!sube.ok) { total.problemas++; continue; }
      hechos++; fila.subieron++; total.subieron++;
      // Pasados los lugares libres, cada uno que sube ocupa el lugar de alguien que no respondió.
      if (hechos > plan.libres) {
        const bajaId = plan.vencidos[hechos - plan.libres - 1], baja = bajaId && postDe.get(bajaId);
        if (baja) {
          const rb = await sbFetch(servicio, `postulaciones?id=eq.${bajaId}`, { method: 'PATCH', body: { backup: true } });
          if (rb.ok) {
            fila.bajaron++; total.bajaron++;
            if (a.avisar_baja !== false && baja.persona_id) {
              const rper = await sbJson(servicio, `personas?select=email,nombre&id=eq.${baja.persona_id}&limit=1`), per = (rper.data || [])[0];
              if (per && String(per.email || '').includes('@')) {
                const av = avisoDeBaja(per.nombre || baja.nombre, conv, puesto), ev = await mandar(resend, { from: av.from, to: [String(per.email).trim()], subject: av.subject, text: av.text, html: av.html });
                if (ev.ok) { total.avisos++; quedan--; await sbFetch(servicio, 'turnos_mails', { method: 'POST', body: { conv_id: conv.id, postulacion_id: bajaId, persona_id: baja.persona_id, email: per.email, turnos: [], tipo: 'cancelado', enviado_por: 'Automático (back-ups)', resend_id: ev.id, estado: 'sent' } }); await espera(550); }
              }
            }
          }
        }
      }
      if (quedan <= 0) { cortar = true; break; }
    }
    await sbFetch(servicio, `backups_auto?puesto_id=eq.${puesto.id}`, { method: 'PATCH', body: { ultima_pasada: new Date().toISOString(), ultimo_resultado: fila } });
    if (cortar) break;
  }
  return total;
}
