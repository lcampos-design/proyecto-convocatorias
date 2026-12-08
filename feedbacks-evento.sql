-- feedbacks-evento.sql (8-dic). Correr una vez en Supabase (SQL Editor). Sólo cambia una función: no borra ni toca datos.
--
-- Mercedes: a un supervisor de Externos «le saltó que faltaba hacerle feedbacks a todos los chicos, se borraron los
-- feedbacks»; y «entré desde el usuario corporativo externos y no veía los feedbacks… que accedan [el Corporativo] y los
-- nuestros de RR. HH.».
-- No se borró ningún feedback. En un evento de varios días la app contaba sólo los del día abierto (y el recordatorio
-- miraba el último día). En Externos, el feedback pasa a ser del evento: el de cualquier día cuenta en su parte.
--
-- sup_equipo suma dos cosas (lo demás, igual que en pedidos-mercedes-7dic.sql):
--   partes_evento     de qué parte es cada feedback de la persona en el evento, de cualquier día y de cualquier supervisor.
--   feedbacks_evento  los feedbacks de todos los supervisores del evento, con quién lo cargó. Sólo para el Corporativo de
--                     Externos y los usuarios de la gerencia (la lista de Eventos externos del panel). Al resto, null.
--                     En el Arena, null siempre.

create or replace function public.sup_equipo(p_conv_id uuid, p_fecha date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_dia  date := coalesce(p_fecha, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
  v_area text;
  v_ids  uuid[];
  v_todo boolean;
begin
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return '[]'::jsonb;
  end if;
  select case when public.area_norm(area) = 'ambas' then 'movistar_arena' else public.area_norm(area) end into v_area
    from public.convocatorias where id = p_conv_id;
  -- Quién ve los feedbacks de todos: el Corporativo de Externos y la gerencia, en los eventos que no son del Arena.
  v_todo := coalesce(v_area, '') <> 'movistar_arena' and (
              coalesce((select zona from public.user_profiles where id = auth.uid()) = 'corporativo_externos', false)
              or exists (select 1 from public.config c, jsonb_array_elements_text(c.value::jsonb) v
                          where c.key = 'gerencia_externos' and v = auth.uid()::text));
  select array_agg(distinct po.persona_id) into v_ids
    from public.postulaciones po
   where po.conv_id = p_conv_id and po.estado in ('aprobado', 'confirmado') and po.persona_id is not null;
  if v_ids is null then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', pe.id,
      'nombre', pe.nombre,
      'area', pe.area,
      'semaforo', pe.semaforo,
      'antes', coalesce(t.antes, 0),
      'antes_area', coalesce(t.antes_area, 0),
      'primera_area', t.primera_area,
      'primera_vez', coalesce(t.antes, 0) = 0,
      'nuevo', coalesce(t.antes_area, 0) = 0 or t.primera_area >= date_trunc('month', v_dia)::date,
      -- lo que cargó esta cuenta en este show (con la fecha: el de cada día se ve en su día; con la parte: el de cada parte, en la suya)
      'mis_feedbacks', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'puntaje', f.puntaje, 'comentario', f.comentario, 'created_at', f.created_at, 'fecha', f.fecha, 'parte', f.parte,
                 'actitud', f.actitud, 'consignas', f.consignas, 'presencia', f.presencia, 'iniciativa', f.iniciativa,
                 'supervisor', f.supervisor_nombre,
                 'promedio', case when f.actitud is not null
                   then round((f.actitud + f.consignas + f.presencia + f.iniciativa) / 4.0, 2) end)
               order by f.created_at), '[]'::jsonb)
          from public.feedbacks f
         where f.persona_id = pe.id and f.conv_id = p_conv_id and f.supervisor_id = auth.uid()),
      -- cuántos feedbacks tiene ese día, de cualquier supervisor
      'feedbacks_dia', (select count(*) from public.feedbacks f
                         where f.persona_id = pe.id and f.conv_id = p_conv_id and (f.fecha = v_dia or f.fecha is null)),
      -- y de qué parte es cada uno (null: sin parte, los de antes)
      'partes_dia', (select coalesce(jsonb_agg(f.parte), '[]'::jsonb) from public.feedbacks f
                      where f.persona_id = pe.id and f.conv_id = p_conv_id and (f.fecha = v_dia or f.fecha is null)),
      -- 8-dic: los de todo el evento, de cualquier día y supervisor (Externos cuenta el feedback por evento)
      'partes_evento', (select coalesce(jsonb_agg(f.parte), '[]'::jsonb) from public.feedbacks f
                         where f.persona_id = pe.id and f.conv_id = p_conv_id),
      -- 8-dic: el Corporativo y la gerencia ven los de todos los supervisores del evento
      'feedbacks_evento', case when v_todo then (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'puntaje', f.puntaje, 'comentario', f.comentario, 'created_at', f.created_at, 'fecha', f.fecha, 'parte', f.parte,
                 'actitud', f.actitud, 'consignas', f.consignas, 'presencia', f.presencia, 'iniciativa', f.iniciativa,
                 'supervisor', f.supervisor_nombre,
                 'promedio', case when f.actitud is not null
                   then round((f.actitud + f.consignas + f.presencia + f.iniciativa) / 4.0, 2) end)
               order by f.created_at), '[]'::jsonb)
          from public.feedbacks f
         where f.persona_id = pe.id and f.conv_id = p_conv_id) end
    ) order by pe.nombre)
      from public.personas pe
      left join public.trayectoria(v_ids, v_area, v_dia, p_conv_id) t on t.persona_id = pe.id
     where pe.id = any(v_ids)
  ), '[]'::jsonb);
end $$;
revoke execute on function public.sup_equipo(uuid, date) from public, anon;
grant  execute on function public.sup_equipo(uuid, date) to authenticated;

-- ── CÓMO QUEDÓ ──
--  Tiene que dar todo true.
select pg_get_functiondef('public.sup_equipo(uuid, date)'::regprocedure) like '%partes_evento%' as cuenta_todo_el_evento,
       pg_get_functiondef('public.sup_equipo(uuid, date)'::regprocedure) like '%feedbacks_evento%' as corporativo_ve_todos,
       not has_function_privilege('anon', 'public.sup_equipo(uuid, date)', 'execute') as sin_usuario_no_se_ve;
