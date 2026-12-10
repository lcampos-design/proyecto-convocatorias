// Los dos mails del show que manda el script de Google desde convocatorias.arena (8-dic, Thomas: que tengan el diseño
// de SBS y el saludo de Navidad): el reporte de incidencias (a la 1:30) y el informe para socios (al día siguiente).
// Los arma el servidor con el marco de todos los mails (mail-sbs.js), así la Navidad se prende y se apaga con
// navidad.js como el resto. Los textos son los que tenía el script; si el script recibe estos mails, usa estos.
import { esc, SITIO, FIRMA_RRHH, navidadLista, saludoNavidad } from './mail-sbs.js';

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
// 10-dic (Thomas: «no volvimos a lo anterior, dejando lo de felices fiestas»): estos dos mails van con el diseño que
// tenían en el script de Google (la tarjeta blanca sobre gris, el logo redondo, la firma de RR. HH.) y, debajo del logo,
// el saludo de Navidad mientras esté prendido. El resto de los mails sigue con el marco de mail-sbs.js.
const FT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const P = 'margin:0 0 16px;font-size:15px;line-height:1.65;color:#374151';
const pT = t => `<p style="${P}">${esc(t)}</p>`;
// El saludo de mail-sbs.js, a la misma altura del logo y contra el costado derecho (10-dic, Thomas).
const saludoTarjeta = () => saludoNavidad().replace('align="center" ', 'align="right" ').replace('margin:16px auto 0', 'margin:0 0 0 auto');

function armar({ titulo, hola, parrafos, boton, link, todos, firmaTexto, pie }) {
  const html = `<div style="background:#f5f5f7;margin:0;padding:32px 16px;font-family:${FT}">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:40px 44px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px"><tr>
    <td style="vertical-align:middle;width:56px"><img src="${SITIO}/logo-sbs.png" alt="Show Business Solutions" width="56" height="56" style="display:block;width:56px;height:56px;border:0"></td>
    <td align="right" style="vertical-align:middle;text-align:right">${saludoTarjeta()}</td>
  </tr></table>
  ${pT(hola + ':')}${parrafos.map(pT).join('')}
  ${link ? `<p style="margin:22px 0"><a href="${esc(link)}" style="display:inline-block;background:#0f1117;color:#ffffff;text-decoration:none;font-size:16px;font-weight:bold;padding:14px 26px;border-radius:10px">${esc(boton)}</a></p>` : ''}
  ${todos ? `<p style="${P}">Todos los informes de los shows, en un solo lugar: <a href="${esc(todos)}" style="color:#0f1117;font-weight:bold">ver todos los informes</a>.</p>` : ''}
  <div style="margin-top:28px;padding-top:22px;border-top:1px solid #ececf1"><img src="${FIRMA_RRHH}" alt="Show Business Solutions · Gerencia de RR. HH." width="300" style="max-width:300px;width:100%;height:auto;display:block;border:0"></div>
</div>${pie ? `
<div style="max-width:560px;margin:16px auto 0;text-align:center;font-size:11px;color:#9ca3af;line-height:1.7">Show Business Solutions · <a href="https://show-bs.com/" style="color:#9ca3af;text-decoration:underline">show-bs.com</a><br>Instagram <a href="https://www.instagram.com/showbs/" style="color:#9ca3af;text-decoration:underline">@showbs</a> · <a href="https://www.instagram.com/showbspain/" style="color:#9ca3af;text-decoration:underline">@showbspain</a></div>` : ''}
</div>`;
  const text = [hola + ':', ''].concat(parrafos.flatMap(p => [p, '']),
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
    boton: 'Ver el informe', link: show.link, todos: show.link_todos, firmaTexto: 'Show Business Solutions · convocatorias.arena@show-bs.com', pie: true
  });
  const socios = show.link_socios ? armar({
    titulo: 'Informe del show', hola: 'Hola',
    parrafos: ['Les compartimos el informe del show de ' + show.nombre + ' del ' + cuando + ' en el ' + lugar + ': los contratos, el personal y las incidencias, en un solo lugar.',
      'Está siempre actualizado (por ejemplo, con los contratos que se firmen después). Si lo necesitan en PDF, se descarga desde ahí.'],
    boton: 'Ver el informe', link: show.link_socios, todos: show.link_todos_socios, firmaTexto: 'Gerencia de RR. HH. · Show Business Solutions'
  }) : null;
  return { reporte, socios };
}
