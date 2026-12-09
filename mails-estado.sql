-- ============================================================
--  EL ESTADO DE LOS MAILS DE CONFIRMACIÓN (9-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Una parte; se puede volver a correr.
--
--  Thomas: «sumar estado del mail, enviado, no enviado, etc.» (lista «Postulaciones — <puesto>», Servicios).
--  Cada mail de confirmación o recordatorio que sale desde la lista del puesto ya queda anotado en
--  turnos_mails (el historial de los turnos de Acreditaciones). Con esto se guarda además:
--    · resend_id: el número del mail en Resend, para preguntarle cómo siguió;
--    · estado: lo último que dijo Resend (sent, delivered, bounced, delivery_delayed…) o 'fallo' si no salió;
--    · detalle: por qué no salió, o 'cco' si fue en copia oculta.
--  Sin este SQL la lista igual dice «Enviado» y cuándo; lo que no aparece es «Entregado», «Rebotó» ni «No salió».
-- ============================================================

alter table public.turnos_mails add column if not exists resend_id text;
alter table public.turnos_mails add column if not exists estado text;
alter table public.turnos_mails add column if not exists detalle text;
create index if not exists turnos_mails_post_idx on public.turnos_mails (postulacion_id, fecha desc);

-- El panel (sólo admin, por la política turnos_mails_admin) puede corregir el estado; nada más de la fila.
grant update (estado, detalle) on public.turnos_mails to authenticated;

-- ── CÓMO QUEDÓ ── (los tres, true)
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'turnos_mails' and column_name in ('resend_id', 'estado', 'detalle')) = 3 as guarda_el_estado,
  has_column_privilege('authenticated', 'public.turnos_mails', 'estado', 'update')                                                                       as el_panel_lo_actualiza,
  not has_table_privilege('anon', 'public.turnos_mails', 'select')                                                                                        as sin_usuario_no_se_ve;
