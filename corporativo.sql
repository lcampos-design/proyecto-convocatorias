-- ── EL PERSONAL CORPORATIVO, EN LEGAJOS (22-dic-2026) ──
-- Supabase → SQL Editor → pegar todo → Run. Se puede correr más de una vez. No toca nada de lo que ya hay.
-- Necesita recibos.sql (corrido el 22-dic).
--
-- Thomas: «Quiero hacer lo mismo para el Corporativo» (que en el legajo se vean los recibos de sueldo, que están en
-- Drive). El personal corporativo (socios y staff: RR. HH., Operaciones, Stagehands…) no está en la Nómina, que es la
-- gente de los shows, así que no tenía un legajo donde mostrarlos. Acá queda su lista: nombre, equipo, área y CUIL.
-- Con el CUIL, el legajo busca sus recibos en el mismo índice que los de todos (recibos.sql): los PDF siguen en Drive
-- y «Ver» los abre ahí, a quien tiene permiso sobre esa carpeta.
--
-- La lista se carga desde el panel (Legajos › Corporativo › Agregar personas), pegando las filas de una planilla.
-- Acá no va ningún nombre.
--
-- La tabla está cerrada: nadie la lee desde el sitio. Se usa por las funciones de abajo, que sólo atienden a quien
-- entra al panel con «Todo el panel» (no a «Sólo Externos» ni «Sólo Movistar Arena», ni a supervisores o gerencia).

create table if not exists public.corporativo (
  id          uuid primary key default gen_random_uuid(),
  nombre      text not null,
  equipo      text,                                   -- «Socios», «Staff»
  area        text,                                   -- «RRHH», «Operaciones», «Stagehands»…
  cuil        text check (cuil is null or cuil ~ '^[0-9]{11}$'),   -- sin guiones; sin CUIL no se le pueden buscar los recibos
  orden       int,                                    -- el orden en que se cargaron (el de la planilla)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists corporativo_cuil_idx on public.corporativo (cuil) where cuil is not null;
alter table public.corporativo enable row level security;
revoke all on public.corporativo from anon, authenticated;

-- Quién puede ver y cambiar la lista: el panel completo.
create or replace function public.corporativo_puede()
returns boolean language sql stable security definer set search_path = public as $$
  select public.es_admin()
     and not exists (select 1 from public.user_profiles up where up.id = auth.uid() and coalesce(up.rol, '') in ('admin_externos', 'admin_movistar'));
$$;

-- El nombre, para comparar: sin tildes, en minúscula y con un solo espacio.
create or replace function public.corporativo_norm(p text)
returns text language sql immutable as $$
  select btrim(regexp_replace(lower(translate(coalesce(p, ''), 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')), '\s+', ' ', 'g'));
$$;

-- ── 1) LA LISTA, con cuántos recibos de sueldo tiene cada uno en Drive y de qué mes es el último ──
-- Cuenta igual que el legajo: el mismo recibo guardado dos veces es uno. hay: si ya se leyó algún recibo de Drive.
create or replace function public.corporativo_lista()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_personas jsonb; v_hay boolean := false;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  begin
    select exists (select 1 from recibos) into v_hay;
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre, 'equipo', c.equipo, 'area', c.area, 'cuil', c.cuil,
                                                 'recibos', coalesce(x.n, 0), 'ultimo', x.ultimo)
                              order by c.orden nulls last, c.created_at, c.nombre), '[]'::jsonb)
      into v_personas
      from corporativo c
      left join lateral (
        select count(distinct coalesce(r.huella, r.archivo || '#' || r.hoja)) as n, max(r.periodo) as ultimo
          from recibos r join recibos_archivos a on a.id = r.archivo and a.falta_at is null
         where c.cuil is not null and r.doc = substr(c.cuil, 3, 8)
      ) x on true;
  exception when undefined_table then   -- sin recibos.sql: la lista sola
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre, 'equipo', c.equipo, 'area', c.area, 'cuil', c.cuil, 'recibos', 0, 'ultimo', null)
                              order by c.orden nulls last, c.created_at, c.nombre), '[]'::jsonb)
      into v_personas from corporativo c;
  end;
  return jsonb_build_object('ok', true, 'personas', v_personas, 'hay', v_hay);
end $$;

-- ── 2) GUARDAR: una persona que se edita (con id) o las que se pegan de una planilla (sin id) ──
-- { personas: [ { id, nombre, equipo, area, cuil } ] }
-- Con id: queda exactamente lo que llega (el CUIL vacío lo borra).
-- Sin id: si ya está en la lista (por el CUIL o, si no, por el nombre), se completa lo que faltaba y no se duplica;
-- si no está, se agrega al final. Así se puede pegar primero la lista sin CUIL y más tarde otra vez, con el CUIL.
-- Devuelve cuántas se agregaron y cuántas cambiaron, y las que no entraron con el motivo.
create or replace function public.corporativo_guardar(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  x jsonb; v_id uuid; v_nombre text; v_equipo text; v_area text; v_cuil text; v_orden int;
  n_nuevas int := 0; n_cambiadas int := 0; v_errores jsonb := '[]'::jsonb;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  for x in select * from jsonb_array_elements(coalesce(p -> 'personas', '[]'::jsonb)) loop
    v_nombre := left(btrim(regexp_replace(coalesce(x ->> 'nombre', ''), '\s+', ' ', 'g')), 120);
    v_equipo := nullif(left(btrim(regexp_replace(coalesce(x ->> 'equipo', ''), '\s+', ' ', 'g')), 80), '');
    v_area   := nullif(left(btrim(regexp_replace(coalesce(x ->> 'area', ''), '\s+', ' ', 'g')), 80), '');
    v_cuil   := nullif(regexp_replace(coalesce(x ->> 'cuil', ''), '\D', '', 'g'), '');
    if v_nombre = '' then continue; end if;
    if v_cuil is not null and v_cuil !~ '^[0-9]{11}$' then
      v_errores := v_errores || jsonb_build_object('nombre', v_nombre, 'error', 'El CUIL tiene que tener 11 números');
      continue;
    end if;
    begin
      if coalesce(x ->> 'id', '') ~ '^[0-9a-fA-F-]{36}$' then
        update corporativo set nombre = v_nombre, equipo = v_equipo, area = v_area, cuil = v_cuil, updated_at = now() where id = (x ->> 'id')::uuid;
        if found then n_cambiadas := n_cambiadas + 1; else v_errores := v_errores || jsonb_build_object('nombre', v_nombre, 'error', 'Ya no está en la lista'); end if;
      else
        v_id := null;
        if v_cuil is not null then select c.id into v_id from corporativo c where c.cuil = v_cuil; end if;
        if v_id is null then
          select c.id into v_id from corporativo c
           where corporativo_norm(c.nombre) = corporativo_norm(v_nombre) and (c.cuil is null or v_cuil is null or c.cuil = v_cuil)
           order by c.created_at limit 1;
        end if;
        if v_id is not null then
          update corporativo set nombre = v_nombre, equipo = coalesce(v_equipo, equipo), area = coalesce(v_area, area), cuil = coalesce(v_cuil, cuil), updated_at = now()
           where id = v_id and (nombre, equipo, area, cuil) is distinct from (v_nombre, coalesce(v_equipo, equipo), coalesce(v_area, area), coalesce(v_cuil, cuil));
          if found then n_cambiadas := n_cambiadas + 1; end if;
        else
          select coalesce(max(orden), 0) + 1 into v_orden from corporativo;
          insert into corporativo (nombre, equipo, area, cuil, orden) values (v_nombre, v_equipo, v_area, v_cuil, v_orden);
          n_nuevas := n_nuevas + 1;
        end if;
      end if;
    exception when unique_violation then
      v_errores := v_errores || jsonb_build_object('nombre', v_nombre, 'error', 'Ese CUIL ya lo tiene otra persona de la lista');
    end;
  end loop;
  return jsonb_build_object('ok', true, 'nuevas', n_nuevas, 'cambiadas', n_cambiadas, 'errores', v_errores);
end $$;

-- ── 3) SACAR A ALGUIEN DE LA LISTA (sus recibos siguen en Drive: acá sólo deja de aparecer) ──
create or replace function public.corporativo_quitar(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  delete from corporativo where id = p_id;
  return jsonb_build_object('ok', true, 'quitada', found);
end $$;

revoke execute on function public.corporativo_puede(), public.corporativo_norm(text), public.corporativo_lista(), public.corporativo_guardar(jsonb), public.corporativo_quitar(uuid) from public, anon;
grant  execute on function public.corporativo_puede(), public.corporativo_norm(text), public.corporativo_lista(), public.corporativo_guardar(jsonb), public.corporativo_quitar(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ── CÓMO QUEDÓ ── la primera vez tiene que dar 0 (la lista se carga desde el panel)
select count(*) as personas_en_la_lista from public.corporativo;
