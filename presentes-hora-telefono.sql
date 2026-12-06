-- 6-dic-2026, pedidos de Mercedes para la app de Externos:
--   (1) «que con el presente quede la hora en la cual se presentó, para filtrar las llegadas tarde»;
--   (2) «no se puede ver el número de teléfono de los convocados desde los usuarios de acreditaciones».
-- La hora queda en postulaciones.presentes_hora (un turno → la hora en que se marcó la P). El teléfono va sólo en los
-- eventos de Externos (el Arena no lo recibe). Se puede volver a correr.

-- PARTE 1: la columna y el presente con la hora.
alter table public.postulaciones add column if not exists presentes_hora jsonb not null default '{}'::jsonb;

create or replace function public.sup_presente(p_post_id uuid, p_conv_id uuid, p_slot_id text, p_valor text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v jsonb; h jsonb; v_res text; v_antes text;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión');
  end if;
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', 'Ese recital no está asignado a vos');
  end if;
  if coalesce(p_slot_id, '') = '' then
    return jsonb_build_object('ok', false, 'error', 'Falta el turno');
  end if;
  if p_valor is not null and p_valor not in ('presente', 'ausente') then
    return jsonb_build_object('ok', false, 'error', 'La marca tiene que ser presente o ausente');
  end if;

  select coalesce(presentes, '{}'::jsonb), coalesce(presentes_hora, '{}'::jsonb) into v, h
  from public.postulaciones
  where id = p_post_id and conv_id = p_conv_id and coalesce(estado, '') <> 'rechazado';
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Esa persona no está convocada en este recital');
  end if;

  v_antes := v ->> p_slot_id;
  if p_valor is null then v := v - p_slot_id;
  else v := jsonb_set(v, array[p_slot_id], to_jsonb(p_valor), true);
  end if;
  -- La hora: la de cuando se marcó la P (si ya estaba presente, queda la primera); sin P, sin hora.
  if p_valor = 'presente' then
    if coalesce(v_antes, '') <> 'presente' or not (h ? p_slot_id) then h := jsonb_set(h, array[p_slot_id], to_jsonb(now()), true); end if;
  else h := h - p_slot_id;
  end if;

  select case when exists (select 1 from jsonb_each_text(v) where value = 'presente') then 'presente'
              when exists (select 1 from jsonb_each_text(v) where value = 'ausente')  then 'ausente'
              else null end
  into v_res;

  update public.postulaciones set presentes = v, presentes_hora = h, asistencia = v_res where id = p_post_id;
  return jsonb_build_object('ok', true, 'presentes', v, 'presentes_hora', h, 'asistencia', v_res);
end $$;

grant  execute on function public.sup_presente(uuid, uuid, text, text) to authenticated;
revoke execute on function public.sup_presente(uuid, uuid, text, text) from anon, public;

-- PARTE 2: la lista de la app con la hora de cada presente y, en Externos, el teléfono.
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
        'asignaciones', coalesce(po.asignaciones, '{}'::jsonb),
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

-- Chequeo: tiene que dar true, true y true.
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'presentes_hora') as columna_hora,
       pg_get_functiondef('public.sup_presente(uuid, uuid, text, text)'::regprocedure) like '%presentes_hora%' as presente_con_hora,
       pg_get_functiondef('public.sup_lista(uuid)'::regprocedure) like '%telefono%' as lista_con_telefono;
