-- ============================================================
--  CORPORATIVO DE EVENTOS EXTERNOS, APARTE DEL DEL ARENA (2-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr.
--  (Necesita cuentas-externos.sql, que ya está corrido.)
--
--  Thomas: "no mezclemos los shows del Arena, son cosas por separado". La cuenta Corporativo del
--  Arena vuelve a ver sólo los shows del Centro de Control, y Externos tiene su propio Corporativo
--  (usuario "corporativoexternos"): ve todos los eventos de Externos, no pide nombre y no ve el Arena.
--
--  Después de correrlo: panel → Supervisores → Centro de Control · Eventos externos → Corporativo → Crear.
-- ============================================================

-- ── 1) LA ZONA NUEVA ──
alter table public.user_profiles drop constraint if exists user_profiles_zona_valida;
alter table public.user_profiles add constraint user_profiles_zona_valida
  check (zona is null or zona in ('calle', 'cortatickets', 'anillo', 'bowl', 'platea_baja', 'platea_alta', 'vip', 'coordinador', 'corporativo',
                                  'servicios', 'acreditaciones', 'asistente_acreditaciones', 'corporativo_externos'));

-- ── 2) SU NOMBRE, Y QUE ES DE EXTERNOS (no se suma sola a los shows del Centro de Control) ──
create or replace function public.zona_nombre(p text)
returns text language sql immutable as $$
  select case p when 'calle' then 'Calle' when 'cortatickets' then 'Cortatickets' when 'anillo' then 'Anillo'
                when 'bowl' then 'Bowl' when 'platea_baja' then 'Platea baja' when 'platea_alta' then 'Platea alta'
                when 'vip' then 'VIP' when 'coordinador' then 'Coordinador' when 'corporativo' then 'Corporativo'
                when 'servicios' then 'Encargado de Servicios' when 'acreditaciones' then 'Encargado de Acreditaciones'
                when 'asistente_acreditaciones' then 'Asistente de Acreditaciones' when 'corporativo_externos' then 'Corporativo' end;
$$;
create or replace function public.zona_externos(p text)
returns boolean language sql immutable as $$
  select coalesce(p in ('servicios', 'acreditaciones', 'asistente_acreditaciones', 'corporativo_externos'), false);
$$;

-- ── 3) EL CORPORATIVO DEL ARENA, SIN LOS EVENTOS DE EXTERNOS QUE SE LE HABÍAN SUMADO HOY ──
delete from public.supervisor_convocatorias sc
using public.user_profiles up, public.convocatorias c
where sc.supervisor_id = up.id and up.zona = 'corporativo' and c.id = sc.conv_id
  and coalesce(c.centro_control, false) = false and c.area in ('externos', 'ambas');

-- ── CÓMO QUEDÓ ── tiene que dar: se_puede_crear true · es_de_externos true · arena_sin_externos 0.
select pg_get_constraintdef((select oid from pg_constraint where conname = 'user_profiles_zona_valida')) like '%corporativo_externos%' as se_puede_crear,
       public.zona_externos('corporativo_externos') and not public.zona_externos('corporativo') as es_de_externos,
       (select count(*) from public.supervisor_convocatorias sc join public.user_profiles up on up.id = sc.supervisor_id
          join public.convocatorias c on c.id = sc.conv_id
        where up.zona = 'corporativo' and coalesce(c.centro_control, false) = false and c.area in ('externos', 'ambas')) as arena_sin_externos;
