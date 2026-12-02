-- ============================================================
--  ARENA Y EXTERNOS, SIN CRUCE (2-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr.
--  (Necesita cuentas-externos.sql y cuentas-externos-corporativo.sql, que ya están corridos.)
--
--  Thomas: "no tiene que haber cruce de shows entre áreas, no sólo el usuario corporativo".
--  Lo que hace:
--   · Las cuentas de zona del Arena (Calle, Bowl, …, Coordinador, Corporativo) se suman solas sólo a
--     los shows del Centro de Control que son del área Movistar Arena (antes, a cualquier show marcado
--     para el Centro, aunque fuera de Externos).
--   · Saca lo que quedó cruzado: las cuentas del Arena de los eventos que no son del Arena, y las de
--     Externos de los que no son de Externos.
--   · Los eventos de Externos (o de España) que estaban marcados para el Centro de Control del Arena
--     dejan de estarlo: la gerencia del Arena no los ve más. No se borra nada (las incidencias que
--     tuvieran quedan guardadas) y se pueden volver a sumar desde el panel si hiciera falta.
-- ============================================================

-- ── 1) LAS DEL ARENA SE SUMAN SOLAS SÓLO A SHOWS DEL ARENA ──
create or replace function public.zonas_asignar_show()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.centro_control and coalesce(new.area, '') = 'movistar_arena' then
    insert into public.supervisor_convocatorias (supervisor_id, conv_id)
    select up.id, new.id from public.user_profiles up
    where up.zona is not null and not public.zona_externos(up.zona)
      and not exists (select 1 from public.supervisor_convocatorias sc where sc.supervisor_id = up.id and sc.conv_id = new.id);
  elsif tg_op = 'UPDATE' and (old.centro_control or old.area is distinct from new.area) then
    delete from public.supervisor_convocatorias sc using public.user_profiles up
    where sc.conv_id = new.id and sc.supervisor_id = up.id and up.zona is not null and not public.zona_externos(up.zona);
  end if;
  return null;
end;
$$;
drop trigger if exists zonas_asignar_show on public.convocatorias;
create trigger zonas_asignar_show after insert or update of centro_control, area on public.convocatorias
  for each row execute function public.zonas_asignar_show();

create or replace function public.zonas_asignar_cuenta()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.zona is not null and not public.zona_externos(new.zona) then
    insert into public.supervisor_convocatorias (supervisor_id, conv_id)
    select new.id, c.id from public.convocatorias c
    where c.centro_control and coalesce(c.area, '') = 'movistar_arena'
      and not exists (select 1 from public.supervisor_convocatorias sc where sc.supervisor_id = new.id and sc.conv_id = c.id);
  end if;
  return null;
end;
$$;
revoke execute on function public.zonas_asignar_show()   from public, anon, authenticated;
revoke execute on function public.zonas_asignar_cuenta() from public, anon, authenticated;

-- ── 2) SACAR LO QUE QUEDÓ CRUZADO ──
--  Cuentas del Arena en eventos que no son del Arena.
delete from public.supervisor_convocatorias sc
using public.user_profiles up, public.convocatorias c
where sc.supervisor_id = up.id and c.id = sc.conv_id
  and up.zona is not null and not public.zona_externos(up.zona)
  and coalesce(c.area, '') <> 'movistar_arena';
--  Cuentas de Externos en eventos que no son de Externos.
delete from public.supervisor_convocatorias sc
using public.user_profiles up, public.convocatorias c
where sc.supervisor_id = up.id and c.id = sc.conv_id
  and public.zona_externos(up.zona)
  and coalesce(c.area, '') <> 'externos';

-- ── 3) EL CENTRO DE CONTROL DEL ARENA, SÓLO CON SHOWS DEL ARENA ──
update public.convocatorias set centro_control = false
where centro_control and area in ('externos', 'espana');

-- ── CÓMO QUEDÓ ── tiene que dar: arena_cruzadas 0 · externos_cruzadas 0 · centro_con_externos 0.
--  centro_con_ambas: los shows de "Ambas áreas" que están en el Centro de Control (se dejan como están; si hay alguno,
--  conviene pasarlo a Movistar Arena o a Externos en el panel).
select
  (select count(*) from public.supervisor_convocatorias sc join public.user_profiles up on up.id = sc.supervisor_id
     join public.convocatorias c on c.id = sc.conv_id
   where up.zona is not null and not public.zona_externos(up.zona) and coalesce(c.area, '') <> 'movistar_arena') as arena_cruzadas,
  (select count(*) from public.supervisor_convocatorias sc join public.user_profiles up on up.id = sc.supervisor_id
     join public.convocatorias c on c.id = sc.conv_id
   where public.zona_externos(up.zona) and coalesce(c.area, '') <> 'externos') as externos_cruzadas,
  (select count(*) from public.convocatorias where centro_control and area in ('externos', 'espana')) as centro_con_externos,
  (select count(*) from public.convocatorias where centro_control and area = 'ambas') as centro_con_ambas;
