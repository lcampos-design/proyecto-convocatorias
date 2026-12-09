// Las áreas de las convocatorias, del lado del servidor.
// Los servicios fijos (2-dic: Campo de Polo, Colón Fábrica, Mafalda Inmersivo; 9-dic: Teatro Colón y los que se suman
// desde el panel, con área «fijo_…») van como Externos: casilla, lugar del mail, contrato con la P y carpeta del Drive.
export const FIJOS = ['campo_polo', 'colon_fabrica', 'mafalda_inmersivo'];
export function esFijo(area) { const a = String(area || '').trim().toLowerCase(); return FIJOS.includes(a) || a.startsWith('fijo_'); }
export function esExterno(area) { const a = String(area || '').trim().toLowerCase(); return a.startsWith('ext') || esFijo(a); }
