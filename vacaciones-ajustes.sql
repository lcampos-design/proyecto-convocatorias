-- ============================================================
--  VACACIONES › CALENDARIO: AJUSTES DE RR. HH. (23-dic)
-- ============================================================
--  Thomas (23-dic), mirando el calendario con las solicitudes de verdad: «que se pueda editar». Eligió que RR. HH.
--  haga ajustes aparte: desde el calendario agrega o saca días de una persona (para mover días: sacarlos y agregarlos
--  en las fechas nuevas), le cambia el área o suma a alguien que no está en ninguna lista. Del personal de Legajos ›
--  Corporativo, que no tiene mail, el ajuste guarda su renglón (corporativo_id) y el nombre. La solicitud firmada NO se
--  toca: tiene las firmas y la huella de su contenido. Cada ajuste queda anotado con quién lo hizo y cuándo; al quitarlo
--  no se borra: queda con quién lo quitó y cuándo, así no se pierde el rastro.
--
--  Lee y escribe sólo el panel completo, como Legajos › Corporativo (el panel sin las cuentas de Externos ni de
--  Movistar), y escribe sólo con las funciones de abajo. Quién lo hizo lo pone la base (el mail de la sesión), no lo
--  que manda el panel. Va después de vacaciones.sql. Se puede correr más de una vez. Al final: si quedó todo (sí/no).
-- ============================================================

create table if not exists public.vacaciones_ajustes (
  id          uuid primary key default gen_random_uuid(),
  email       text,                                  -- la persona: su mail en minúsculas (null si no tiene)
  corporativo_id uuid,                               -- o, sin mail, su renglón de Legajos › Corporativo
  nombre      text not null,
  area        text,
  tipo        text not null,                         -- agregar · sacar · area
  desde       date,                                  -- null en los de área
  hasta       date,
  nota        text,
  creado_por  text not null,
  created_at  timestamptz not null default now(),
  borrado_por text,                                  -- quién lo quitó (el ajuste queda, ya no cuenta)
  borrado_at  timestamptz
);
-- Por si quedó a medio crear en una corrida anterior.
alter table public.vacaciones_ajustes add column if not exists email text;
alter table public.vacaciones_ajustes add column if not exists corporativo_id uuid;
alter table public.vacaciones_ajustes add column if not exists area text;
alter table public.vacaciones_ajustes add column if not exists nota text;
alter table public.vacaciones_ajustes add column if not exists borrado_por text;
alter table public.vacaciones_ajustes add column if not exists borrado_at timestamptz;
alter table public.vacaciones_ajustes drop constraint if exists vacaciones_ajustes_tipo_check;
alter table public.vacaciones_ajustes add constraint vacaciones_ajustes_tipo_check check (tipo in ('agregar', 'sacar', 'area'));
-- Los días: de desde a hasta, los dos incluidos, como mucho un año. El de área no lleva fechas y sí el área.
alter table public.vacaciones_ajustes drop constraint if exists vacaciones_ajustes_fechas_check;
alter table public.vacaciones_ajustes add constraint vacaciones_ajustes_fechas_check check (
  case when tipo = 'area' then desde is null and hasta is null and coalesce(btrim(area), '') <> ''
       else desde is not null and hasta is not null and hasta >= desde and hasta - desde <= 365
            and desde >= date '2000-01-01' and hasta <= date '2100-12-31' end);
create index if not exists vacaciones_ajustes_vigentes_idx on public.vacaciones_ajustes (created_at) where borrado_at is null;

-- Quién puede: el mismo criterio que corporativo_puede() de corporativo.sql (el panel, menos admin_externos y
-- admin_movistar), repetido acá para no depender de que ese SQL esté corrido.
create or replace function public.vacaciones_ajustes_puede()
returns boolean language sql stable security definer set search_path = public as $$
  select public.es_admin()
     and not exists (select 1 from public.user_profiles up where up.id = auth.uid() and coalesce(up.rol, '') in ('admin_externos', 'admin_movistar'));
$$;
revoke execute on function public.vacaciones_ajustes_puede() from public, anon;
grant execute on function public.vacaciones_ajustes_puede() to authenticated;

alter table public.vacaciones_ajustes enable row level security;
revoke all on public.vacaciones_ajustes from anon, authenticated;
grant select on public.vacaciones_ajustes to authenticated;
drop policy if exists vacaciones_ajustes_admin on public.vacaciones_ajustes;
create policy vacaciones_ajustes_admin on public.vacaciones_ajustes for select to authenticated using (public.vacaciones_ajustes_puede());

-- Las versiones anteriores de guardar (con la lista de los que reemplazaba), si quedaron.
drop function if exists public.vacaciones_ajuste_guardar(text, text, text, text, date, date, text, uuid[]);
drop function if exists public.vacaciones_ajuste_guardar(text, text, text, text, date, date, text, uuid[], uuid);
-- Guardar un ajuste. p_corporativo: su renglón de Legajos › Corporativo, si lo tiene. Un ajuste de área deja quitados
-- (con quién y cuándo, en la misma transacción) los de área que seguían vigentes de esa persona: los de su mail o de su
-- renglón del corporativo; sin ninguno de los dos, los de su mismo nombre que tampoco tienen. Devuelve el ajuste
-- guardado y los que quitó, para que el panel lo muestre aunque no pueda volver a leer.
create or replace function public.vacaciones_ajuste_guardar(p_email text, p_nombre text, p_area text, p_tipo text,
  p_desde date default null, p_hasta date default null, p_nota text default null, p_corporativo uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_quien text := coalesce(nullif(btrim(auth.jwt() ->> 'email'), ''), auth.uid()::text, 'panel');
  v_email text := nullif(lower(regexp_replace(coalesce(p_email, ''), '\s', '', 'g')), '');
  v_nombre text := nullif(btrim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g')), '');
  v_area text := nullif(btrim(regexp_replace(coalesce(p_area, ''), '\s+', ' ', 'g')), '');
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
  v_fila jsonb;
  v_quitados jsonb := '[]'::jsonb;
begin
  if not public.vacaciones_ajustes_puede() then return jsonb_build_object('ok', false, 'error', 'Sin permiso'); end if;
  if p_tipo is null or p_tipo not in ('agregar', 'sacar', 'area') then return jsonb_build_object('ok', false, 'error', 'No se entiende qué ajuste es.'); end if;
  if v_nombre is null then return jsonb_build_object('ok', false, 'error', 'Falta el nombre.'); end if;
  if length(v_nombre) > 200 then return jsonb_build_object('ok', false, 'error', 'El nombre es demasiado largo.'); end if;
  if v_email is not null and (length(v_email) > 200 or v_email !~ '^[^@]+@[^@]+\.[^@]+$') then
    return jsonb_build_object('ok', false, 'error', 'Revisá el mail.'); end if;
  if v_area is not null and length(v_area) > 200 then return jsonb_build_object('ok', false, 'error', 'El área es demasiado larga.'); end if;
  if v_nota is not null and length(v_nota) > 500 then return jsonb_build_object('ok', false, 'error', 'La nota es demasiado larga (hasta 500 letras).'); end if;
  if p_tipo = 'area' then
    if v_area is null then return jsonb_build_object('ok', false, 'error', 'Falta el área.'); end if;
    p_desde := null; p_hasta := null;
    with q as (
      update public.vacaciones_ajustes set borrado_por = v_quien, borrado_at = now()
       where tipo = 'area' and borrado_at is null
         and ((v_email is not null and email = v_email)
           or (p_corporativo is not null and corporativo_id = p_corporativo)
           or (v_email is null and p_corporativo is null and email is null and corporativo_id is null and lower(nombre) = lower(v_nombre)))
      returning id)
    select coalesce(jsonb_agg(id), '[]'::jsonb) into v_quitados from q;
  else
    if p_desde is null or p_hasta is null then return jsonb_build_object('ok', false, 'error', 'Faltan las fechas.'); end if;
    if p_hasta < p_desde then return jsonb_build_object('ok', false, 'error', 'La fecha final es antes que la primera.'); end if;
    if p_hasta - p_desde > 365 then return jsonb_build_object('ok', false, 'error', 'Como mucho, un año por ajuste.'); end if;
    if p_desde < date '2000-01-01' or p_hasta > date '2100-12-31' then return jsonb_build_object('ok', false, 'error', 'Revisá el año.'); end if;
  end if;
  insert into public.vacaciones_ajustes as a (email, corporativo_id, nombre, area, tipo, desde, hasta, nota, creado_por)
  values (v_email, p_corporativo, v_nombre, v_area, p_tipo, p_desde, p_hasta, v_nota, v_quien)
  returning to_jsonb(a) - 'borrado_por' - 'borrado_at' into v_fila;
  return jsonb_build_object('ok', true, 'id', v_fila ->> 'id', 'fila', v_fila, 'quitados', v_quitados);
end;
$$;
revoke execute on function public.vacaciones_ajuste_guardar(text, text, text, text, date, date, text, uuid) from public, anon;
grant execute on function public.vacaciones_ajuste_guardar(text, text, text, text, date, date, text, uuid) to authenticated;

-- Quitar un ajuste: deja de contar y queda anotado quién lo quitó y cuándo.
create or replace function public.vacaciones_ajuste_quitar(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_quien text := coalesce(nullif(btrim(auth.jwt() ->> 'email'), ''), auth.uid()::text, 'panel'); n int;
begin
  if not public.vacaciones_ajustes_puede() then return jsonb_build_object('ok', false, 'error', 'Sin permiso'); end if;
  update public.vacaciones_ajustes set borrado_por = v_quien, borrado_at = now() where id = p_id and borrado_at is null;
  get diagnostics n = row_count;
  if n = 0 then return jsonb_build_object('ok', false, 'error', 'Ese ajuste ya no está: alguien lo quitó antes.'); end if;
  return jsonb_build_object('ok', true, 'quitados', jsonb_build_array(p_id));
end;
$$;
revoke execute on function public.vacaciones_ajuste_quitar(uuid) from public, anon;
grant execute on function public.vacaciones_ajuste_quitar(uuid) to authenticated;

-- El personal de Legajos › Corporativo para el calendario: sólo el renglón, el nombre y el área (sin el CUIL ni los
-- recibos, que da corporativo_lista). Sin corporativo.sql corrido, avisa y el calendario sigue sin esa lista.
create or replace function public.vacaciones_personal()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.vacaciones_ajustes_puede() then return jsonb_build_object('ok', false, 'error', 'Sin permiso'); end if;
  begin
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre, 'area', c.area, 'equipo', c.equipo)
                              order by c.orden nulls last, c.created_at, c.nombre), '[]'::jsonb)
      into v from public.corporativo c;
  exception when undefined_table or undefined_column then
    return jsonb_build_object('ok', false, 'error', 'Falta corporativo.sql');
  end;
  return jsonb_build_object('ok', true, 'personas', v);
end;
$$;
revoke execute on function public.vacaciones_personal() from public, anon;
grant execute on function public.vacaciones_personal() to authenticated;

-- Que la API vea las funciones nuevas sin esperar.
notify pgrst, 'reload schema';

-- Cómo quedó (sólo sí/no).
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'vacaciones_ajustes') as tabla,
  (select relrowsecurity from pg_class where oid = 'public.vacaciones_ajustes'::regclass) as protegida,
  has_function_privilege('authenticated', 'public.vacaciones_ajuste_guardar(text, text, text, text, date, date, text, uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.vacaciones_ajuste_quitar(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.vacaciones_personal()', 'execute') as panel_puede,
  not has_function_privilege('anon', 'public.vacaciones_ajuste_guardar(text, text, text, text, date, date, text, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.vacaciones_ajuste_quitar(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.vacaciones_personal()', 'execute') as sin_usuario_no,
  not has_table_privilege('authenticated', 'public.vacaciones_ajustes', 'insert')
    and not has_table_privilege('authenticated', 'public.vacaciones_ajustes', 'update') as escribe_solo_por_funciones,
  not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'vacaciones_ajuste_guardar' and pronargs <> 8) as sin_versiones_viejas;
