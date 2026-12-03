-- ============================================================
-- Feedback a cualquiera desde la app de Eventos externos (3-dic)
-- Los usuarios personales (los de la lista de Eventos externos del panel: config.gerencia_externos) buscan a
-- cualquier persona de la nómina y le dan feedback, aunque no esté en el evento. La búsqueda devuelve sólo el
-- nombre, el área y el semáforo (nada de documento, mail ni teléfono). Siempre los cuatro criterios.
-- ============================================================

create or replace function public.sup_puede_feedback_libre()
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.config c, jsonb_array_elements_text(c.value::jsonb) v
     where c.key = 'gerencia_externos' and v = auth.uid()::text);
$$;
revoke execute on function public.sup_puede_feedback_libre() from public;
grant  execute on function public.sup_puede_feedback_libre() to authenticated;

create or replace function public.sup_buscar_personas(p_q text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_q text := translate(lower(btrim(coalesce(p_q, ''))), 'áéíóúüñ', 'aeiouun');
begin
  if not public.sup_puede_feedback_libre() or length(v_q) < 3 then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(x order by x ->> 'nombre') from (
      select jsonb_build_object('id', p.id, 'nombre', p.nombre, 'area', p.area, 'semaforo', p.semaforo) as x
        from public.personas p
       where translate(lower(coalesce(p.nombre, '')), 'áéíóúüñ', 'aeiouun') like '%' || v_q || '%'
       order by p.nombre
       limit 30) t), '[]'::jsonb);
end $$;
revoke execute on function public.sup_buscar_personas(text) from public;
grant  execute on function public.sup_buscar_personas(text) to authenticated;

create or replace function public.sup_feedback_libre(
  p_persona_id uuid,
  p_actitud int, p_consignas int, p_presencia int, p_iniciativa int,
  p_comentario text, p_conv_id uuid default null, p_fecha date default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_prom numeric; v_color int; v_sem int;
  v_com  text := nullif(btrim(coalesce(p_comentario, '')), '');
  v_dia  date := coalesce(p_fecha, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
  v_conv uuid := p_conv_id;
begin
  if not public.sup_puede_feedback_libre() then
    return jsonb_build_object('ok', false, 'error', 'Tu usuario no puede dar feedback a cualquiera');
  end if;
  if not exists (select 1 from public.personas where id = p_persona_id) then
    return jsonb_build_object('ok', false, 'error', 'No encontramos a esa persona');
  end if;
  -- El evento es opcional; si viene, tiene que ser uno de los suyos.
  if v_conv is not null and not exists (select 1 from public.supervisor_convocatorias
                                         where supervisor_id = auth.uid() and conv_id = v_conv) then
    v_conv := null;
  end if;
  if p_actitud is null or p_consignas is null or p_presencia is null or p_iniciativa is null then
    return jsonb_build_object('ok', false, 'error', 'Faltan criterios por puntuar');
  end if;
  if p_actitud   not between 1 and 5 or p_consignas  not between 1 and 5
  or p_presencia not between 1 and 5 or p_iniciativa not between 1 and 5 then
    return jsonb_build_object('ok', false, 'error', 'Los puntajes van del 1 al 5');
  end if;
  v_prom  := (p_actitud + p_consignas + p_presencia + p_iniciativa) / 4.0;
  v_color := public.color_de_promedio(v_prom);

  insert into public.feedbacks (id, persona_id, conv_id, supervisor_id, supervisor_nombre,
                                puntaje, comentario, actitud, consignas, presencia, iniciativa, fecha)
  values (gen_random_uuid(), p_persona_id, v_conv, auth.uid(),
          (select nombre from public.user_profiles where id = auth.uid()),
          v_color, v_com, p_actitud, p_consignas, p_presencia, p_iniciativa, v_dia);

  v_sem := public.semaforo_de(p_persona_id);
  update public.personas set semaforo = v_sem where id = p_persona_id;
  return jsonb_build_object('ok', true, 'promedio', round(v_prom, 2), 'color', v_color, 'semaforo', v_sem);
end $$;
revoke execute on function public.sup_feedback_libre(uuid, int, int, int, int, text, uuid, date) from public;
grant  execute on function public.sup_feedback_libre(uuid, int, int, int, int, text, uuid, date) to authenticated;

-- ── CÓMO QUEDÓ: tienen que dar las tres en true ──
select exists (select 1 from pg_proc where proname = 'sup_puede_feedback_libre') as puede,
       exists (select 1 from pg_proc where proname = 'sup_buscar_personas')      as buscar,
       exists (select 1 from pg_proc where proname = 'sup_feedback_libre')       as guardar;
