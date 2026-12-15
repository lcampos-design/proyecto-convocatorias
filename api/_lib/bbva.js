// Los pedidos de cuenta en el BBVA, para la planilla que mira el banco (14-dic-2026).
//
// Mercedes: «desde BBVA nos avisaron que desde que empezó diciembre no ven solicitudes nuevas de apertura de cuentas…
// completando los datos dentro de la plataforma, la solicitud quedó guardada, pero no apareció en esa planilla…
// dejar armado el circuito para que las solicitudes que correspondan gestionar lleguen a la misma planilla de BBVA,
// sin tener que trasladarlas manualmente… recuperar las de diciembre, evitando duplicados por CUIL».
//
// Hasta ahora la plataforma sólo armaba un Excel para bajar a mano (Nómina › Cuentas a abrir). Acá se entregan los
// pedidos con las columnas del formulario del banco; el script de Google (apps-script/planilla-presentes.gs, bbva_)
// los agrega a la planilla sin repetir CUIL. Sólo lee: no cambia nada en la base.
//
// No es una función aparte (Vercel admite 12): la atiende api/contratos-firmados.js cuando el pedido trae { bbva: true },
// con la misma clave (PRESENTES_CLAVE).
//   { bbva: true, desde: 'AAAA-MM-DD', quienes: 'nomina' | 'todos' }
//     → { ok, filas: [{ pedido, apellido, nombre, nacimiento, nacionalidad, dni, cuil, email, direccion, localidad, cp, celular }], fuera: {…} }
//
// Quién sale: quien dijo que NO tiene cuenta (en la inscripción o después, en Mis datos), todavía no tiene CBU cargado
// y, según «quienes»:
//   'convocados' (lo de siempre; 14-dic, Mercedes: «el criterio que sea sólo de los que tienen convocatoria… dejemos sólo
//     los que quedan convocados»): está elegido (aprobado o confirmado, no back-up) en un evento con alguna fecha desde
//     «desde». No importa cuándo dijo que no tenía cuenta: si lo convocan ahora, sale.
//   'nomina': está en la nómina y lo pidió desde «desde» · 'todos': también los postulantes sin aprobar. Las pruebas («PRUEBA», «NO GESTIONAR») no salen.

const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';

export const digitos = s => String(s == null ? '' : s).replace(/\D/g, '');
// El documento, del CUIL (los 8 del medio) o tal cual si ya es un DNI.
export function nucleoDe(cuit) { const d = digitos(cuit); return d.length === 11 ? String(Number(d.slice(2, 10))) : d.replace(/^0+/, ''); }
const esPrueba = s => /prueba|no gestionar/i.test([s.nombre, s.apellido, s.nombres, s.domicilio, s.email].join(' '));
function fechaDMA(iso) { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; }
function partirNombre(n) { const t = String(n || '').trim().split(/\s+/).filter(Boolean); return t.length < 2 ? { apellido: t[0] || '', nombre: '' } : { apellido: t[t.length - 1], nombre: t.slice(0, -1).join(' ') }; }

// sols: inscripciones (cualquier orden) · personas: la nómina · cambios: datos_cambios del campo tiene_cuenta.
export function bbvaFilas(sols, personas, cambios, opc) {
  const desde = /^\d{4}-\d{2}-\d{2}/.test(String((opc && opc.desde) || '')) ? String(opc.desde).slice(0, 10) : '2026-12-01';
  const quienes = ['nomina', 'todos'].includes(opc && opc.quienes) ? opc.quienes : 'convocados', todos = quienes === 'todos';
  const fuera = { con_cbu: 0, ahora_tiene_cuenta: 0, no_quiere: 0, anteriores: 0, pruebas: 0, sin_nomina: 0, sin_convocatoria: 0, out: 0, sin_cuil: 0 };
  const idsConv = new Set((opc && opc.convocados) || []), docConv = new Set();
  (personas || []).forEach(p => { const k = nucleoDe(p.cuit); if (k && idsConv.has(p.id)) docConv.add(k); });
  const porDoc = new Map();
  (sols || []).forEach(s => { const k = nucleoDe(s.cuit); if (!k) return; if (!porDoc.has(k)) porDoc.set(k, []); porDoc.get(k).push(s); });
  const nomina = new Map();
  (personas || []).forEach(p => { const k = nucleoDe(p.cuit); if (k && !nomina.has(k)) nomina.set(k, p); });
  const cambio = new Map();   // cuándo dijo que no tiene cuenta desde Mis datos (el último)
  (cambios || []).forEach(c => { if (String(c.despues) !== 'false') return; const k = nucleoDe(c.nucleo), t = String(c.cuando || ''); if (k && t > (cambio.get(k) || '')) cambio.set(k, t); });
  const filas = [];
  porDoc.forEach((lista, k) => {
    lista.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    const s = lista.find(x => x.tiene_cuenta === true || x.tiene_cuenta === false);
    if (!s || !lista.some(x => x.tiene_cuenta === false)) return;
    if (lista.some(x => digitos(x.cbu).length > 0)) { fuera.con_cbu++; return; }
    if (s.tiene_cuenta !== false) { fuera.ahora_tiene_cuenta++; return; }
    // 15-dic: se pregunta si quiere que se la gestionemos. Quien dijo que no (la abre por su cuenta) no va al banco;
    // quien contestó antes de que existiera la pregunta (null) sigue yendo.
    if (s.gestionar_cuenta === false) { fuera.no_quiere++; return; }
    if (lista.some(esPrueba)) { fuera.pruebas++; return; }
    const pedido = [String(s.created_at || ''), cambio.get(k) || ''].sort().pop();
    const p = nomina.get(k);
    if (p && p.out_flag) { fuera.out++; return; }
    if (quienes === 'convocados') { if (!docConv.has(k)) { fuera.sin_convocatoria++; return; } }
    else if (pedido.slice(0, 10) < desde) { fuera.anteriores++; return; }
    if (quienes === 'nomina' && (!p || p.estado === 'pendiente')) { fuera.sin_nomina++; return; }
    const cuil = digitos((p && p.cuit) || s.cuit);
    if (cuil.length !== 11) { fuera.sin_cuil++; return; }
    const an = partirNombre(s.nombre || (p && p.nombre));
    filas.push({ pedido, apellido: String(s.apellido || an.apellido).trim(), nombre: String(s.nombres || an.nombre).trim(), nacimiento: fechaDMA(s.fecha_nacimiento),
      nacionalidad: String(s.nacionalidad || '').trim(), dni: k, cuil, email: String((p && p.email) || s.email || '').trim(), direccion: String(s.domicilio || '').trim(),
      localidad: String(s.localidad || '').trim(), cp: String(s.codigo_postal || '').trim(), celular: String((p && p.tel) || s.tel || '').trim() });
  });
  filas.sort((a, b) => a.pedido.localeCompare(b.pedido));
  return { filas, fuera, quienes };
}
// Quiénes están elegidos en un evento con alguna fecha desde «desde» (ids de personas).
export function convocadosDe(convs, posts, desde) {
  const d = /^\d{4}-\d{2}-\d{2}/.test(String(desde || '')) ? String(desde).slice(0, 10) : '2026-12-01';
  const vale = new Set((convs || []).filter(c => c.disp_general !== true && !/disponibilidad general/i.test(c.nombre || '')
    && String(c.fecha || '').split(',').some(f => /^\d{4}-\d{2}-\d{2}$/.test(f.trim()) && f.trim() >= d)).map(c => c.id));
  const ids = new Set();
  (posts || []).forEach(x => { if (!x.persona_id || x.backup || x.estado === 'rechazado' || !vale.has(x.conv_id)) return;
    if (x.estado === 'aprobado' || x.estado === 'confirmado' || x.confirmacion === 'si') ids.add(x.persona_id); });
  return ids;
}

async function todo(servicio, ruta) {
  const out = [];
  for (let desde = 0; desde < 60000; desde += 1000) {
    const r = await fetch(`${SB_URL}/rest/v1/${ruta}&limit=1000&offset=${desde}`, { headers: { apikey: servicio, Authorization: `Bearer ${servicio}` } });
    if (!r.ok) throw new Error((await r.text()).slice(0, 300));
    const d = await r.json(); out.push(...d);
    if (d.length < 1000) break;
  }
  return out;
}

export async function bbvaHandler(cuerpo, servicio, res) {
  try {
    const [sols, personas, cambios, convs, posts] = await Promise.all([
      // Con gestionar_cuenta (bbva-gestionar.sql); si la columna todavía no está, sin ella.
      todo(servicio, 'solicitudes?select=id,cuit,nombre,email,tel,localidad,fecha_nacimiento,apellido,nombres,nacionalidad,domicilio,codigo_postal,cbu,tiene_cuenta,gestionar_cuenta,created_at&tiene_cuenta=not.is.null&order=created_at.desc,id')
        .catch(() => todo(servicio, 'solicitudes?select=id,cuit,nombre,email,tel,localidad,fecha_nacimiento,apellido,nombres,nacionalidad,domicilio,codigo_postal,cbu,tiene_cuenta,created_at&tiene_cuenta=not.is.null&order=created_at.desc,id')),
      todo(servicio, 'personas?select=id,cuit,nombre,email,tel,estado,out_flag&order=id'),
      todo(servicio, 'datos_cambios?select=nucleo,despues,cuando&campo=eq.tiene_cuenta&order=cuando.desc,id').catch(() => []),
      todo(servicio, 'convocatorias?select=id,nombre,fecha,disp_general&order=id'),
      todo(servicio, 'postulaciones?select=id,persona_id,conv_id,estado,confirmacion,backup&estado=neq.rechazado&order=id')
    ]);
    const r = bbvaFilas(sols, personas, cambios, { desde: cuerpo.desde, quienes: cuerpo.quienes, convocados: convocadosDe(convs, posts, cuerpo.desde) });
    return res.status(200).json({ ok: true, filas: r.filas, fuera: r.fuera, quienes: r.quienes });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'No se pudieron leer los pedidos de cuenta', detalle: String((err && err.message) || err).slice(0, 300) });
  }
}
