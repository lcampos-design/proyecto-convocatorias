// Los dos mails del show que manda el script de Google desde convocatorias.arena (8-dic, Thomas: que tengan el diseño
// de SBS y el saludo de Navidad): el reporte de incidencias (a la 1:30) y el informe para socios (al día siguiente).
// Los arma el servidor con el marco de todos los mails (mail-sbs.js), así la Navidad se prende y se apaga con
// navidad.js como el resto. Los textos son los que tenía el script; si el script recibe estos mails, usa estos.
import { marcoMail, parrafo, botonHtml, esc, FIRMA_RRHH, navidadLista } from './mail-sbs.js';

const F = "Poppins,'Segoe UI',Helvetica,Arial,sans-serif";   // la de mail-sbs.js
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// "sábado 6 de diciembre"
export function cuandoDe(fecha) {
  const d = new Date(fecha + 'T12:00:00-03:00');
  return DIAS[d.getUTCDay()] + ' ' + Number(fecha.slice(8, 10)) + ' de ' + MESES[Number(fecha.slice(5, 7)) - 1];
}
// "3 incidencias, todas resueltas." / "no se registraron incidencias."
export function detalleIncidencias(lista) {
  const total = (lista || []).length, resueltas = (lista || []).filter(i => i.estado === 'resuelta').length;
  if (!total) return 'no se registraron incidencias.';
  const res = resueltas === total ? (total === 1 ? 'resuelta' : 'todas resueltas') : resueltas + (resueltas === 1 ? ' resuelta' : ' resueltas');
  return total + (total === 1 ? ' incidencia' : ' incidencias') + ', ' + res + '.';
}
// La carpeta con todos los informes: un renglón con el link (sin negrita: es texto corrido).
const todosHtml = link => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#2b2b2b;font-family:${F}">Todos los informes de los shows, en un solo lugar: <a href="${esc(link)}" style="color:#1a1a1a;text-decoration:underline">ver todos los informes</a>.</p>`;

function armar({ titulo, hola, parrafos, boton, link, todos, firmaTexto }) {
  const cuerpo = [parrafo(hola + ':'), ...parrafos.map(parrafo), link ? botonHtml(boton, link) : '', todos ? todosHtml(todos) : ''].filter(Boolean).join('\n    ');
  const html = marcoMail({ kicker: 'Movistar Arena', titulo, cuerpo, firma: FIRMA_RRHH, instagram: true });
  const text = ['Movistar Arena', titulo, '', hola + ':', ''].concat(parrafos.flatMap(p => [p, '']),
    link ? [boton + ': ' + link, ''] : [], todos ? ['Todos los informes, en un solo lugar: ' + todos, ''] : [], ['Saludos,', firmaTexto]).join('\n');
  return { html, text };
}

// show: { nombre, venue, fecha, link, link_socios, link_todos, link_todos_socios }; lista: sus incidencias.
export async function mailsDelShow(show, lista) {
  await navidadLista;   // el saludo de Navidad, si está prendido
  const lugar = show.venue || 'Movistar Arena', cuando = cuandoDe(show.fecha);
  const reporte = armar({
    titulo: 'Reporte de incidencias', hola: 'Hola a todos',
    parrafos: ['Les compartimos el reporte de incidencias del show de ' + show.nombre + ' del ' + cuando + ' en el ' + lugar + ': ' + detalleIncidencias(lista),
      'Pueden verlo en el sistema, siempre actualizado, con el resumen y la línea de tiempo de cada incidencia. Si lo necesitan en PDF, se descarga desde ahí.'],
    boton: 'Ver el informe', link: show.link, todos: show.link_todos, firmaTexto: 'Show Business Solutions · convocatorias.arena@show-bs.com'
  });
  const socios = show.link_socios ? armar({
    titulo: 'Informe del show', hola: 'Hola',
    parrafos: ['Les compartimos el informe del show de ' + show.nombre + ' del ' + cuando + ' en el ' + lugar + ': los contratos, el personal y las incidencias, en un solo lugar.',
      'Está siempre actualizado (por ejemplo, con los contratos que se firmen después). Si lo necesitan en PDF, se descarga desde ahí.'],
    boton: 'Ver el informe', link: show.link_socios, todos: show.link_todos_socios, firmaTexto: 'Gerencia de RR. HH. · Show Business Solutions'
  }) : null;
  return { reporte, socios };
}
