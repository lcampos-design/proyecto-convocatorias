-- ── QUIÉN CARGA, EN UNA CUENTA DE ZONA COMPARTIDA: EL DE ESE CELULAR (14-dic-2026) ──
-- En el show de Slayer, con dos personas usando la cuenta de Platea alta, lo que cargaba una salía firmado por la otra
-- («cargo algo y figura como cargada por…; arriba está bien mi usuario»). El servidor firmaba con el ÚLTIMO que había
-- puesto su nombre con esa cuenta en ese show, no con el de quien estaba cargando.
-- Ahora cada celular queda atado a su nombre: al poner el nombre se guarda la sesión de ese celular
-- (supervisor_turnos.sesion) y, al firmar una incidencia, su resolución, una nota o un feedback, se usa el nombre de la
-- sesión que hace el pedido; si esa sesión no tiene nombre guardado, queda como antes (el último que entró).
-- La app, al abrir un show, avisa sola cuál es su sesión (sup_turno_sesion): nadie tiene que volver a poner el nombre.
-- No cambia lo que ya está cargado. Se puede correr más de una vez.

alter table public.supervisor_turnos add column if not exists sesion text;
create index if not exists supervisor_turnos_sesion on public.supervisor_turnos (cuenta, conv_id, sesion);

-- Empezar: igual que antes (cuentas-externos.sql), más la sesión del celular.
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
  insert into public.supervisor_turnos (conv_id, fecha, zona, nombre, apellido, cuenta, sesion)
  values (p_conv_id, v_hoy, v_zona, v_nom, v_ape, auth.uid(), auth.jwt() ->> 'session_id');
  return jsonb_build_object('ok', true, 'zona', v_zona, 'zona_nombre', public.zona_nombre(v_zona), 'nombre', v_nom, 'apellido', v_ape, 'fecha', v_hoy);
end;
$$;
revoke execute on function public.sup_turno(uuid, text, text) from public, anon;
grant  execute on function public.sup_turno(uuid, text, text) to authenticated;

-- La app avisa su sesión: se anota en la última vez que ese nombre entró con esta cuenta en este show.
create or replace function public.sup_turno_sesion(p_conv_id uuid, p_nombre text, p_apellido text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ses text := auth.jwt() ->> 'session_id';
  v_quien text := lower(btrim(regexp_replace(coalesce(p_nombre, '') || ' ' || coalesce(p_apellido, ''), '\s+', ' ', 'g')));
begin
  if auth.uid() is null or v_ses is null or v_quien = '' then return jsonb_build_object('ok', false); end if;
  update public.supervisor_turnos t set sesion = v_ses
   where t.id = (select x.id from public.supervisor_turnos x
                  where x.cuenta = auth.uid() and x.conv_id = p_conv_id and lower(x.nombre || ' ' || x.apellido) = v_quien
                  order by x.created_at desc limit 1)
     and t.sesion is distinct from v_ses;
  return jsonb_build_object('ok', true);
end;
$$;
revoke execute on function public.sup_turno_sesion(uuid, text, text) from public, anon;
grant  execute on function public.sup_turno_sesion(uuid, text, text) to authenticated;

-- El nombre que firma: el de la sesión que hace el pedido; si no tiene, el último que entró con la cuenta en el show.
create or replace function public.supervisor_del_dia(p_cuenta uuid, p_conv uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select t.nombre || ' ' || t.apellido || ' (' || public.zona_nombre(up.zona) || ')'
       from public.supervisor_turnos t where t.cuenta = p_cuenta and t.conv_id = p_conv
      order by (t.sesion is not null and t.sesion = (auth.jwt() ->> 'session_id')) desc, t.created_at desc limit 1),
    case when up.zona in ('coordinador', 'corporativo') or public.zona_externos(up.zona) then public.zona_nombre(up.zona)
         else 'Supervisor ' || public.zona_nombre(up.zona) end)
  from public.user_profiles up where up.id = p_cuenta and up.zona is not null;
$$;
revoke execute on function public.supervisor_del_dia(uuid, uuid) from public, anon, authenticated;

-- ── CÓMO QUEDÓ ── (tienen que dar true las tres)
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'supervisor_turnos' and column_name = 'sesion') as guarda_la_sesion,
       pg_get_functiondef('public.supervisor_del_dia(uuid, uuid)'::regprocedure) like '%session_id%' as firma_por_sesion,
       to_regprocedure('public.sup_turno_sesion(uuid, text, text)') is not null as la_app_avisa_su_sesion;
