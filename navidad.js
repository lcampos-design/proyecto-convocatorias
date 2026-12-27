/* Navidad en la plataforma (8-dic-2026, Thomas: «nieve y estrellas y el arbolito… algo como SBS te desea felices
   fiestas… toda la plataforma con lo mismo»). Se apaga sola después de Reyes (27-dic, Thomas: «en Reyes cortamos»):
   va hasta el 6 de enero de 2027 inclusive, hora de Buenos Aires.

   Un solo archivo para todo: el panel, la app de supervisores (Arena y Externos), la gerencia, los informes (también
   el PDF que arma el servidor y el del mail de la noche, que leen este archivo del sitio) y las páginas públicas.
   Para sacarlo antes: ACTIVA = false (o borrar el archivo; las páginas siguen andando sin él).

   - La nieve: pocos copitos, con CSS (sólo transform), sin tapar clics, debajo de las ventanas y los menús. No sale al
     imprimir ni con «reducir movimiento». Se pausa tocando el saludo (queda guardado en ese dispositivo).
   - El saludo: el arbolito con «SBS TE DESEA FELICES FIESTAS» y unas estrellitas, en el ingreso y en la portada de
     cada lugar. En el informe, quieto, arriba a la derecha. */
(function (w) {
  'use strict';
  var HASTA = Date.UTC(2027, 0, 7, 3, 0, 0);   // el 7 de enero de 2027 a las 0:00 de Buenos Aires (UTC−3)
  var ACTIVA = Date.now() < HASTA;
  var TEXTO = '<b>SBS</b> TE DESEA <b>FELICES FIESTAS</b>';   // en mayúsculas, «SBS» y «FELICES FIESTAS» en negrita (8-dic, Thomas)

  // El copito de nieve (8-dic, Thomas: «estilo copito de nieve»; después, «sacar contorno de los copitos»): seis
  // brazos con ramitas, de un solo color y sin borde. Blanco sobre las pantallas oscuras; plateado sobre las claras,
  // porque blanco sobre blanco no se ve. Dos dibujos, para que no sean todos iguales.
  function copoSVG(brazo, centro, color) {
    var g = '';
    for (var i = 0; i < 6; i++) g += '<path transform="rotate(' + (i * 60) + ')" d="' + brazo + '"/>';
    var c = centro ? '<circle r="1.7"/>' : '';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-12 -12 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round">'
      + '<g stroke="' + color + '" stroke-width="2.1">' + g + c + '</g></svg>';
  }
  function fondo(svg) { return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")'; }
  var BRAZO1 = 'M0 0V-10M0-6.4L-3-9.1M0-6.4L3-9.1M0-3.4L-2.1-5.2M0-3.4L2.1-5.2';
  var BRAZO2 = 'M0-2V-10M0-7.6L-2.3-9.6M0-7.6L2.3-9.6M0-4.7L-3.1-6.9M0-4.7L3.1-6.9';
  var PLATA = '#C3CBD4', BLANCO = '#FFFFFF';
  var PLATA1 = fondo(copoSVG(BRAZO1, false, PLATA)), PLATA2 = fondo(copoSVG(BRAZO2, true, PLATA));
  var BLANCO1 = fondo(copoSVG(BRAZO1, false, BLANCO)), BLANCO2 = fondo(copoSVG(BRAZO2, true, BLANCO));

  // El arbolito (40 × 52). colores: los de SBS sobre claro (el informe y los fondos blancos).
  function arbolSVG(ancho, fijo) {
    var alto = Math.round(ancho * 52 / 40);
    var f = fijo
      ? { a1: ' fill="#2B2B2B"', a2: ' fill="#3D3D3D"', tr: ' fill="#6B6B6B"', b1: ' fill="#E9ECEF"', b2: ' fill="#BFC4CC"', es: ' fill="#D4A72C"' }
      : { a1: ' class="nv-a1"', a2: ' class="nv-a2"', tr: ' class="nv-tr"', b1: ' class="nv-b1"', b2: ' class="nv-b2"', es: ' class="nv-es"' };
    return '<svg class="nv-arbol" width="' + ancho + '" height="' + alto + '" viewBox="0 0 40 52" aria-hidden="true" focusable="false">'
      + '<polygon points="20,24 38,44 2,44"' + f.a1 + '/><polygon points="20,15 34,33 6,33"' + f.a2 + '/><polygon points="20,8 30,22 10,22"' + f.a1 + '/>'
      + '<rect x="17" y="44" width="6" height="6" rx="1"' + f.tr + '/>'
      + '<circle cx="15" cy="29" r="2"' + f.b1 + '/><circle cx="26" cy="27" r="2"' + f.b2 + '/><circle cx="11" cy="40" r="2"' + f.b2 + '/>'
      + '<circle cx="22" cy="37" r="2"' + f.es + '/><circle cx="30" cy="41" r="2"' + f.b1 + '/>'
      + '<path d="M20 0C20.8 3.6 22.4 5.2 26 6C22.4 6.8 20.8 8.4 20 12C19.2 8.4 17.6 6.8 14 6C17.6 5.2 19.2 3.6 20 0Z"' + f.es + '/></svg>';
  }
  function estrellaSVG(cls, tam) {
    return '<svg class="nv-chispa ' + cls + '" width="' + tam + '" height="' + tam + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
      + '<path d="M12 0C13 8 16 11 24 12C16 13 13 16 12 24C11 16 8 13 0 12C8 11 11 8 12 0Z"/></svg>';
  }

  // Para el informe del show (la gerencia, la app y el servidor lo ponen en la cabecera): quieto y con colores fijos,
  // así sale igual en pantalla, impreso y en el PDF.
  function informe() {
    if (!ACTIVA) return '';
    return '<div class="nv-inf" style="margin-left:auto;display:flex;align-items:center;gap:8px;flex:0 0 auto;font-size:11px;letter-spacing:.03em;color:#5C5C5C;white-space:nowrap">'
      + '<svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true" style="align-self:flex-start"><path fill="#D4A72C" d="M12 0C13 8 16 11 24 12C16 13 13 16 12 24C11 16 8 13 0 12C8 11 11 8 12 0Z"/></svg>'
      + arbolSVG(24, true) + '<span>' + TEXTO + '</span></div>';
  }
  w.sbsNavidad = { activa: ACTIVA, hasta: HASTA, informe: informe };
  if (!ACTIVA || typeof document === 'undefined' || !document.documentElement) return;

  var raiz = document.documentElement;
  var guardado = function () { try { return localStorage.getItem('nv-nieve') === 'no'; } catch (_) { return false; } };
  if (guardado()) raiz.classList.add('nv-sin-nieve');
  // La gerencia y la app tienen tema claro/oscuro (oscuro de entrada): el arbolito cambia con el tema.
  if (document.querySelector('.tema-menu')) raiz.classList.add('nv-temas');

  var OSC = '--nv-a1:#2B2B2B;--nv-a2:#3D3D3D;--nv-tr:#6B6B6B;--nv-b1:#E9ECEF;--nv-b2:#BFC4CC';   // sobre claro
  var CLA = '--nv-a1:#E6E6E6;--nv-a2:#CFCFCF;--nv-tr:#9A9A9A;--nv-b1:#5A5A5A;--nv-b2:#8E8E8E';   // sobre oscuro
  var css = ''
    + '.nv-nieve{position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:45}'
    + '.nv-copo{position:absolute;top:-22px;background:' + PLATA1 + ' center/contain no-repeat;'
    + 'animation:nv-caerA linear infinite;will-change:transform}'
    + '.nv-copo.d2{background-image:' + PLATA2 + '}'
    // La gerencia y la app en oscuro: blancos (con el mismo criterio que el arbolito).
    + 'html.nv-temas .nv-copo{background-image:' + BLANCO1 + '}html.nv-temas .nv-copo.d2{background-image:' + BLANCO2 + '}'
    + '@media (prefers-color-scheme:light){html.nv-temas:not([data-tema="oscuro"]) .nv-copo{background-image:' + PLATA1 + '}html.nv-temas:not([data-tema="oscuro"]) .nv-copo.d2{background-image:' + PLATA2 + '}}'
    + 'html.nv-temas[data-tema="claro"] .nv-copo{background-image:' + PLATA1 + '}html.nv-temas[data-tema="claro"] .nv-copo.d2{background-image:' + PLATA2 + '}'
    + '.nv-copo.b{animation-name:nv-caerB}.nv-copo.c{animation-name:nv-caerC}'
    // Caen girando despacio (sólo transform, como antes).
    + '@keyframes nv-caerA{from{transform:translate3d(0,0,0) rotate(0deg)}50%{transform:translate3d(16px,52vh,0) rotate(90deg)}to{transform:translate3d(-6px,104vh,0) rotate(180deg)}}'
    + '@keyframes nv-caerB{from{transform:translate3d(0,0,0) rotate(0deg)}50%{transform:translate3d(-18px,52vh,0) rotate(-90deg)}to{transform:translate3d(8px,104vh,0) rotate(-180deg)}}'
    + '@keyframes nv-caerC{from{transform:translate3d(0,0,0) rotate(0deg)}to{transform:translate3d(12px,104vh,0) rotate(120deg)}}'
    + '.nv-nieve.nv-arriba{z-index:1001}'   // el ingreso del panel tapa todo (z-index 1000): la nieve, arriba
    + '.nv-sin-nieve .nv-nieve{display:none}'
    + '.nv-saludo{' + OSC + ';--nv-es:#D4A72C;position:relative;display:inline-flex;align-items:center;gap:8px;margin:0;padding:4px 10px 4px 6px;'
    + 'background:none;border:0;border-radius:999px;font:inherit;font-size:12.5px;font-weight:400;letter-spacing:0;text-transform:none;line-height:1.2;color:inherit;cursor:pointer;white-space:nowrap;text-align:left;-webkit-tap-highlight-color:transparent}'
    + '.nv-saludo:focus-visible{outline:2px solid currentColor;outline-offset:2px}'
    + '.nv-saludo .nv-txt{opacity:.85;font-weight:400;font-size:inherit;color:inherit;letter-spacing:.03em;text-transform:none}'
    + '.nv-saludo .nv-txt b{font-weight:700;font-size:inherit;color:inherit;letter-spacing:inherit}'
    + '.nv-claro{' + CLA + '}'
    + 'html.nv-temas .nv-saludo{' + CLA + '}'
    + '@media (prefers-color-scheme:light){html.nv-temas:not([data-tema="oscuro"]) .nv-saludo{' + OSC + '}}'
    + 'html.nv-temas[data-tema="claro"] .nv-saludo{' + OSC + '}'
    + '.nv-arbol{display:block;flex:0 0 auto}.nv-a1{fill:var(--nv-a1)}.nv-a2{fill:var(--nv-a2)}.nv-tr{fill:var(--nv-tr)}.nv-b1{fill:var(--nv-b1)}.nv-b2{fill:var(--nv-b2)}.nv-es{fill:var(--nv-es)}'
    + '.nv-chispa{position:absolute;fill:#D4A72C;pointer-events:none;animation:nv-titilar 2.6s ease-in-out infinite}'
    + '.nv-chispa.c1{left:-6px;top:-5px;animation-delay:-.4s}.nv-chispa.c2{right:-4px;top:-6px;animation-delay:-1.5s}.nv-chispa.c3{right:18%;bottom:-6px;animation-delay:-2.1s}'
    + '@keyframes nv-titilar{0%,100%{opacity:.25;transform:scale(.6) rotate(0deg)}50%{opacity:1;transform:scale(1) rotate(20deg)}}'
    // El grande, en el ingreso: debajo del botón, centrado.
    + '.nv-ingreso{display:flex;justify-content:center;margin-top:18px}.nv-ingreso .nv-saludo{font-size:13.5px;gap:10px}'
    // Cada lugar:
    + '#sec-dashboard>.sec-cab>.nv-saludo{margin-left:auto}'                                   // el panel: el Dashboard
    // la app y la gerencia: la portada, sin la caja gris de atrás (9-dic, Thomas: «se ve medio feo con ese cuadrado atrás»)
    + '.nv-portada{margin-top:10px}.nv-portada .nv-saludo{padding:4px 10px 4px 4px}'
    // 10-dic (Thomas: «ponerlo en la barra de arriba»): en la app y en la sala, en la barra, a la derecha, antes de los botones; en un celular, sólo el arbolito
    + '.nv-barra{margin-left:auto;flex:0 0 auto}.nv-barra~.sv-acc,.nv-barra~.bar-acc,.nv-barra~.hdr-actions{margin-left:0}@media (max-width:1560px){.app-hdr .nv-barra .nv-txt{display:none}}'
    + '@media (max-width:820px){.nv-barra .nv-txt{display:none}.nv-barra{padding:4px 6px}}'
    // las públicas: a la derecha, en el mismo renglón que el título (9-dic, Thomas: «evitar que estén en dos renglones»);
    // en las de título alto, arriba a la derecha
    + '.page-header>.nv-fila{position:absolute;right:14px;top:50%;transform:translateY(-50%);display:flex;z-index:1}'
    + '.page-header>.nv-fila.nv-arr{top:10px;transform:none}'
    + '.page-header.nv-izq{justify-content:flex-start}.page-header.nv-baja{padding-top:50px}'
    + '.nv-fila.nv-corto .nv-lar{display:none}.nv-fila.nv-solo .nv-txt{display:none}.nv-fila.nv-solo .nv-saludo{padding:4px 6px}'
    + '.page-header .nv-saludo{font-size:12px;color:#E5E7EB}'
    + '.hoja>.cab>.nv-saludo{margin-left:auto}'                                                 // la lista de informes
    + '.top .cab{flex-wrap:wrap}.top .cab>.nv-saludo{margin-left:auto;margin-right:14px}'      // vacaciones
    + '@media (max-width:560px){.top .cab>.nv-saludo{order:3;margin:6px 0 0 -6px}}'
    + '@media (prefers-reduced-motion:reduce){.nv-nieve{display:none}.nv-chispa{animation:none;opacity:.8}}'
    + '@media print{.nv-nieve{display:none}.nv-chispa{animation:none}.nv-saludo{cursor:default}}';
  var st = document.createElement('style'); st.id = 'nv-estilos'; st.textContent = css; (document.head || raiz).appendChild(st);

  function saludo(claro) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'nv-saludo' + (claro ? ' nv-claro' : '');
    b.setAttribute('data-html2canvas-ignore', '');
    // «SBS te desea» aparte, para poder dejar sólo «Felices fiestas» cuando no entra (los celulares).
    b.innerHTML = estrellaSVG('c1', 11) + arbolSVG(claro ? 20 : 22) + '<span class="nv-txt"><span class="nv-lar"><b>SBS</b> TE DESEA </span><b>FELICES FIESTAS</b></span>' + estrellaSVG('c2', 12) + estrellaSVG('c3', 9);
    b.setAttribute('aria-label', 'SBS te desea felices fiestas');
    // 9-dic (Thomas: «la nieve, sólo al iniciar… que dure 15 segundos»): tocar el saludo la hace caer otra vez (o la corta).
    b.title = 'Ver la nieve';
    b.addEventListener('click', function () {
      raiz.classList.remove('nv-sin-nieve');
      try { localStorage.removeItem('nv-nieve'); } catch (_) {}
      var capa = document.querySelector('.nv-nieve');
      if (capa) quitarNieve(capa, true); else { nieve(true); nivel(); }
    });
    return b;
  }
  function envuelto(cls, claro) { var d = document.createElement('div'); d.className = cls; d.appendChild(saludo(claro)); return d; }

  // Dónde va el saludo. Las páginas rearman partes (el ingreso del panel, por ejemplo): se vuelve a poner si falta.
  function colocar() {
    document.querySelectorAll('.login-card').forEach(function (c) { if (!c.querySelector('.nv-saludo')) c.appendChild(envuelto('nv-ingreso')); });
    // 17-dic (Thomas: «esto siempre que vaya en las barras de arriba»): en la barra de cada pantalla (el panel, las apps y la sala), no junto al título.
    document.querySelectorAll('.screen:not(#screenLogin) .app-bar-inner, header.bar, header.app-hdr').forEach(function (a) {
      if (a.querySelector('.nv-barra')) return;
      var b = saludo(); b.classList.add('nv-barra');
      a.insertBefore(b, a.querySelector('.sv-acc,.bar-acc,.hdr-actions'));
    });
    // El contrato de LEG va sin la marca de SBS: sin el saludo.
    var leg = !!document.querySelector('.page-logo.leg');
    document.querySelectorAll('.page-header').forEach(function (h) {
      var f = h.querySelector('.nv-fila');
      if (leg) { if (f) f.remove(); } else if (!f) h.appendChild(envuelto('nv-fila', true));
    });
    var cab = document.querySelector('.top .cab');
    if (cab && !cab.querySelector('.nv-saludo')) { var sp = cab.querySelector('span'); cab.insertBefore(saludo(), sp || null); }
    // La lista de informes (/informes, /socios): en la cabecera, como en cada informe (que ya lo trae quieto).
    var inf = document.querySelector('.hoja>.cab');
    if (inf && !inf.querySelector('.nv-saludo,.nv-inf')) inf.appendChild(saludo());
    ajustar();
  }

  // Las públicas: si el saludo choca con el logo o el título (un celular), primero el título se corre a la izquierda,
  // después queda «Felices fiestas» y, si tampoco entra, sólo el arbolito (en las de título alto, el título baja).
  function caja(el) {
    if (el.tagName === 'IMG') return el.getBoundingClientRect();
    var r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect();
  }
  function choca(h, f) {
    var a = f.getBoundingClientRect(), hay = false;
    Array.prototype.forEach.call(h.children, function (el) {
      if (hay || el === f) return;
      var b = caja(el);
      if (b.width && b.left < a.right + 10 && b.right + 10 > a.left && b.top < a.bottom && b.bottom > a.top) hay = true;
    });
    return hay;
  }
  function ajustar() {
    document.querySelectorAll('.page-header').forEach(function (h) {
      var f = h.querySelector('.nv-fila'); if (!f) return;
      var fino = !!h.querySelector('.page-logo');
      f.classList.toggle('nv-arr', !fino);
      h.classList.remove('nv-izq', 'nv-baja'); f.classList.remove('nv-corto', 'nv-solo');
      if (!choca(h, f)) return;
      if (fino) { h.classList.add('nv-izq'); if (!choca(h, f)) return; }
      f.classList.add('nv-corto'); if (!choca(h, f)) return;
      if (fino) f.classList.add('nv-solo'); else h.classList.add('nv-baja');
    });
  }

  // 9-dic (Thomas: «que sea sólo al iniciar, o sea la primera vez que abrís; si cierro, que vuelva; que dure 15 segundos»):
  // una vez por sesión del navegador (sessionStorage: al cerrar la pestaña y volver a abrir, cae de nuevo), 15 segundos,
  // y se va desvaneciendo. Al pasar de una pantalla a otra en la misma pestaña no vuelve.
  var DURA = 15000, relojNieve = null;
  function quitarNieve(capa, yaMismo) {
    clearTimeout(relojNieve);
    if (!capa || !capa.parentNode) return;
    if (yaMismo) { capa.parentNode.removeChild(capa); return; }
    capa.style.transition = 'opacity 1.5s ease'; capa.style.opacity = '0';
    setTimeout(function () { if (capa.parentNode) capa.parentNode.removeChild(capa); }, 1600);
  }
  function nieve(otraVez) {
    if (document.querySelector('.nv-nieve')) return;
    if (!otraVez) {
      try { if (sessionStorage.getItem('nv-nieve-vista') === '1') return; sessionStorage.setItem('nv-nieve-vista', '1'); } catch (_) {}
    }
    var capa = document.createElement('div');
    capa.className = 'nv-nieve'; capa.setAttribute('aria-hidden', 'true'); capa.setAttribute('data-html2canvas-ignore', '');
    var n = (w.innerWidth || 1024) < 600 ? 12 : 22, html = '';
    for (var i = 0; i < n; i++) {
      var tam = 11 + Math.random() * 8, dur = 10 + Math.random() * 9;
      html += '<i class="nv-copo ' + ['', 'b', 'c'][i % 3] + (i % 2 ? ' d2' : '') + '" style="left:' + (Math.random() * 100).toFixed(2) + '%;width:' + tam.toFixed(1) + 'px;height:' + tam.toFixed(1)
        + 'px;opacity:' + (0.65 + Math.random() * 0.35).toFixed(2) + ';animation-duration:' + dur.toFixed(1) + 's;animation-delay:' + (-Math.random() * dur).toFixed(1) + 's"></i>';
    }
    capa.innerHTML = html;
    document.body.appendChild(capa);
    clearTimeout(relojNieve); relojNieve = setTimeout(function () { quitarNieve(capa); }, DURA);
  }

  // El ingreso del panel (#loginWrap) va arriba de todo: mientras está a la vista, la nieve también.
  function nivel() {
    var lw = document.getElementById('loginWrap'), capa = document.querySelector('.nv-nieve');
    if (capa) capa.classList.toggle('nv-arriba', !!lw && getComputedStyle(lw).display !== 'none');
  }

  function arrancar() {
    nieve(); colocar(); nivel();
    var pend = false;
    var mo = new MutationObserver(function () {
      if (pend) return; pend = true;
      (w.requestAnimationFrame || setTimeout)(function () { pend = false; colocar(); nivel(); });
    });
    mo.observe(document.body, { childList: true, subtree: true });
    var lw = document.getElementById('loginWrap');
    if (lw) mo.observe(lw, { attributes: true, attributeFilter: ['style', 'class'] });
    w.addEventListener('resize', ajustar);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(ajustar);   // con Poppins cambia el ancho
  }
  if (document.body) arrancar(); else document.addEventListener('DOMContentLoaded', arrancar);
})(typeof window !== 'undefined' ? window : this);
