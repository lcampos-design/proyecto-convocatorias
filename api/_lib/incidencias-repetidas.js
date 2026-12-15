// Las incidencias repetidas no salen dos veces en el informe (15-dic-2026).
//
// Thomas: «hay incidencias, por ej. de ayer, que salieron repetidas; hay que buscar que si es muy notorio que es
// repetición de lugar, hecho, etc. no salgan repetidas». Pasa cuando dos personas cargan lo mismo (el supervisor de la
// zona y el coordinador, o dos celulares de la misma cuenta).
//
// Es la misma cuando coinciden el sector y el hecho (categoría y tipo), se cargaron con pocos minutos de diferencia y
// la ubicación no dice otra cosa:
//   · la ubicación es la misma, una contiene a la otra o los números de una (fila, puerta, sector) están todos en la otra → hasta 20 minutos;
//   · una sola tiene ubicación → hasta 20 minutos;
//   · ninguna tiene ubicación → hasta 20 minutos si las notas se parecen (o no hay notas), y si no, hasta 5;
//   · las dos tienen ubicación y son distintas → no es la misma.
// En la base no se toca nada: quedan todas. En el informe sale una sola, la primera que se cargó, con lo de las demás
// sumado (el nivel más alto, las acciones de todas, la nota y la ubicación más completas, la resolución si alguna se
// resolvió, las fotos y las notas de todas) y «veces» con cuántas eran.

const VENTANA_MIN = 20, VENTANA_SIN_DATOS_MIN = 5;
const plano = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'en', 'un', 'una', 'y', 'a', 'al', 'con', 'por', 'se', 'que', 'lo', 'le', 'su', 'no', 'es', 'para']);
const palabras = s => plano(s).split(' ').filter(w => w && !VACIAS.has(w));
function parecidas(a, b) {
  const A = new Set(palabras(a)), B = new Set(palabras(b)); if (!A.size || !B.size) return A.size === B.size;
  let comunes = 0; A.forEach(w => { if (B.has(w)) comunes++; });
  return comunes / Math.min(A.size, B.size) >= 0.5;
}
function ubicacionIgual(a, b) {
  const A = plano(a), B = plano(b);
  if (A === B || A.includes(B) || B.includes(A)) return true;
  const nums = s => new Set(s.split(' ').filter(w => /\d/.test(w))), nA = nums(A), nB = nums(B);
  // Con números en las dos (fila, puerta, sector): todos los de la más corta tienen que estar en la otra.
  if (nA.size && nB.size) { const [c, l] = nA.size <= nB.size ? [nA, nB] : [nB, nA]; let todos = true; c.forEach(n => { if (!l.has(n)) todos = false; }); return todos; }
  return parecidas(A, B);
}
export function esLaMisma(a, b) {
  if (!a || !b || plano(a.sector) !== plano(b.sector) || plano(a.categoria) !== plano(b.categoria) || plano(a.tipo) !== plano(b.tipo)) return false;
  const min = Math.abs(new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) / 60000;
  if (!(min <= VENTANA_MIN)) return false;
  const ua = plano(a.ubicacion), ub = plano(b.ubicacion);
  if (ua && ub) return ubicacionIgual(ua, ub);
  if (ua || ub) return true;
  return min <= VENTANA_SIN_DATOS_MIN || parecidas(a.nota, b.nota);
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
