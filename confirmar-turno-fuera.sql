-- ============================================================
--  CONFIRMAR UN TURNO ESTANDO «NO VIENE» (10-dic-2026)
--  Supabase → SQL Editor → Run. Una sola parte; se puede volver a correr.
--
--  Revisión de los botones de confirmar (Thomas: «revisar por las dudas potenciales bugs»). Quien figura como
--  «no viene» en el evento (avisó que no iba o se lo sacó) podía tocar «Confirmo» en un turno: la página le decía
--  «confirmaste» y en el panel seguía sin venir. Ahora la base no lo registra y la página le dice que escriba a
--  la coordinación. Todo lo demás de la función queda igual que en pedidos-mercedes-6dic.sql.
-- ============================================================

create or replace function public.confirmar_turno(p_post uuid, p_slot text, p_resp text, p_firma text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_post  public.postulaciones;
  v_conv  public.convocatorias;
  v_turno jsonb;
  v_resp  text := lower(coalesce(p_resp, ''));
  v_nuevo text;
  v_wa    text;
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
  -- 10-dic: quien está como «no viene» en el evento (avisó que no iba, o lo sacaron) no confirma un turno suelto:
  -- antes veía «confirmaste» y en el panel seguía sin venir.
  if v_resp = 'si' and coalesce(v_post.estado, '') = 'rechazado' then
    return jsonb_build_object('ok', false, 'motivo', 'fuera');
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
  -- El grupo de WhatsApp (6-dic): sólo con el turno confirmado y fuera del Arena.
  if v_nuevo = 'confirmado' and coalesce(v_conv.area, '') not ilike '%arena%' then
    select nullif(btrim(coalesce(pu.datos_mail ->> 'whatsapp', '')), '') into v_wa
      from public.puestos pu
     where pu.id::text = coalesce(nullif(v_turno ->> 'puestoId', ''), v_post.puesto_id::text)
     limit 1;
    v_wa := coalesce(v_wa, nullif(btrim(coalesce(v_conv.link_whatsapp, '')), ''));
    if v_wa is not null and v_wa !~* '^https?://[^[:space:]]+$' then v_wa := null; end if;
  end if;
  return jsonb_build_object('ok', true, 'estado', v_nuevo, 'nombre', v_post.nombre, 'evento', v_conv.nombre,
    'fecha', v_turno ->> 'fecha', 'horario', v_turno ->> 'horario', 'turno', coalesce(v_turno ->> 'nombre', v_turno ->> 'franja'),
    'whatsapp', v_wa);
end;
$$;
revoke execute on function public.confirmar_turno(uuid, text, text, text) from public;
grant  execute on function public.confirmar_turno(uuid, text, text, text) to anon, authenticated;

-- ── CÓMO QUEDÓ ── (los dos, true)
select
  pg_get_functiondef('public.confirmar_turno(uuid, text, text, text)'::regprocedure) like '%''motivo'', ''fuera''%' as frena_al_que_no_viene,
  has_function_privilege('anon', 'public.confirmar_turno(uuid, text, text, text)', 'execute')                    as la_pagina_la_puede_usar;
