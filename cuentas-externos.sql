-- ============================================================
--  CUENTAS DE EVENTOS EXTERNOS: ENCARGADO DE SERVICIOS, ENCARGADO DE
--  ACREDITACIONES Y ASISTENTE DE ACREDITACIONES (2-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr.
--  (Necesita cuentas-zona.sql y cuentas-coordinador-corporativo.sql, que ya están corridos.)
--
--  Pedido de Thomas: "que puedan acceder a los eventos (los presentes). Usuarios de Encargado de
--  Servicios, Encargado de Acreditaciones y Asistente de Acreditaciones, con claves genéricas".
--  Son como las cuentas de zona del Arena (usuario corto, contraseña de la empresa, el nombre de
--  quien la usa al entrar a cada evento), pero NO ven los shows del Centro de Control: ven los
--  eventos de Externos que les asigna el panel (servicios → Encargado de Servicios; acreditaciones
--  → los dos de acreditaciones) y desde la app pasan lista.
--
--  Después de correrlo: panel → Supervisores → Centro de Control · Eventos externos → Crear.
-- ============================================================

-- ── 1) LAS ZONAS QUE PUEDE TENER UNA CUENTA ──
alter table public.user_profiles drop constraint if exists user_profiles_zona_valida;
alter table public.user_profiles add constraint user_profiles_zona_valida
  check (zona is null or zona in ('calle', 'cortatickets', 'anillo', 'bowl', 'platea_baja', 'platea_alta', 'vip', 'coordinador', 'corporativo',
                                  'servicios', 'acreditaciones', 'asistente_acreditaciones'));

-- ── 2) SUS NOMBRES, Y CUÁLES SON DE EXTERNOS ──
create or replace function public.zona_nombre(p text)
returns text language sql immutable as $$
  select case p when 'calle' then 'Calle' when 'cortatickets' then 'Cortatickets' when 'anillo' then 'Anillo'
                when 'bowl' then 'Bowl' when 'platea_baja' then 'Platea baja' when 'platea_alta' then 'Platea alta'
                when 'vip' then 'VIP' when 'coordinador' then 'Coordinador' when 'corporativo' then 'Corporativo'
                when 'servicios' then 'Encargado de Servicios' when 'acreditaciones' then 'Encargado de Acreditaciones'
                when 'asistente_acreditaciones' then 'Asistente de Acreditaciones' end;
$$;
create or replace function public.zona_externos(p text)
returns boolean language sql immutable as $$
  select coalesce(p in ('servicios', 'acreditaciones', 'asistente_acreditaciones'), false);
$$;

-- ── 3) EN CADA INCIDENCIA (si algún día cargan): "Ana López (Encargado de Servicios)" ──
create or replace function public.supervisor_del_dia(p_cuenta uuid, p_conv uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select t.nombre || ' ' || t.apellido || ' (' || public.zona_nombre(up.zona) || ')'
       from public.supervisor_turnos t where t.cuenta = p_cuenta and t.conv_id = p_conv
      order by t.created_at desc limit 1),
    case when up.zona in ('coordinador', 'corporativo') or public.zona_externos(up.zona) then public.zona_nombre(up.zona)
         else 'Supervisor ' || public.zona_nombre(up.zona) end)
  from public.user_profiles up where up.id = p_cuenta and up.zona is not null;
$$;
revoke execute on function public.supervisor_del_dia(uuid, uuid) from public, anon, authenticated;

-- ── 4) LAS DE EXTERNOS NO SE SUMAN SOLAS A LOS SHOWS DEL CENTRO DE CONTROL ──
--  (las del Arena, como siempre: al sumar un show al Centro, se les asigna; al sacarlo, se les saca)
create or replace function public.zonas_asignar_show()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.centro_control then
    insert into public.supervisor_convocatorias (supervisor_id, conv_id)
    select up.id, new.id from public.user_profiles up
    where up.zona is not null and not public.zona_externos(up.zona)
      and not exists (select 1 from public.supervisor_convocatorias sc where sc.supervisor_id = up.id and sc.conv_id = new.id);
  elsif tg_op = 'UPDATE' and old.centro_control then
    delete from public.supervisor_convocatorias sc using public.user_profiles up
    where sc.conv_id = new.id and sc.supervisor_id = up.id and up.zona is not null and not public.zona_externos(up.zona);
  end if;
  return null;
end;
$$;
create or replace function public.zonas_asignar_cuenta()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.zona is not null and not public.zona_externos(new.zona) then
    insert into public.supervisor_convocatorias (supervisor_id, conv_id)
    select new.id, c.id from public.convocatorias c
    where c.centro_control
      and not exists (select 1 from public.supervisor_convocatorias sc where sc.supervisor_id = new.id and sc.conv_id = c.id);
  end if;
  return null;
end;
$$;
revoke execute on function public.zonas_asignar_show()   from public, anon, authenticated;
revoke execute on function public.zonas_asignar_cuenta() from public, anon, authenticated;

-- ── 5) EMPEZAR: el nombre de quien usa la cuenta en ese evento (igual que antes, con otro mensaje) ──
create or replace function public.sup_turno(p_conv_id uuid, p_nombre text, p_apellido text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_zona text;
  v_nom  text := initcap(btrim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g')));
  v_ape  text := initcap(btrim(regexp_replace(coalesce(p_apellido, ''), '\s+', ' ', 'g')));
  v_hoy  date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión'); end if;
  select zona into v_zona from public.user_profiles where id = auth.uid();
  if v_zona is null then return jsonb_build_object('ok', false, 'error', 'Esta cuenta no es la de una zona'); end if;
  if not exists (select 1 from public.supervisor_convocatorias where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', case when public.zona_externos(v_zona) then 'Ese evento no está asignado a esta cuenta' else 'Ese show no está en el Centro de Control' end);
  end if;
  if length(v_nom) < 2 or length(v_ape) < 2 or length(v_nom) > 40 or length(v_ape) > 40 or (v_nom || v_ape) ~ '[0-9@<>]' then
    return jsonb_build_object('ok', false, 'error', 'Poné tu nombre y tu apellido');
  end if;
  insert into public.supervisor_turnos (conv_id, fecha, zona, nombre, apellido, cuenta)
  values (p_conv_id, v_hoy, v_zona, v_nom, v_ape, auth.uid());
  return jsonb_build_object('ok', true, 'zona', v_zona, 'zona_nombre', public.zona_nombre(v_zona), 'nombre', v_nom, 'apellido', v_ape, 'fecha', v_hoy);
end;
$$;
revoke execute on function public.sup_turno(uuid, text, text) from public, anon;
grant  execute on function public.sup_turno(uuid, text, text) to authenticated;

-- ── 6) PASAR LISTA: también a qué turnos está asignado cada uno (la grilla de Turnos) ──
--  En los eventos con la grilla, la app lista en cada turno sólo a los asignados a ese turno.
create or replace function public.sup_lista(p_conv_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when not exists (select 1 from public.supervisor_convocatorias
                     where supervisor_id = auth.uid() and conv_id = p_conv_id) then '[]'::jsonb
    else coalesce((
      select jsonb_agg(jsonb_build_object(
        'post_id', po.id,
        'persona_id', po.persona_id,
        'nombre', coalesce(pe.nombre, po.nombre),
        'puesto_id', po.puesto_id,
        'puesto', pu.nombre,
        'estado', po.estado,
        'presentes', coalesce(po.presentes, '{}'::jsonb),
        'asignaciones', coalesce(po.asignaciones, '{}'::jsonb)
      ) order by pu.nombre, coalesce(pe.nombre, po.nombre))
      from public.postulaciones po
      left join public.personas pe on pe.id = po.persona_id
      left join public.puestos  pu on pu.id = po.puesto_id
      where po.conv_id = p_conv_id and coalesce(po.estado, '') <> 'rechazado'
    ), '[]'::jsonb)
  end;
$$;
grant  execute on function public.sup_lista(uuid) to authenticated;
revoke execute on function public.sup_lista(uuid) from anon, public;

-- ── CÓMO QUEDÓ ── tiene que dar todo true.
select pg_get_constraintdef(oid) like '%asistente_acreditaciones%' as se_pueden_crear,
       public.zona_nombre('servicios') = 'Encargado de Servicios' and public.zona_externos('acreditaciones') and not public.zona_externos('bowl') as con_su_nombre,
       pg_get_functiondef('public.zonas_asignar_show()'::regprocedure) like '%zona_externos%' as no_ven_el_arena,
       pg_get_functiondef('public.sup_lista(uuid)'::regprocedure) like '%asignaciones%' as lista_por_turno
from pg_constraint where conname = 'user_profiles_zona_valida';
