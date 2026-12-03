/**
 * Respuestas de la casilla → el panel (3-dic).
 *
 * Lee los mails que llegan a esta casilla (las respuestas a los mails de confirmación) y los deja en el panel
 * (tabla "respuestas"), donde los usa Convocatorias › el evento › Acciones › «Respuestas por mail» para marcar quién
 * dijo que no y quién confirmó. Corre solo cada 5 minutos.
 *
 * CÓMO SE INSTALA (una sola vez, entrando a Google con la cuenta de la casilla, por ejemplo convocatorias.externos):
 *  1. Ir a script.google.com → Nuevo proyecto → borrar lo que haya y pegar todo esto.
 *  2. Si es la casilla del Arena, cambiar CASILLA a 'arena' (para Externos queda 'externos').
 *  3. Elegir la función "instalar" y tocar Ejecutar. Pide permiso para leer el mail: aceptar.
 *     La primera vez trae las respuestas de los últimos 15 días; después, cada 5 minutos, las nuevas.
 *  Para ver qué hizo: Ejecuciones (a la izquierda).
 */
const CASILLA = 'externos';
const SB_URL = 'https://nkmmifyzliiimmtlzeqo.supabase.co';
// La clave pública (la misma de las páginas): con ella sólo se pueden dejar mensajes, no leerlos.
const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rbW1pZnl6bGlpaW1tdGx6ZXFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExMjM0MTAsImV4cCI6MjA5NjY5OTQxMH0.QU5JBRH_rbTzUu12oeWmCDmJv6B3UUVKPA5HyeuuzSg';
const DIAS_PRIMERA_VEZ = 15;

function instalar() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'leer').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('leer').timeBased().everyMinutes(5).create();
  leer();
}

function leer() {
  const props = PropertiesService.getScriptProperties();
  const yo = Session.getActiveUser().getEmail().toLowerCase();
  const desde = Number(props.getProperty('desde')) || (Date.now() - DIAS_PRIMERA_VEZ * 864e5);
  const despues = Math.floor(desde / 1000) - 60;
  const hilos = GmailApp.search('in:inbox after:' + despues + ' -from:me', 0, 200);
  let ultimo = desde, dejados = 0, errores = 0;
  const vistos = JSON.parse(props.getProperty('vistos') || '[]');
  hilos.forEach(h => h.getMessages().forEach(m => {
    const cuando = m.getDate().getTime();
    if (cuando <= desde - 60000) return;
    const id = m.getId();
    if (vistos.indexOf(id) >= 0) return;
    const de = m.getFrom(), mail = ((de.match(/<([^>]+)>/) || [])[1] || de).trim().toLowerCase();
    if (!mail || mail === yo || /show-bs\.com$/.test(mail)) return;   // lo que manda la propia casilla o el equipo, no
    const nombre = de.replace(/<[^>]+>/, '').replace(/"/g, '').trim();
    const fila = { casilla: CASILLA, from_email: mail, from_name: nombre || null, subject: m.getSubject() || null,
      body: String(m.getPlainBody() || '').slice(0, 6000), received_at: m.getDate().toISOString(), leido: false };
    const r = UrlFetchApp.fetch(SB_URL + '/rest/v1/respuestas', { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, Prefer: 'return=minimal' }, payload: JSON.stringify(fila) });
    if (r.getResponseCode() < 300) { dejados++; vistos.push(id); if (cuando > ultimo) ultimo = cuando; }
    else { errores++; console.log('No se pudo dejar el mail de ' + mail + ': ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 300)); }
  }));
  props.setProperty('desde', String(ultimo));
  props.setProperty('vistos', JSON.stringify(vistos.slice(-500)));
  console.log('Casilla ' + CASILLA + ': ' + dejados + ' respuestas nuevas en el panel' + (errores ? ' · ' + errores + ' con error' : ''));
}
