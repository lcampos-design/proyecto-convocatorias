-- ── EL SECTOR DE CADA UNO EN LA APP DE EVENTOS EXTERNOS (22-dic-2026) ──
-- Mercedes y Martina, con los comentarios de la app que les pasó Lauty: «como dice comentar, que diga: sector, porque
-- los supervisores ponen en dónde están los chicos»; «que se ponga manual el sector»; «lo seleccionan dentro de su
-- equipo 10 personas por ejemplo, toca asignar sector y escribe 201».
-- Cada convocado puede tener, en cada turno (o día), el sector donde está: un texto que escribe el supervisor en la
-- app, a uno o a varios a la vez. Queda en postulaciones.sectores = { "<turno o día>": "201" }.
-- La app lo guarda con sup_sector_poner y lo lee con sup_sectores (aparte de la lista: sup_lista no se toca).
-- Se puede correr más de una vez. No borra nada.

alter table public.postulaciones add column if not exists sectores jsonb;

-- Los sectores del evento: { "<postulación>": { "<turno o día>": "201" } }. Sólo para las cuentas con ese evento.
create or replace function public.sup_sectores(p_conv_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when not exists (select 1 from public.supervisor_convocatorias
                     where supervisor_id = auth.uid() and conv_id = p_conv_id) then '{}'::jsonb
    else coalesce((
      select jsonb_object_agg(po.id::text, po.sectores)
      from public.postulaciones po
      where po.conv_id = p_conv_id
        and jsonb_typeof(po.sectores) = 'object' and po.sectores <> '{}'::jsonb
        and coalesce(po.estado, '') <> 'rechazado'
    ), '{}'::jsonb)
  end;
$$;

grant  execute on function public.sup_sectores(uuid) to authenticated;
revoke execute on function public.sup_sectores(uuid) from anon, public;

-- Poner (o sacar, con el texto vacío) el mismo sector a una o varias personas, cada una en su turno:
-- p_items = [ { "p": "<postulación>", "s": "<turno o día>" }, … ]. Devuelve los sectores del evento como quedaron.
create or replace function public.sup_sector_poner(p_conv_id uuid, p_items jsonb, p_sector text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_sec text := left(btrim(regexp_replace(coalesce(p_sector, ''), '[[:space:]]+', ' ', 'g')), 40);
  v_n   int  := 0;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión');
  end if;
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', 'Ese evento no está asignado a vos');
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Falta elegir a quién');
  end if;
  if jsonb_array_length(p_items) > 2000 then
    return jsonb_build_object('ok', false, 'error', 'Son demasiados de una vez');
  end if;

  -- Una fila por persona con todos sus turnos (la misma persona puede venir en dos turnos del día).
  with it as (
    select t.post_id, array_agg(distinct t.slot) as slots, jsonb_object_agg(t.slot, v_sec) as obj
    from (
      select case when (e ->> 'p') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (e ->> 'p')::uuid end as post_id,
             e ->> 's' as slot
      from jsonb_array_elements(p_items) e
      where jsonb_typeof(e) = 'object'
    ) t
    where t.post_id is not null and coalesce(t.slot, '') <> '' and length(t.slot) <= 80
    group by t.post_id
  )
  update public.postulaciones po
     set sectores = case
           when v_sec = '' then nullif((case when jsonb_typeof(po.sectores) = 'object' then po.sectores else '{}'::jsonb end) - it.slots, '{}'::jsonb)
           else (case when jsonb_typeof(po.sectores) = 'object' then po.sectores else '{}'::jsonb end) || it.obj
         end
    from it
   where po.id = it.post_id and po.conv_id = p_conv_id and coalesce(po.estado, '') <> 'rechazado';
  get diagnostics v_n = row_count;

  if v_n = 0 then
    return jsonb_build_object('ok', false, 'error', 'Esas personas no están convocadas en este evento');
  end if;
  return jsonb_build_object('ok', true, 'personas', v_n, 'sector', v_sec, 'sectores', public.sup_sectores(p_conv_id));
end $$;

grant  execute on function public.sup_sector_poner(uuid, jsonb, text) to authenticated;
revoke execute on function public.sup_sector_poner(uuid, jsonb, text) from anon, public;

-- ── CÓMO QUEDÓ ── (tienen que dar true las tres)
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'sectores')   as esta_la_columna_sectores,
  to_regprocedure('public.sup_sector_poner(uuid, jsonb, text)') is not null
    and to_regprocedure('public.sup_sectores(uuid)') is not null                                          as estan_las_funciones,
  not has_function_privilege('anon', 'public.sup_sector_poner(uuid, jsonb, text)', 'execute')
    and not has_function_privilege('anon', 'public.sup_sectores(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.sup_sector_poner(uuid, jsonb, text)', 'execute')
    and has_function_privilege('authenticated', 'public.sup_sectores(uuid)', 'execute')                   as solo_con_usuario;
