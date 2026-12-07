-- ============================================================
--  PEDIDOS DE MERCEDES (7-dic-2026), EVENTOS EXTERNOS
--  Supabase → SQL Editor → pegar → Run. Dos partes: cada una en una consulta nueva, primero la 1.
--  Se pueden volver a correr.
--
--  1) «Que separe o diferencie el feedback de acreditaciones o de servicios, porque los vincula si ocupó ambos»:
--     cada feedback guarda de qué parte del evento es (feedbacks.parte). Los de antes se completan solos cuando la
--     persona estuvo en una sola parte; si estuvo en las dos, quedan sin parte (como hasta hoy).
--  2) «Que diga pre show, showday en el schedule»: la app de Externos lee los showdays que se marcan en el panel.
--  Sin este SQL la app sigue como antes (sin la parte en el feedback y sin pre show / showday).
-- ============================================================

-- ════════════════ PARTE 1 ════════════════

-- 1) La parte de cada feedback.
alter table public.feedbacks add column if not exists parte text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'feedbacks_parte_valida') then
    alter table public.feedbacks add constraint feedbacks_parte_valida check (parte is null or parte in ('acreditaciones', 'servicios'));
  end if;
end $$;

-- 2) Los de antes: si la persona estuvo en una sola parte de ese evento, esa.
update public.feedbacks f set parte = u.parte
  from (select po.conv_id, po.persona_id, min(pu.parte) as parte
          from public.postulaciones po
          left join public.puestos pu on pu.id = po.puesto_id
         where coalesce(po.estado, '') <> 'rechazado' and po.persona_id is not null
         group by po.conv_id, po.persona_id
        having count(*) = count(pu.parte) and count(distinct pu.parte) = 1
           and min(pu.parte) in ('acreditaciones', 'servicios')) u
 where f.parte is null and f.conv_id = u.conv_id and f.persona_id = u.persona_id;

-- 3) Guardar el feedback desde la app, con la parte (lo demás, igual que antes).
drop function if exists public.sup_feedback(uuid, uuid, int, int, int, int, text, date);
create or replace function public.sup_feedback(
  p_persona_id uuid, p_conv_id uuid,
  p_actitud int, p_consignas int, p_presencia int, p_iniciativa int,
  p_comentario text, p_fecha date default null, p_parte text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_prom numeric; v_color int; v_sem int; v_nombre text;
  v_com  text := nullif(btrim(coalesce(p_comentario, '')), '');
  v_obs  boolean := p_actitud is null and p_consignas is null and p_presencia is null and p_iniciativa is null;
  v_dia  date := coalesce(p_fecha, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
  v_parte text := case when p_parte in ('acreditaciones', 'servicios') then p_parte end;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión');
  end if;
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', 'Ese show no está asignado a vos');
  end if;
  if not exists (select 1 from public.postulaciones
                 where conv_id = p_conv_id and persona_id = p_persona_id and estado in ('aprobado', 'confirmado')) then
    return jsonb_build_object('ok', false, 'error', 'Esa persona no está en ese show');
  end if;
  if v_obs and v_com is null then
    return jsonb_build_object('ok', false, 'error', 'Puntuá los cuatro criterios o dejá un comentario');
  end if;
  if not v_obs then
    if p_actitud is null or p_consignas is null or p_presencia is null or p_iniciativa is null then
      return jsonb_build_object('ok', false, 'error', 'Faltan criterios por puntuar');
    end if;
    if p_actitud   not between 1 and 5 or p_consignas  not between 1 and 5
    or p_presencia not between 1 and 5 or p_iniciativa not between 1 and 5 then
      return jsonb_build_object('ok', false, 'error', 'Los puntajes van del 1 al 5');
    end if;
    v_prom  := (p_actitud + p_consignas + p_presencia + p_iniciativa) / 4.0;
    v_color := public.color_de_promedio(v_prom);
  end if;
  -- Quien supervisó: en una cuenta de zona, el que empezó ese show ("Ana López (Bowl)"); si no, la cuenta.
  begin
    v_nombre := public.supervisor_del_dia(auth.uid(), p_conv_id);
  exception when undefined_function then v_nombre := null;
  end;
  v_nombre := coalesce(v_nombre, (select nombre from public.user_profiles where id = auth.uid()));

  insert into public.feedbacks (id, persona_id, conv_id, supervisor_id, supervisor_nombre,
                                puntaje, comentario, actitud, consignas, presencia, iniciativa, fecha, parte)
  values (gen_random_uuid(), p_persona_id, p_conv_id, auth.uid(), v_nombre,
          v_color, v_com, p_actitud, p_consignas, p_presencia, p_iniciativa, v_dia, v_parte);

  if not v_obs then
    v_sem := public.semaforo_de(p_persona_id);
    update public.personas set semaforo = v_sem where id = p_persona_id;
  end if;
  return jsonb_build_object('ok', true, 'observacion', v_obs, 'promedio', round(v_prom, 2), 'color', v_color, 'semaforo', v_sem);
end $$;
revoke execute on function public.sup_feedback(uuid, uuid, int, int, int, int, text, date, text) from public, anon;
grant  execute on function public.sup_feedback(uuid, uuid, int, int, int, int, text, date, text) to authenticated;

-- ── CÓMO QUEDÓ (parte 1) ── true, true y cuántos feedbacks de antes quedaron con su parte.
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'feedbacks' and column_name = 'parte') as feedbacks_con_parte,
       has_function_privilege('authenticated', 'public.sup_feedback(uuid, uuid, int, int, int, int, text, date, text)', 'execute') as guardar_con_parte,
       (select count(*) from public.feedbacks where parte is not null) as con_su_parte;


-- ════════════════ PARTE 2 ════════════════

-- 4) El equipo en la app: cada feedback con su parte, y las partes de los feedbacks de ese día.
create or replace function public.sup_equipo(p_conv_id uuid, p_fecha date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_dia  date := coalesce(p_fecha, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
  v_area text;
  v_ids  uuid[];
begin
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return '[]'::jsonb;
  end if;
  select case when public.area_norm(area) = 'ambas' then 'movistar_arena' else public.area_norm(area) end into v_area
    from public.convocatorias where id = p_conv_id;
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
                      where f.persona_id = pe.id and f.conv_id = p_conv_id and (f.fecha = v_dia or f.fecha is null))
    ) order by pe.nombre)
      from public.personas pe
      left join public.trayectoria(v_ids, v_area, v_dia, p_conv_id) t on t.persona_id = pe.id
     where pe.id = any(v_ids)
  ), '[]'::jsonb);
end $$;
revoke execute on function public.sup_equipo(uuid, date) from public, anon;
grant  execute on function public.sup_equipo(uuid, date) to authenticated;

-- 5) Los showdays de un evento, para el schedule de la app (sólo a las cuentas asignadas a ese evento).
create or replace function public.sup_showdays(p_conv_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when not exists (select 1 from public.supervisor_convocatorias
                     where supervisor_id = auth.uid() and conv_id = p_conv_id) then '[]'::jsonb
    else coalesce((select c.value -> (p_conv_id::text) from public.config c where c.key = 'showdays'), '[]'::jsonb)
  end;
$$;
revoke execute on function public.sup_showdays(uuid) from public, anon;
grant  execute on function public.sup_showdays(uuid) to authenticated;

-- ── CÓMO QUEDÓ (parte 2) ── true, true y true.
select position('partes_dia' in (select prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                  where n.nspname = 'public' and p.proname = 'sup_equipo' limit 1)) > 0 as equipo_con_parte,
       has_function_privilege('authenticated', 'public.sup_showdays(uuid)', 'execute') as showdays_app,
       not has_function_privilege('anon', 'public.sup_showdays(uuid)', 'execute') as showdays_sin_usuario_no;
