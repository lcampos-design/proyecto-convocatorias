// Las áreas de las convocatorias, del lado del servidor.
// Los servicios fijos (2-dic: Campo de Polo, Colón Fábrica, Mafalda Inmersivo; 9-dic: Teatro Colón y los que se suman
// desde el panel, con área «fijo_…») van como Externos: casilla, lugar del mail, contrato con la P y carpeta del Drive.
export const FIJOS = ['campo_polo', 'colon_fabrica', 'mafalda_inmersivo'];
export function esFijo(area) { const a = String(area || '').trim().toLowerCase(); return FIJOS.includes(a) || a.startsWith('fijo_'); }
// 30-dic: el personal fijo de un servicio fijo. El puesto dice «fijo» o «fija» («Boletero fijo» en Colón Fábrica, «Boletera
// fija» en Mafalda): va con sueldo, así que no lleva mail de confirmación ni contrato con la P. Igual que en el panel
// (esPuestoFijoNombre) y en la app (svPuestoFijo).
export function esPuestoFijo(nombre) { return /(^|[^a-z])fij[oa]s?([^a-z]|$)/.test(String(nombre || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')); }
// 30-dic (Thomas: «agregar Mesa de Entrada al Arena, que es un servicio fijo mensual»): un servicio fijo del Arena. Es fijo
// (meses, calendario, presente y contrato con la P), pero es del Arena: casilla y lugar del Arena, sin el segundo mail de
// Externos, y su contrato es el del mes, que se liquida por los días trabajados. Igual que en el panel (FIJOS_ARENA).
export const FIJOS_ARENA = ['fijo_mesa_entrada'];
export function esFijoArena(area) { return FIJOS_ARENA.includes(String(area || '').trim().toLowerCase()); }
export function esExterno(area) { const a = String(area || '').trim().toLowerCase(); return a.startsWith('ext') || (esFijo(a) && !esFijoArena(a)); }
