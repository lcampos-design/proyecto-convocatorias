-- 19-dic-2026 · Deduplicar: unir los lugares repetidos de una persona en un evento
-- Mercedes: «me figura dos veces … con el mismo CUIL … ¿puedo usar deduplicar por CUIT para que quede todo unificado,
-- sin perder las confirmaciones, el historial de mails ni los contratos firmados?».
--
-- Al unir dos fichas, si la persona quedó dos veces en el mismo puesto de un evento, el panel une los dos lugares en uno
-- y pasa al que queda el registro de mails (turnos_mails). Hasta ahora el panel sólo podía leer y agregar mails, no
-- cambiarlos: esto le deja cambiarlos. Sigue valiendo la política de la tabla (sólo las cuentas de administración).
-- Sin esto, «Deduplicar» avisa y no toca nada en esos casos.

grant update on public.turnos_mails to authenticated;
