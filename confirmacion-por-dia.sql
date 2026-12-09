-- ============================================================
--  CONFIRMAR DÍA POR DÍA (9-dic-2026)
--  Supabase → SQL Editor → Run. Dos partes; se pueden volver a correr.
--
--  Thomas: «si son dos días, el botón de confirmar tendría que dejarte decidir para qué días decís que sí y a
--  cuál no, porque si alguien puede a uno solo, no lo puede diferenciar».
--
--  CÓMO QUEDA
--  Con dos días o más (Externos y España; el Arena y los servicios fijos siguen igual, y los puestos por
--  turnos de la grilla también: esos confirman turno por turno), la página del mail muestra los días de la
--  persona para tildar. Los que acepta quedan en postulaciones.dias (los días de cada uno, dias-por-persona.sql)
--  y los que no, en postulaciones.dias_no, para que el panel cuente «no viene» ese día. Si no acepta ninguno,
--  es el «no puedo» de siempre.
-- ============================================================

-- ══════════════ PARTE 1: los días de cada uno y lo que ve la página ══════════════
alter table public.postulaciones add column if not exists dias_no text;

-- Los días de una postulación: los que se le eligieron (si son del evento), los del puesto o los del evento.
create or replace function public.conf_dias_de(p_post uuid)
returns text[]
language plpgsql stable security definer set search_path = public as $$
declare
  v_ev  text[];
  v_el  text[];
  v_pu  text[];
  r     record;
begin
  select po.dias, pu.fechas as pu_fechas, c.fecha as ev_fecha into r
    from public.postulaciones po
    join public.convocatorias c on c.id = po.conv_id
    left join public.puestos pu on pu.id = po.puesto_id
   where po.id = p_post;
  if not found then return '{}'; end if;
  select coalesce(array_agg(distinct d order by d), '{}') into v_ev
    from (select trim(x) as d from unnest(string_to_array(coalesce(r.ev_fecha::text, ''), ',')) x) t where d ~ '^\d{4}-\d{2}-\d{2}$';
  select coalesce(array_agg(distinct d order by d), '{}') into v_el
    from (select trim(x) as d from unnest(string_to_array(coalesce(r.dias, ''), ',')) x) t where d = any (v_ev);
  if cardinality(v_el) > 0 then return v_el; end if;
  select coalesce(array_agg(distinct d order by d), '{}') into v_pu
    from (select trim(x) as d from unnest(string_to_array(coalesce(r.pu_fechas, ''), ',')) x) t where d ~ '^\d{4}-\d{2}-\d{2}$';
  if cardinality(v_pu) > 0 then return v_pu; end if;
  return v_ev;
end;
$$;
revoke execute on function public.conf_dias_de(uuid) from public, anon, authenticated;

-- Lo que muestra la página antes de responder: si va día por día y qué días tiene. Sólo con la firma del mail.
create or replace function public.confirmacion_dias(p_cuit text, p_conv_id uuid, p_firma text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_cuit   text := regexp_replace(coalesce(p_cuit, ''), '\D', '', 'g');
  v_conv   public.convocatorias;
  v_dias   text[] := '{}';
  v_si     text[] := '{}';
  v_nombre text;
  v_resp   boolean := false;
  r        record;
begin
  if p_firma is null or p_conv_id is null or p_firma <> public.conf_firma_calc(p_cuit, p_conv_id) then
    return jsonb_build_object('ok', false, 'motivo', 'firma');
  end if;
  select * into v_conv from public.convocatorias where id = p_conv_id;
  if not found then return jsonb_build_object('ok', false, 'motivo', 'datos'); end if;
  -- El Arena y los servicios fijos, como siempre (todo o nada).
  if coalesce(v_conv.area, '') like 'movistar%' or coalesce(v_conv.area, '') like 'fijo_%' or coalesce(v_conv.area, '') = '' then
    return jsonb_build_object('ok', true, 'por_dia', false);
  end if;
  for r in
    select po.id, po.nombre, po.confirmacion, po.dias_no
      from public.postulaciones po
     where po.conv_id = p_conv_id and coalesce(po.estado, '') <> 'rechazado'
       and coalesce(po.asignaciones, '{}'::jsonb) = '{}'::jsonb          -- los de turnos confirman turno por turno
       and ( regexp_replace(coalesce(po.cuit, ''), '\D', '', 'g') = v_cuit
             or po.persona_id in (select pe.id from public.personas pe where regexp_replace(coalesce(pe.cuit, ''), '\D', '', 'g') = v_cuit) )
     order by po.created_at
  loop
    v_nombre := coalesce(v_nombre, r.nombre);
    v_dias := v_dias || public.conf_dias_de(r.id)
              || array(select trim(x) from unnest(string_to_array(coalesce(r.dias_no, ''), ',')) x where trim(x) ~ '^\d{4}-\d{2}-\d{2}$');
    if r.confirmacion = 'si' then v_resp := true; v_si := v_si || public.conf_dias_de(r.id); end if;
  end loop;
  select coalesce(array_agg(distinct d order by d), '{}') into v_dias from unnest(v_dias) d;
  select coalesce(array_agg(distinct d order by d), '{}') into v_si from unnest(v_si) d;
  return jsonb_build_object('ok', true, 'por_dia', cardinality(v_dias) >= 2, 'nombre', v_nombre, 'convocatoria', v_conv.nombre,
    'dias', to_jsonb(v_dias), 'respondio', v_resp, 'elegidos', to_jsonb(v_si));
end;
$$;
revoke execute on function public.confirmacion_dias(text, uuid, text) from public;
grant  execute on function public.confirmacion_dias(text, uuid, text) to anon, authenticated;

-- ══════════════ PARTE 2: registrar la respuesta día por día ══════════════
create or replace function public.registrar_confirmacion_dias(p_cuit text, p_conv_id uuid, p_dias text[], p_firma text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cuit   text := regexp_replace(coalesce(p_cuit, ''), '\D', '', 'g');
  v_conv   text;
  v_pedidos text[];
  v_ofr    text[];
  v_si     text[];
  v_no     text[];
  v_todos_si text[] := '{}';
  v_todos_no text[] := '{}';
  v_nombre text;
  v_count  int := 0;
  r        record;
  fmt      text;
begin
  if p_firma is null or p_conv_id is null or p_firma <> public.conf_firma_calc(p_cuit, p_conv_id) then
    return jsonb_build_object('ok', false, 'motivo', 'firma');
  end if;
  select coalesce(array_agg(distinct trim(d)), '{}') into v_pedidos from unnest(coalesce(p_dias, '{}')) d where trim(d) ~ '^\d{4}-\d{2}-\d{2}$';
  -- Ningún día: es el «no puedo» de siempre.
  if cardinality(v_pedidos) = 0 then return public.registrar_confirmacion(p_cuit, p_conv_id, 'no'); end if;
  select nombre into v_conv from public.convocatorias where id = p_conv_id;

  for r in
    select po.id, po.nombre, po.dias_no, coalesce(po.asignaciones, '{}'::jsonb) <> '{}'::jsonb as por_turnos
      from public.postulaciones po
     where po.conv_id = p_conv_id and coalesce(po.estado, '') <> 'rechazado'
       and ( regexp_replace(coalesce(po.cuit, ''), '\D', '', 'g') = v_cuit
             or po.persona_id in (select pe.id from public.personas pe where regexp_replace(coalesce(pe.cuit, ''), '\D', '', 'g') = v_cuit) )
     order by po.created_at
  loop
    v_nombre := coalesce(v_nombre, r.nombre);
    v_count := v_count + 1;
    if r.por_turnos then
      -- Con turnos de la grilla no se tocan los días: confirma como siempre.
      update public.postulaciones set confirmacion = 'si', confirmacion_at = now(), estado = 'confirmado' where id = r.id;
      continue;
    end if;
    -- Lo que se le ofrece: sus días de hoy más los que antes dijo que no (por si cambió de idea).
    select coalesce(array_agg(distinct d order by d), '{}') into v_ofr
      from unnest(public.conf_dias_de(r.id)
                  || array(select trim(x) from unnest(string_to_array(coalesce(r.dias_no, ''), ',')) x where trim(x) ~ '^\d{4}-\d{2}-\d{2}$')) d;
    select coalesce(array_agg(d order by d), '{}') into v_si from unnest(v_ofr) d where d = any (v_pedidos);
    select coalesce(array_agg(d order by d), '{}') into v_no from unnest(v_ofr) d where not (d = any (v_pedidos));
    if cardinality(v_si) = 0 then
      -- De este puesto no puede ningún día.
      update public.postulaciones set confirmacion = 'no', confirmacion_at = now(), estado = 'rechazado' where id = r.id;
      v_todos_no := v_todos_no || v_ofr;
    else
      update public.postulaciones
         set confirmacion = 'si', confirmacion_at = now(), estado = 'confirmado',
             dias = case when cardinality(v_no) = 0 and coalesce(dias_no, '') = '' then dias else array_to_string(v_si, ',') end,
             dias_no = nullif(array_to_string(v_no, ','), '')
       where id = r.id;
      v_todos_si := v_todos_si || v_si; v_todos_no := v_todos_no || v_no;
    end if;
  end loop;

  select coalesce(array_agg(distinct d order by d), '{}') into v_todos_si from unnest(v_todos_si) d;
  select coalesce(array_agg(distinct d order by d), '{}') into v_todos_no from unnest(v_todos_no) d where not (d = any (v_todos_si));
  if v_nombre is null then
    select nombre into v_nombre from public.personas where regexp_replace(coalesce(cuit, ''), '\D', '', 'g') = v_cuit limit 1;
  end if;

  -- La notificación del panel, con los días.
  select string_agg(to_char(d::date, 'DD/MM'), ', ' order by d) into fmt from unnest(v_todos_si) d;
  insert into public.notificaciones (id, tipo, titulo, cuerpo, destinatario_email, destinatario_nombre, estado)
  values (gen_random_uuid(), 'confirmacion',
    (case when cardinality(v_todos_si) > 0 then '✅ Confirmó — ' else '❌ NO viene — ' end) || coalesce(v_nombre, v_cuit),
    coalesce(v_conv, '')
      || case when cardinality(v_todos_si) > 0 and cardinality(v_todos_no) > 0 then ' · Va el ' || fmt else '' end
      || case when cardinality(v_todos_no) > 0 and cardinality(v_todos_si) > 0
              then ' · No puede el ' || (select string_agg(to_char(d::date, 'DD/MM'), ', ' order by d) from unnest(v_todos_no) d) else '' end
      || case when v_count = 0 then ' · (sin postulación registrada)' else '' end,
    null, v_nombre, 'pendiente');

  return jsonb_build_object('ok', true, 'nombre', v_nombre, 'convocatoria', v_conv,
    'respuesta', case when cardinality(v_todos_si) > 0 then 'si' else 'no' end,
    'dias', to_jsonb(v_todos_si), 'dias_no', to_jsonb(v_todos_no), 'marcadas', v_count);
end;
$$;
revoke execute on function public.registrar_confirmacion_dias(text, uuid, text[], text) from public;
grant  execute on function public.registrar_confirmacion_dias(text, uuid, text[], text) to anon, authenticated;

-- ── CÓMO QUEDÓ ── (los tres, true)
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'dias_no') as guarda_los_dias_que_no,
  has_function_privilege('anon', 'public.registrar_confirmacion_dias(text, uuid, text[], text)', 'execute')
    and has_function_privilege('anon', 'public.confirmacion_dias(text, uuid, text)', 'execute')                                             as la_pagina_la_puede_usar,
  not has_function_privilege('anon', 'public.conf_dias_de(uuid)', 'execute')                                                                 as los_dias_no_se_ven_de_afuera;
