-- ============================================================
--  EL TELÉFONO EN LA APP, TAMBIÉN EN LOS SERVICIOS FIJOS
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--
--  QUÉ ES (11-dic, Thomas: «sumemos en Externos lo de Abonos Colón, así pueden
--  pasar el presente, estado de contratos, etc., como los demás»)
--  En la lista de Presentismo de la app de Externos, el teléfono de cada
--  persona salía sólo si el evento era del área «Externos». Los servicios
--  fijos (Teatro Colón, Campo de Polo, Colón Fábrica, Mafalda Inmersivo y los
--  «fijo_…») ya entran en esa app: ahora también muestran el teléfono.
--  En los shows del Arena sigue sin salir, como antes.
--
--  Es la misma función de dias-por-persona.sql con ese único cambio.
--  No toca ningún dato.
-- ============================================================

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
        'parte', pu.parte,
        'puesto_fechas', pu.fechas,
        'puesto_horario', pu.horario,
        'estado', po.estado,
        'presentes', coalesce(po.presentes, '{}'::jsonb),
        'presentes_hora', coalesce(po.presentes_hora, '{}'::jsonb),
        'elementos', coalesce(po.elementos, '{}'::jsonb),
        'asignaciones', coalesce(po.asignaciones, '{}'::jsonb),
        'dias', po.dias,
        'telefono', case when cv.area ilike 'ext%' or cv.area ilike 'fijo\_%'
                              or lower(trim(cv.area)) in ('campo_polo', 'colon_fabrica', 'mafalda_inmersivo')
                         then nullif(trim(coalesce(pe.tel, '')), '') end
      ) order by pu.nombre, coalesce(pe.nombre, po.nombre))
      from public.postulaciones po
      join public.convocatorias cv on cv.id = po.conv_id
      left join public.personas pe on pe.id = po.persona_id
      left join public.puestos  pu on pu.id = po.puesto_id
      where po.conv_id = p_conv_id and coalesce(po.estado, '') <> 'rechazado'
    ), '[]'::jsonb)
  end;
$$;

grant  execute on function public.sup_lista(uuid) to authenticated;
revoke execute on function public.sup_lista(uuid) from anon, public;

-- ── CÓMO QUEDÓ ──
select
  position('fijo' in pg_get_functiondef('public.sup_lista(uuid)'::regprocedure)) > 0 as la_lista_da_el_telefono_en_los_fijos,
  (select count(*) from public.convocatorias
    where area ilike 'fijo\_%' or lower(trim(area)) in ('campo_polo', 'colon_fabrica', 'mafalda_inmersivo')) as eventos_de_servicios_fijos;
