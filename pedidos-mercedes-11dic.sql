-- ============================================================
--  PEDIDOS DE MERCEDES DEL 11-DIC: PUBLICAR POR PUESTO Y LA CUENTA «SUPERVISOR» DE EXTERNOS
--  Correr en Supabase → SQL Editor → Run (todo junto). Se puede volver a correr.
--
--  QUÉ ES
--  1) Publicar por puesto (Mercedes: «que en cada puesto que uno crea seleccione
--     si lo quiere publicar o no, en vez de que se publique todo el evento»).
--     Una columna en los puestos: oculto. Un puesto con oculto = true no aparece
--     en la página para anotarse aunque el evento esté publicado. Todos los
--     puestos que ya existen quedan como están (se publican).
--  2) La cuenta genérica «Supervisor» de Eventos externos (Mercedes: «cuenta para
--     supervisores, ¿hacemos uno genérico? porque si no tiene sólo el encargado
--     de servicio»). Sólo deja que exista la zona: la cuenta se crea después
--     desde el panel (Centro de Control › Eventos externos › Crear las que faltan).
--  No borra ni cambia ningún dato.
-- ============================================================

-- ── 1) PUBLICAR POR PUESTO ──
alter table public.puestos add column if not exists oculto boolean not null default false;

-- ── 2) LA ZONA «SUPERVISORES» ──
alter table public.user_profiles drop constraint if exists user_profiles_zona_valida;
alter table public.user_profiles add constraint user_profiles_zona_valida
  check (zona is null or zona in ('calle', 'cortatickets', 'anillo', 'bowl', 'platea_baja', 'platea_alta', 'vip', 'coordinador', 'corporativo',
                                  'servicios', 'acreditaciones', 'asistente_acreditaciones', 'supervisores', 'corporativo_externos'));

create or replace function public.zona_nombre(p text)
returns text language sql immutable as $$
  select case p when 'calle' then 'Calle' when 'cortatickets' then 'Cortatickets' when 'anillo' then 'Anillo'
                when 'bowl' then 'Bowl' when 'platea_baja' then 'Platea baja' when 'platea_alta' then 'Platea alta'
                when 'vip' then 'VIP' when 'coordinador' then 'Coordinador' when 'corporativo' then 'Corporativo'
                when 'servicios' then 'Encargado de Servicios' when 'acreditaciones' then 'Encargado de Acreditaciones'
                when 'asistente_acreditaciones' then 'Asistente de Acreditaciones' when 'supervisores' then 'Supervisor'
                when 'corporativo_externos' then 'Corporativo' end;
$$;
create or replace function public.zona_externos(p text)
returns boolean language sql immutable as $$
  select coalesce(p in ('servicios', 'acreditaciones', 'asistente_acreditaciones', 'supervisores', 'corporativo_externos'), false);
$$;

-- ── CÓMO QUEDÓ ── tiene que dar: puestos_con_la_columna true · puestos_sin_publicar 0 · se_puede_crear true · es_de_externos true.
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'puestos' and column_name = 'oculto')        as puestos_con_la_columna,
  (select count(*) from public.puestos where oculto)                                                    as puestos_sin_publicar,
  pg_get_constraintdef((select oid from pg_constraint where conname = 'user_profiles_zona_valida')) like '%supervisores%' as se_puede_crear,
  public.zona_externos('supervisores') and public.zona_nombre('supervisores') = 'Supervisor'           as es_de_externos;
