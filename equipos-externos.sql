-- ── EQUIPOS EN LA APP DE EVENTOS EXTERNOS (12-dic-2026) ──
-- Luchito (por Mercedes): «dividir la nómina de convocados en diferentes equipos (asignarle cada empleado a un
-- supervisor específico)». Cada convocado puede tener un supervisor del mismo evento (postulaciones.equipo = la
-- postulación del supervisor). El supervisor arma su equipo desde la app, tildando a su gente.
-- Se puede correr más de una vez. No borra nada.

alter table public.postulaciones add column if not exists equipo uuid;

-- Guardar el equipo de un supervisor: quedan con él los de la lista y dejan de estarlo los que ya no figuran.
create or replace function public.sup_equipo_armar(p_conv_id uuid, p_supervisor uuid, p_posts uuid[])
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_posts uuid[] := coalesce(p_posts, '{}'::uuid[]);
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión');
  end if;
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', 'Ese evento no está asignado a vos');
  end if;
  if not exists (select 1 from public.postulaciones
                 where id = p_supervisor and conv_id = p_conv_id and coalesce(estado, '') <> 'rechazado') then
    return jsonb_build_object('ok', false, 'error', 'Ese supervisor no está convocado en este evento');
  end if;
  update public.postulaciones set equipo = null
   where conv_id = p_conv_id and equipo = p_supervisor and not (id = any(v_posts));
  update public.postulaciones set equipo = p_supervisor
   where conv_id = p_conv_id and id = any(v_posts) and id <> p_supervisor
     and coalesce(estado, '') <> 'rechazado';
  return jsonb_build_object('ok', true, 'equipos', coalesce((
    select jsonb_object_agg(id::text, equipo::text)
    from public.postulaciones where conv_id = p_conv_id and equipo is not null), '{}'::jsonb));
end;
$$;

grant  execute on function public.sup_equipo_armar(uuid, uuid, uuid[]) to authenticated;
revoke execute on function public.sup_equipo_armar(uuid, uuid, uuid[]) from anon, public;

-- La lista de la app, igual que la de telefono-fijos.sql más el equipo.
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
        'equipo', po.equipo,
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

-- ── CÓMO QUEDÓ ── (tienen que dar true las tres)
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'equipo') as esta_la_columna_equipo,
  to_regprocedure('public.sup_equipo_armar(uuid, uuid, uuid[])') is not null                           as esta_la_funcion_del_equipo,
  position('equipo' in pg_get_functiondef('public.sup_lista(uuid)'::regprocedure)) > 0                 as la_lista_trae_el_equipo;
