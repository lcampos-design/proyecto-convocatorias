-- dias-por-persona.sql (8-dic-2026, Mercedes: «al sumar a una persona a un puesto el sistema la toma como ocupada
-- todos los días del rango, aunque en la práctica trabaje solo algunos… Lo que necesitaríamos es poder elegir los días
-- por persona dentro del puesto»).
--
-- 1. postulaciones.dias: los días de esa persona en su puesto ('2026-12-05,2026-12-06'). Vacío = todos los del puesto.
--    Los elige el panel (la columna «Días» del puesto, o al sumarla sólo en los días que tiene libres).
-- 2. sup_lista (la app de Externos y del Arena) los trae, para que la lista de cada día muestre sólo a los que van ese día.
--    Es la misma de pedidos-mercedes-6dic.sql, con 'dias' de más.
--
-- Sin este SQL todo anda como antes; el control de superposición ya mira los turnos de la grilla y los días del puesto.
-- Se puede volver a correr.

alter table public.postulaciones add column if not exists dias text;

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
        'telefono', case when cv.area ilike 'ext%' then nullif(trim(coalesce(pe.tel, '')), '') end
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

select
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'dias') as columna_dias,
  pg_get_functiondef('public.sup_lista(uuid)'::regprocedure) like '%''dias'', po.dias%' as la_app_ve_los_dias,
  not has_function_privilege('anon', 'public.sup_lista(uuid)', 'execute') as sin_usuario_no;
