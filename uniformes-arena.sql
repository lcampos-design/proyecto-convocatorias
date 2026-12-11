-- uniformes-arena.sql · 11-dic-2026
-- Thomas: «al momento del presentismo, tendríamos que hacer como con los chalecos… ícono de buzo, remera, pantalón, para
-- facilitar a los supervisores el control, mismo poner el talle»; «sólo del Arena; devuelven todos al finalizar el show;
-- cada sector tiene determinado uniforme».
--
-- Qué agrega:
--   · postulaciones.uniforme: lo entregado a cada persona, por fecha:  { "2026-12-17": { "buzo_staff": { "t": "M", "d": false } } }
--     (t = talle; d = si ya lo devolvió).
--   · personas.talles: el último talle de cada prenda, para que la próxima vez ya venga puesto.
--   · sup_uniformes(evento): el catálogo (config «uniformes», que se arma en el panel) y lo de cada persona del evento.
--   · sup_uniforme(...): marcar la entrega o la devolución de una prenda.
-- No toca sup_lista ni nada de lo que ya anda. Se puede correr más de una vez.

alter table public.postulaciones add column if not exists uniforme jsonb;
alter table public.personas      add column if not exists talles   jsonb;

create or replace function public.sup_uniformes(p_conv_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() is null or not exists (select 1 from public.supervisor_convocatorias
                                            where supervisor_id = auth.uid() and conv_id = p_conv_id)
      then jsonb_build_object('ok', false, 'error', 'Ese evento no está asignado a vos')
    else jsonb_build_object(
      'ok', true,
      'catalogo', coalesce((select to_jsonb(value) from public.config where key = 'uniformes'), '{}'::jsonb),
      'posts', coalesce((
        select jsonb_object_agg(po.id::text, jsonb_build_object(
                 'uniforme', coalesce(po.uniforme, '{}'::jsonb),
                 'talles',   coalesce(pe.talles,   '{}'::jsonb)))
        from public.postulaciones po
        left join public.personas pe on pe.id = po.persona_id
        where po.conv_id = p_conv_id and coalesce(po.estado, '') <> 'rechazado'
      ), '{}'::jsonb))
  end;
$$;
grant  execute on function public.sup_uniformes(uuid) to authenticated;
revoke execute on function public.sup_uniformes(uuid) from anon, public;

create or replace function public.sup_uniforme(p_post_id uuid, p_conv_id uuid, p_slot_id text, p_prenda text,
                                               p_talle text, p_entregada boolean, p_devuelta boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v jsonb; s jsonb; v_persona public.postulaciones.persona_id%type; v_talle text; v_talles jsonb := '{}'::jsonb;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión');
  end if;
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', 'Ese evento no está asignado a vos');
  end if;
  if coalesce(p_slot_id, '') = '' then
    return jsonb_build_object('ok', false, 'error', 'Falta la fecha');
  end if;
  if coalesce(p_prenda, '') !~ '^[a-z0-9_]{1,40}$' then
    return jsonb_build_object('ok', false, 'error', 'Esa prenda no existe');
  end if;
  select coalesce(uniforme, '{}'::jsonb), persona_id into v, v_persona
  from public.postulaciones
  where id = p_post_id and conv_id = p_conv_id and coalesce(estado, '') <> 'rechazado';
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Esa persona no está convocada en este evento');
  end if;
  v_talle := upper(left(btrim(coalesce(p_talle, '')), 6));
  s := coalesce(v -> p_slot_id, '{}'::jsonb);
  if jsonb_typeof(s) <> 'object' then s := '{}'::jsonb; end if;
  if coalesce(p_entregada, false) then
    s := s || jsonb_build_object(p_prenda, jsonb_build_object('t', v_talle, 'd', coalesce(p_devuelta, false)));
  else
    s := s - p_prenda;
  end if;
  if s = '{}'::jsonb then v := v - p_slot_id;
  else v := jsonb_set(v, array[p_slot_id], s, true);
  end if;
  update public.postulaciones set uniforme = v where id = p_post_id;
  -- El talle queda en la ficha, para la próxima.
  if v_persona is not null then
    if v_talle <> '' then
      update public.personas set talles = coalesce(talles, '{}'::jsonb) || jsonb_build_object(p_prenda, v_talle) where id = v_persona;
    end if;
    select coalesce(talles, '{}'::jsonb) into v_talles from public.personas where id = v_persona;
  end if;
  return jsonb_build_object('ok', true, 'uniforme', v, 'talles', coalesce(v_talles, '{}'::jsonb));
end $$;
grant  execute on function public.sup_uniforme(uuid, uuid, text, text, text, boolean, boolean) to authenticated;
revoke execute on function public.sup_uniforme(uuid, uuid, text, text, text, boolean, boolean) from anon, public;

-- ── CÓMO QUEDÓ ── tiene que dar los cuatro en true.
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'uniforme') as postulaciones_con_uniforme,
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'personas' and column_name = 'talles')        as personas_con_talles,
  to_regprocedure('public.sup_uniformes(uuid)') is not null                                             as la_app_lee,
  to_regprocedure('public.sup_uniforme(uuid,uuid,text,text,text,boolean,boolean)') is not null          as la_app_marca;
