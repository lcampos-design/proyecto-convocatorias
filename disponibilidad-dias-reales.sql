-- ============================================================
--  DISPONIBILIDAD: QUE SÓLO CHOQUEN LOS DÍAS QUE LA PERSONA TRABAJA DE VERDAD
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--
--  LO QUE PASABA (9-dic, WhatsApp de Renata y de Mercedes: «hay días que figuro
--  como que estoy en otro evento aunque no esté convocada para esos días»;
--  «¿qué pasó con los op en River que no estaban?»)
--  Al enviar la disponibilidad, la base frenaba todos los días del OTRO evento
--  en el que la persona estaba, aunque a ella le tocaran sólo algunos. Era la
--  regla de octubre (disponibilidad-bloqueo.sql). El panel la cambió el 8 y el
--  9 de diciembre (los días de cada persona y los puestos por turnos), pero la
--  página pública seguía con la vieja.
--
--  CÓMO QUEDA (igual que el panel)
--  Los días que ocupa cada uno en el otro evento:
--   · con turnos asignados (no rechazados): los días de esos turnos, más los
--     que se le eligieron;
--   · sin turnos, con días elegidos en el puesto: esos;
--   · sin turnos ni días, en un puesto que va por turnos de la grilla, o en un
--     servicio fijo (el calendario del mes): ninguno todavía;
--   · si no: los días del puesto (o, si el puesto no tiene, los del evento).
--  Las convocatorias archivadas no cuentan, como en el panel.
--  Lo demás de la función (CUIL, registrada, cerrada) queda igual.
-- ============================================================

create or replace function public.guardar_disponibilidad(p_cuit text, p_conv_id uuid, p_fechas jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_abierta boolean;
  v_nombre  text;
  v_cuit    text := regexp_replace(coalesce(p_cuit, ''), '\D', '', 'g');
  v_nucleo  text;
  v_turnos  jsonb;
  v_choques jsonb;
begin
  if length(v_cuit) <> 11 then return jsonb_build_object('ok', false, 'motivo', 'cuil_invalido'); end if;
  v_nucleo := ltrim(substr(v_cuit, 3, 8), '0');

  select disp_abierta, turnos into v_abierta, v_turnos from public.convocatorias where id = p_conv_id;
  if v_abierta is not true then return jsonb_build_object('ok', false, 'motivo', 'cerrada'); end if;

  -- Registrada: en la nómina o con inscripción. Por los números del documento.
  if not (exists (select 1 from public.personas
                  where regexp_replace(coalesce(cuit, ''), '\D', '', 'g') = v_cuit)
       or exists (select 1 from public.solicitudes
                  where regexp_replace(coalesce(cuit, ''), '\D', '', 'g') = v_cuit and conv_id is null))
  then return jsonb_build_object('ok', false, 'motivo', 'no_registrado'); end if;

  select nombre into v_nombre from public.personas
   where regexp_replace(coalesce(cuit, ''), '\D', '', 'g') = v_cuit limit 1;
  if v_nombre is null then
    select nombre into v_nombre from public.solicitudes
     where regexp_replace(coalesce(cuit, ''), '\D', '', 'g') = v_cuit order by created_at limit 1;
  end if;

  -- Las fechas marcadas, contra los días que ya trabaja en otros eventos (dias_reales).
  with marcadas as (
    -- Cada fecha marcada es el id de un turno; si la convocatoria no tiene ese turno, el id ES la fecha.
    select distinct
      coalesce((select t->>'fecha'
                  from jsonb_array_elements(case when jsonb_typeof(v_turnos) = 'array' then v_turnos else '[]'::jsonb end) t
                 where t->>'id' = f.id limit 1), f.id) as fecha
    from jsonb_array_elements_text(coalesce(p_fechas, '[]'::jsonb)) f(id)
  ),
  archivadas as (
    select a.id
    from public.config cf
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(cf.value) = 'array' then cf.value else '[]'::jsonb end) a(id)
    where cf.key = 'archivadas'
  ),
  -- Sus postulaciones en otras convocatorias, por documento (el de la nómina o el de la postulación).
  suyas as (
    select po.conv_id, po.puesto_id, po.dias,
           c.nombre as conv, coalesce(c.area, '') as area, c.fecha as conv_fecha,
           case when jsonb_typeof(c.turnos) = 'array' then c.turnos else '[]'::jsonb end as turnos,
           case when jsonb_typeof(po.asignaciones) = 'object' then po.asignaciones else '{}'::jsonb end as asig,
           pu.nombre as puesto, pu.fechas as puesto_fechas
    from public.postulaciones po
    join public.convocatorias c on c.id = po.conv_id
    left join public.personas pe on pe.id = po.persona_id
    left join public.puestos  pu on pu.id = po.puesto_id
    cross join lateral (select regexp_replace(coalesce(pe.cuit, ''), '\D', '', 'g') as a,
                               regexp_replace(coalesce(po.cuit, ''), '\D', '', 'g') as b) d
    where v_nucleo <> ''
      and coalesce(po.estado, '') <> 'rechazado'
      and po.conv_id <> p_conv_id
      and c.id::text not in (select id from archivadas)
      and v_nucleo in (ltrim(case when length(d.a) = 11 then substr(d.a, 3, 8) else d.a end, '0'),
                       ltrim(case when length(d.b) = 11 then substr(d.b, 3, 8) else d.b end, '0'))
  ),
  dias_reales as (
    select s.conv, s.puesto,
      case
        when cardinality(tu.f) > 0 then array(select distinct x from unnest(tu.f || el.f) x)
        when cardinality(el.f) > 0 then el.f
        when s.area ~* '^(campo_polo|colon_fabrica|mafalda_inmersivo|fijo_.*)$' then '{}'::text[]
        when gr.por_turnos then '{}'::text[]
        when cardinality(pf.f) > 0 then pf.f
        else string_to_array(replace(coalesce(s.conv_fecha, ''), ' ', ''), ',')
      end as dias
    from suyas s
    -- los días de sus turnos (los rechazados no cuentan)
    cross join lateral (select array(
        select distinct t->>'fecha' from jsonb_array_elements(s.turnos) t
         where coalesce(s.asig ->> (t->>'id'), '') not in ('', 'rechazado')
           and coalesce(t->>'fecha', '') ~ '^\d{4}-\d{2}-\d{2}$') as f) tu
    -- los días que se le eligieron en el puesto (sólo los del evento)
    cross join lateral (select array(
        select distinct trim(x) from unnest(string_to_array(coalesce(s.dias, ''), ',')) x
         where trim(x) ~ '^\d{4}-\d{2}-\d{2}$'
           and trim(x) = any (string_to_array(replace(coalesce(s.conv_fecha, ''), ' ', ''), ','))) as f) el
    -- los días del puesto
    cross join lateral (select array(
        select distinct trim(x) from unnest(string_to_array(coalesce(s.puesto_fechas, ''), ',')) x
         where trim(x) ~ '^\d{4}-\d{2}-\d{2}$') as f) pf
    -- ¿el puesto va por turnos de la grilla? Un turno con nombre lo nombra, o alguien del puesto ya tiene uno.
    cross join lateral (select
        s.puesto_id is not null
        and (exists (select 1 from jsonb_array_elements(s.turnos) t
                      where coalesce(t->>'nombre', '') <> '' and t->>'puestoId' = s.puesto_id::text)
          or exists (select 1 from public.postulaciones y
                      cross join lateral jsonb_each_text(case when jsonb_typeof(y.asignaciones) = 'object' then y.asignaciones else '{}'::jsonb end) a(k, v)
                      join jsonb_array_elements(s.turnos) t on t->>'id' = a.k and coalesce(t->>'nombre', '') <> ''
                     where y.conv_id = s.conv_id and y.puesto_id = s.puesto_id
                       and coalesce(a.v, '') not in ('', 'rechazado')))
        as por_turnos) gr
  )
  select coalesce(jsonb_agg(jsonb_build_object('fecha', x.fecha, 'conv', x.conv, 'puesto', x.puesto) order by x.fecha, x.conv), '[]'::jsonb)
    into v_choques
  from (select distinct m.fecha, d.conv, d.puesto from marcadas m join dias_reales d on m.fecha = any (d.dias)) x;

  if jsonb_array_length(v_choques) > 0 then
    return jsonb_build_object('ok', false, 'motivo', 'convocado', 'nombre', v_nombre, 'choques', v_choques);
  end if;

  insert into public.disponibilidad (conv_id, cuit, nombre, fechas, updated_at)
  values (p_conv_id, v_cuit, v_nombre, coalesce(p_fechas, '[]'::jsonb), now())
  on conflict (conv_id, cuit) do update set fechas = excluded.fechas, nombre = excluded.nombre, updated_at = now();
  return jsonb_build_object('ok', true, 'nombre', v_nombre);
end $$;

grant execute on function public.guardar_disponibilidad(text, uuid, jsonb) to anon, authenticated;

-- ── CÓMO QUEDÓ ── (los dos, true)
select
  pg_get_functiondef('public.guardar_disponibilidad(text,uuid,jsonb)'::regprocedure) like '%dias_reales%' as mira_los_dias_de_cada_uno,
  has_function_privilege('anon', 'public.guardar_disponibilidad(text,uuid,jsonb)', 'execute')            as la_pagina_la_puede_usar;

-- ── PARA VOLVER ATRÁS ──
--  Correr de nuevo disponibilidad-bloqueo.sql (la regla de octubre: todos los días del otro evento).
