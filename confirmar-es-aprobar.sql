-- ============================================================
--  CONFIRMAR = APROBADO (3-dic-2026)
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--
--  Thomas: "si la persona confirmó, ya tendría que estar aprobada... es lo mismo".
--  Hasta ahora el botón CONFIRMO del mail pasaba a 'confirmado' sólo a quien ya
--  estaba aprobado; a alguien en Pendiente (los que se suman con "+ Agregar
--  personas") le dejaba sólo la marca, y el Excel para supervisores decía
--  "No hay nadie aprobado". Y confirmar un turno no tocaba el estado.
--  Ahora:
--    · CONFIRMO (mail de la convocatoria) → 'confirmado', estuviera como estuviera.
--    · Confirmar un turno (mail de turnos)  → 'confirmado' también.
--    · Los que ya confirmaron y siguen en Pendiente / En revisión / Aprobado, se
--      pasan a 'confirmado' ahora.
-- ============================================================

-- ── 1) El botón CONFIRMO del mail ──
create or replace function public.registrar_confirmacion(p_cuit text, p_conv_id uuid, p_respuesta text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cuit   text := regexp_replace(coalesce(p_cuit,''), '\D', '', 'g');
  v_resp   text := lower(coalesce(p_respuesta,''));
  v_nombre text;
  v_conv   text;
  v_count  int;
begin
  if v_cuit = '' or p_conv_id is null then
    return jsonb_build_object('ok', false, 'motivo', 'datos');
  end if;
  if v_resp not in ('si','no') then
    return jsonb_build_object('ok', false, 'motivo', 'respuesta');
  end if;

  select nombre into v_conv from public.convocatorias where id = p_conv_id;

  -- La postulación de esa persona en esa convocatoria: por el CUIT de la fila
  -- o, si la fila no lo tiene, por el CUIT de la persona.
  update public.postulaciones po
     set confirmacion = v_resp,
         confirmacion_at = now(),
         estado = case when v_resp = 'no' then 'rechazado' else 'confirmado' end   -- confirmar = aprobado (3-dic)
   where po.conv_id = p_conv_id
     and coalesce(po.estado,'') <> 'rechazado'
     and ( regexp_replace(coalesce(po.cuit,''), '\D','','g') = v_cuit
           or po.persona_id in (select pe.id from public.personas pe
                                 where regexp_replace(coalesce(pe.cuit,''), '\D','','g') = v_cuit) );
  get diagnostics v_count = row_count;

  -- Nombre del candidato: de la postulación, de la persona o de la solicitud.
  select po.nombre into v_nombre from public.postulaciones po
    where po.conv_id = p_conv_id
      and ( regexp_replace(coalesce(po.cuit,''),'\D','','g') = v_cuit
            or po.persona_id in (select pe.id from public.personas pe
                                  where regexp_replace(coalesce(pe.cuit,''), '\D','','g') = v_cuit) )
    order by po.created_at desc limit 1;
  if v_nombre is null then
    select nombre into v_nombre from public.personas
      where regexp_replace(coalesce(cuit,''),'\D','','g') = v_cuit limit 1;
  end if;
  if v_nombre is null then
    select nombre into v_nombre from public.solicitudes
      where regexp_replace(coalesce(cuit,''),'\D','','g') = v_cuit
      order by created_at desc limit 1;
  end if;

  insert into public.notificaciones (id, tipo, titulo, cuerpo, destinatario_email, destinatario_nombre, estado)
  values (
    gen_random_uuid(),
    'confirmacion',
    (case when v_resp = 'si' then '✅ Confirmó — ' else '❌ NO viene — ' end) || coalesce(v_nombre, v_cuit),
    coalesce(v_conv,'') || (case when v_count = 0 then ' · (sin postulación registrada)' else '' end),
    null,
    v_nombre,
    'pendiente'
  );

  return jsonb_build_object('ok', true, 'nombre', v_nombre, 'convocatoria', v_conv, 'respuesta', v_resp, 'marcadas', v_count);
end;
$$;

revoke execute on function public.registrar_confirmacion(text, uuid, text) from public;
grant  execute on function public.registrar_confirmacion(text, uuid, text) to anon, authenticated;

-- ── 2) La confirmación de un turno ──
create or replace function public.confirmar_turno(p_post uuid, p_slot text, p_resp text, p_firma text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_post  public.postulaciones;
  v_conv  public.convocatorias;
  v_turno jsonb;
  v_resp  text := lower(coalesce(p_resp, ''));
  v_nuevo text;
begin
  if p_post is null or p_slot is null or v_resp not in ('si', 'no', 'ver') then
    return jsonb_build_object('ok', false, 'motivo', 'datos');
  end if;
  if p_firma is null or p_firma <> public.turno_firma_calc(p_post, p_slot) then
    return jsonb_build_object('ok', false, 'motivo', 'firma');
  end if;
  select * into v_post from public.postulaciones where id = p_post;
  if not found or not (coalesce(v_post.asignaciones, '{}'::jsonb) ? p_slot) then
    return jsonb_build_object('ok', false, 'motivo', 'sin_turno');
  end if;
  select * into v_conv from public.convocatorias where id = v_post.conv_id;
  select t into v_turno from jsonb_array_elements(coalesce(v_conv.turnos, '[]'::jsonb)) t where t ->> 'id' = p_slot limit 1;
  if v_resp = 'ver' then
    v_nuevo := v_post.asignaciones ->> p_slot;
    -- Lo abrió (1-dic): la última vez que entró al link, para el estado del mail en el panel.
    update public.postulaciones set turnos_visto = now() where id = p_post;
  else
    v_nuevo := case when v_resp = 'si' then 'confirmado' else 'rechazado' end;
    update public.postulaciones
       set asignaciones = jsonb_set(coalesce(asignaciones, '{}'::jsonb), array[p_slot], to_jsonb(v_nuevo)),
           -- Confirmar un turno también la aprueba en el evento (3-dic: "si confirmó, ya tendría que estar aprobada").
           estado = case when v_resp = 'si' and coalesce(estado, '') in ('', 'pendiente', 'en_revision', 'aprobado') then 'confirmado' else estado end
     where id = p_post;
  end if;
  return jsonb_build_object('ok', true, 'estado', v_nuevo, 'nombre', v_post.nombre, 'evento', v_conv.nombre,
    'fecha', v_turno ->> 'fecha', 'horario', v_turno ->> 'horario', 'turno', coalesce(v_turno ->> 'nombre', v_turno ->> 'franja'));
end;
$$;
revoke execute on function public.confirmar_turno(uuid, text, text, text) from public;
grant  execute on function public.confirmar_turno(uuid, text, text, text) to anon, authenticated;

-- ── 3) Los que ya confirmaron ──
update public.postulaciones
   set estado = 'confirmado'
 where coalesce(estado, '') in ('', 'pendiente', 'en_revision', 'aprobado')
   and ( confirmacion = 'si'
         or exists (select 1 from jsonb_each_text(coalesce(asignaciones, '{}'::jsonb)) a where a.value = 'confirmado') );

-- ── CÓMO QUEDÓ: tiene que dar 0 (nadie que confirmó sigue sin aprobar) ──
select count(*) as confirmaron_sin_aprobar
  from public.postulaciones
 where coalesce(estado, '') in ('', 'pendiente', 'en_revision')
   and ( confirmacion = 'si'
         or exists (select 1 from jsonb_each_text(coalesce(asignaciones, '{}'::jsonb)) a where a.value = 'confirmado') );
