// Las incidencias repetidas no salen dos veces en el informe (15-dic-2026).
//
// Thomas: «hay incidencias, por ej. de ayer, que salieron repetidas; hay que buscar que si es muy notorio que es
// repetición de lugar, hecho, etc. no salgan repetidas». Pasa cuando dos personas cargan lo mismo (el supervisor de la
// zona y el coordinador, o dos celulares de la misma cuenta).
//
// Es la misma sólo cuando es muy notorio (15-dic, después de mirar todas las del piloto: de 82 pares del mismo sector y
// el mismo hecho con minutos de diferencia, casi todos eran casos distintos —cada persona que sale a buscar un abrigo por
// los molinetes, cada desmayo en el campo, cada reubicación—, así que parecerse no alcanza):
//   · mismo show, mismo sector y mismo hecho (categoría y tipo), cargadas con hasta 20 minutos de diferencia;
//   · las dos dicen dónde, y es el mismo lugar (las mismas palabras, en cualquier orden);
//   · las dos tienen una nota de verdad (40 letras o más) y es la misma: igual, una dentro de la otra, o casi igual
//     (9 de cada 10 palabras) con los mismos números (otro palco, otra fila u otra butaca es otro caso).
// Sin nota o sin lugar no se junta nada: dos desmayos seguidos en el campo son dos desmayos.
// En la base no se toca nada: quedan todas. En el informe sale una sola, la primera que se cargó, con lo de las demás
// sumado (el nivel más alto, las acciones de todas, la nota y la ubicación más completas, la resolución si alguna se
// resolvió, las fotos y las notas de todas) y «veces» con cuántas eran.

const VENTANA_MIN = 20, NOTA_MIN = 40;
const plano = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'en', 'un', 'una', 'y', 'a', 'al', 'con', 'por', 'se', 'que', 'lo', 'le', 'su', 'no', 'es', 'para']);
const palabras = s => new Set(plano(s).split(' ').filter(w => w && !VACIAS.has(w)));
const iguales = (A, B) => A.size === B.size && [...A].every(w => B.has(w));
function mismoLugar(a, b) { const A = palabras(a), B = palabras(b); return A.size > 0 && iguales(A, B); }
function mismaNota(a, b) {
  const A = plano(a), B = plano(b);
  if (A.length < NOTA_MIN || B.length < NOTA_MIN) return false;
  if (A === B || A.includes(B) || B.includes(A)) return true;
  const nums = s => new Set(s.split(' ').filter(w => /\d/.test(w)));
  if (!iguales(nums(A), nums(B))) return false;
  const pa = palabras(A), pb = palabras(B); let comunes = 0; pa.forEach(w => { if (pb.has(w)) comunes++; });
  return comunes / (pa.size + pb.size - comunes) >= 0.9;
}
export function esLaMisma(a, b) {
  if (!a || !b || plano(a.sector) !== plano(b.sector) || plano(a.categoria) !== plano(b.categoria) || plano(a.tipo) !== plano(b.tipo)) return false;
  const min = Math.abs(new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) / 60000;
  if (!(min <= VENTANA_MIN)) return false;
  return mismoLugar(a.ubicacion, b.ubicacion) && mismaNota(a.nota, b.nota);
}
const masLargo = (a, b) => String(b == null ? '' : b).trim().length > String(a == null ? '' : a).trim().length ? b : a;
function sumar(base, otra) {
  const r = Object.assign({}, base);
  r.nivel = Math.max(Number(base.nivel) || 1, Number(otra.nivel) || 1);
  r.acciones = [...new Set([...(Array.isArray(base.acciones) ? base.acciones : []), ...(Array.isArray(otra.acciones) ? otra.acciones : [])])];
  r.nota = masLargo(base.nota, otra.nota); r.ubicacion = masLargo(base.ubicacion, otra.ubicacion);
  // Resuelta si alguna se resolvió; si las dos, la que tiene la resolución escrita por alguien (no el cierre del final).
  const res = [base, otra].filter(x => x.estado === 'resuelta').sort((x, y) => (x.resuelta_at ? 0 : 1) - (y.resuelta_at ? 0 : 1) || String(x.resuelta_at || '').localeCompare(String(y.resuelta_at || '')))[0];
  if (res) { r.estado = 'resuelta'; r.resolucion = res.resolucion; r.resuelta_at = res.resuelta_at; }
  if (Array.isArray(base.archivos) || Array.isArray(otra.archivos)) { const v = new Set(); r.archivos = [...(base.archivos || []), ...(otra.archivos || [])].filter(a => a && !v.has(a.path) && v.add(a.path)); }
  if (Array.isArray(base.detalles) || Array.isArray(otra.detalles)) r.detalles = [...(base.detalles || []), ...(otra.detalles || [])];
  if (!base.extra && otra.extra) r.extra = otra.extra;
  r.veces = (base.veces || 1) + (otra.veces || 1);
  r.repetidas = [...(base.repetidas || []), otra.id].filter(Boolean);
  return r;
}
// La lista sin las repetidas, en el orden en que vino. Cada show (conv_id) por su lado.
export function sinRepetidas(lista) {
  const orden = (lista || []).slice().sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const grupos = [];   // { rep, ultima }: se compara con la última que entró al grupo, así una tercera a los 25 min de la primera también cuenta
  orden.forEach(i => {
    const g = grupos.find(x => (x.rep.conv_id || '') === (i.conv_id || '') && (esLaMisma(x.ultima, i) || esLaMisma(x.primera, i)));
    if (g) { g.rep = sumar(g.rep, i); g.ultima = i; } else grupos.push({ rep: i, primera: i, ultima: i });
  });
  const porId = new Map(grupos.map(g => [g.primera, g.rep]));
  return (lista || []).filter(i => porId.has(i)).map(i => porId.get(i));
}
