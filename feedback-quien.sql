-- ── EL FEEDBACK, CON EL NOMBRE DE QUIEN LO CARGA (13-dic-2026) ──
-- Mercedes: «los feedbacks se están mandando con otro nombre… me aparece este feedback supuestamente escrito por mí»
-- (lo había cargado otra persona). Con una cuenta compartida (Encargado de Servicios, de Acreditaciones…), el feedback
-- se firmaba con el nombre del ÚLTIMO que había entrado con esa cuenta en el evento, no con el de quien lo cargaba.
-- Ahora la app manda el nombre que puso cada uno en su celular (p_quien) y se usa ése, siempre que figure entre los
-- que entraron con esa cuenta en ese evento; si no, queda como antes.
-- No cambia los feedbacks ya cargados. Se puede correr más de una vez.

drop function if exists public.sup_feedback(uuid, uuid, int, int, int, int, text, date, text);

create or replace function public.sup_feedback(
  p_persona_id uuid, p_conv_id uuid,
  p_actitud int, p_consignas int, p_presencia int, p_iniciativa int,
  p_comentario text, p_fecha date default null, p_parte text default null, p_quien text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_prom numeric; v_color int; v_sem int; v_nombre text;
  v_com  text := nullif(btrim(coalesce(p_comentario, '')), '');
  v_obs  boolean := p_actitud is null and p_consignas is null and p_presencia is null and p_iniciativa is null;
  v_dia  date := coalesce(p_fecha, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
  v_parte text := case when p_parte in ('acreditaciones', 'servicios') then p_parte end;
  v_quien text := lower(btrim(regexp_replace(coalesce(p_quien, ''), '\s+', ' ', 'g')));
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
  -- Quien supervisó. En una cuenta compartida: el nombre que mandó la app, si es de alguien que entró con esta cuenta
  -- en este evento ("Ana López (Encargado de Servicios)"); si no, el último que entró; si no es de zona, la cuenta.
  if v_quien <> '' then
    select t.nombre || ' ' || t.apellido || ' (' || public.zona_nombre(up.zona) || ')' into v_nombre
      from public.supervisor_turnos t
      join public.user_profiles up on up.id = t.cuenta
     where t.cuenta = auth.uid() and t.conv_id = p_conv_id and up.zona is not null
       and lower(t.nombre || ' ' || t.apellido) = v_quien
     order by t.created_at desc limit 1;
  end if;
  if v_nombre is null then
    begin
      v_nombre := public.supervisor_del_dia(auth.uid(), p_conv_id);
    exception when undefined_function then v_nombre := null;
    end;
  end if;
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
revoke execute on function public.sup_feedback(uuid, uuid, int, int, int, int, text, date, text, text) from public, anon;
grant  execute on function public.sup_feedback(uuid, uuid, int, int, int, int, text, date, text, text) to authenticated;

-- ── CÓMO QUEDÓ ── (true, true y, de dato, cuántos feedbacks hay cargados con cuentas compartidas)
select
  has_function_privilege('authenticated', 'public.sup_feedback(uuid, uuid, int, int, int, int, text, date, text, text)', 'execute') as guarda_con_el_nombre,
  to_regprocedure('public.sup_feedback(uuid, uuid, int, int, int, int, text, date, text)') is null                                    as sin_la_version_vieja,
  (select count(*) from public.feedbacks f join public.user_profiles up on up.id = f.supervisor_id where up.zona is not null)         as feedbacks_de_cuentas_compartidas;
