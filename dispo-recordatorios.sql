-- ============================================================
--  RECORDATORIOS DE DISPONIBILIDAD (28-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Una parte; se puede volver a correr.
--
--  Mercedes (RR. HH.): «cuando queremos enviar un recordatorio únicamente a quienes no completaron la disponibilidad,
--  tenemos que armar un grupo nuevo, modificar los destinatarios de la disponibilidad original, realizar el envío y
--  después volver a configurar los grupos anteriores… Visualizar el historial de envíos, recordatorios, entregas y
--  rebotes por persona… evitar envíos duplicados».
--
--  dispo_mails: cada mail de una disponibilidad (el envío del link, el recordatorio a mano y el automático), a quién,
--  cuándo, quién lo mandó y cómo siguió en Resend (entregado, rebotó…). La lee y la escribe sólo el panel (admin) y el
--  servidor (los recordatorios automáticos); sin usuario, nada.
--  «tanda» es el envío al que pertenece: el recordatorio a mano de un día («rec:2027-01-05») o un horario de los
--  automáticos («auto:2027-01-05T10»). La base no deja anotar dos veces a la misma persona en la misma tanda: aunque dos
--  personas manden a la vez (o el servidor pase dos veces), a nadie le llega dos veces el mismo recordatorio.
--
--  Sin este SQL el panel anda como hoy: el recordatorio a los que faltan sale igual, pero no queda el historial y los
--  automáticos no se pueden prender (el servidor no manda ninguno).
-- ============================================================

create table if not exists public.dispo_mails (
  id uuid primary key default gen_random_uuid(),
  conv_id uuid not null,                       -- la disponibilidad
  persona_id uuid,                             -- la ficha de la nómina
  email text,
  tipo text not null default 'recordatorio',   -- 'envio' (el link), 'recordatorio' (a mano) o 'automatico'
  tanda text,                                  -- 'envio:<id>', 'rec:<día>' o 'auto:<día>T<hora>'
  resend_id text,                              -- el número del mail en Resend, para preguntarle cómo siguió
  estado text,                                 -- 'enviando', 'sent', 'delivered', 'bounced'… o 'fallo' si no salió
  detalle text,                                -- por qué no salió
  enviado_por text,                            -- quién lo mandó desde el panel ('Automático' si fue el servidor)
  fecha timestamptz not null default now()
);
create unique index if not exists dispo_mails_tanda_uq on public.dispo_mails (conv_id, persona_id, tanda);
create index if not exists dispo_mails_conv_idx on public.dispo_mails (conv_id, fecha desc);

alter table public.dispo_mails enable row level security;
drop policy if exists dispo_mails_admin on public.dispo_mails;
create policy dispo_mails_admin on public.dispo_mails for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
revoke all on public.dispo_mails from public, anon, authenticated;
grant select, insert on public.dispo_mails to authenticated;
-- El panel sólo corrige cómo siguió cada mail (lo que dice Resend) y, si no salió, lo vuelve a intentar.
grant update (estado, detalle, resend_id, fecha) on public.dispo_mails to authenticated;

notify pgrst, 'reload schema';

-- ── CÓMO QUEDÓ ── (los cinco, true)
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'dispo_mails')       as guarda_los_mails,
  exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'dispo_mails_tanda_uq')                 as nadie_recibe_dos_veces,
  (select c.relrowsecurity from pg_class c where c.oid = 'public.dispo_mails'::regclass)                               as con_reglas,
  has_table_privilege('authenticated', 'public.dispo_mails', 'insert')
    and has_column_privilege('authenticated', 'public.dispo_mails', 'estado', 'update')
    and not has_column_privilege('authenticated', 'public.dispo_mails', 'tipo', 'update')                              as el_panel_anota,
  not has_table_privilege('anon', 'public.dispo_mails', 'select')                                                      as sin_usuario_no_se_ve;
