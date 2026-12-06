-- ============================================================
--  PEDIDOS DE MERCEDES PARA EXTERNOS (6-dic-2026)
--  Supabase → SQL Editor → pegar cada parte en una consulta nueva → Run. Se puede volver a correr.
--
--  1) El grupo de WhatsApp de acreditación: confirmar_turno (la página "Mis turnos") devuelve el link del
--     grupo cuando la persona confirma su turno (y cada vez que vuelve a entrar con el turno confirmado).
--     El link es el del puesto del turno (puestos.datos_mail -> whatsapp, se carga en la grilla de Turnos) o,
--     si no tiene, el del evento. Sólo a los confirmados, y nunca en el Arena. El resto de la función es la
--     misma de confirmar-es-aprobar.sql.
--  2) Los elementos que se entregan con el presente (chaleco con número, gorra, otro escrito a mano):
--     postulaciones.elementos = { "<turno>": { "chaleco": "12", "gorra": true, "otro": "Handy" } }.
--     Los carga la app (sup_elementos, sólo las cuentas con el evento) y los ve el panel; sup_lista los trae.
--  3) Los comentarios en los turnos, desde la app: de feedback o de liquidación (horas extra, un turno de
--     más). turno_comentarios: los escribe la app (sup_comentar), los lee la app del evento (sup_comentarios)
--     y el panel (admin). Cada uno queda con el nombre de quien estaba con la cuenta ese día.
-- ============================================================

-- ════════════════ PARTE 1 ════════════════

-- 1) confirmar_turno con el link del grupo.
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

-- 2) Los elementos entregados.
alter table public.postulaciones add column if not exists elementos jsonb not null default '{}'::jsonb;

create or replace function public.sup_elementos(p_post_id uuid, p_conv_id uuid, p_slot_id text, p_elementos jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v jsonb; e jsonb := '{}'::jsonb; v_ch text; v_otro text;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión');
  end if;
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', 'Ese evento no está asignado a vos');
  end if;
  if coalesce(p_slot_id, '') = '' then
    return jsonb_build_object('ok', false, 'error', 'Falta el turno');
  end if;
  select coalesce(elementos, '{}'::jsonb) into v
  from public.postulaciones
  where id = p_post_id and conv_id = p_conv_id and coalesce(estado, '') <> 'rechazado';
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Esa persona no está convocada en este evento');
  end if;
  -- Sólo chaleco (el número, o "sí" sin número), gorra (sí/no) y otro (texto); lo vacío no se guarda.
  if jsonb_typeof(p_elementos) = 'object' then
    if jsonb_typeof(p_elementos -> 'chaleco') = 'boolean' then
      if (p_elementos ->> 'chaleco')::boolean then e := e || jsonb_build_object('chaleco', true); end if;
    else
      v_ch := left(btrim(coalesce(p_elementos ->> 'chaleco', '')), 20);
      if v_ch <> '' then e := e || jsonb_build_object('chaleco', v_ch); end if;
    end if;
    if jsonb_typeof(p_elementos -> 'gorra') = 'boolean' and (p_elementos ->> 'gorra')::boolean then
      e := e || jsonb_build_object('gorra', true);
    end if;
    v_otro := left(btrim(coalesce(p_elementos ->> 'otro', '')), 120);
    if v_otro <> '' then e := e || jsonb_build_object('otro', v_otro); end if;
  end if;
  if e = '{}'::jsonb then v := v - p_slot_id;
  else v := jsonb_set(v, array[p_slot_id], e, true);
  end if;
  update public.postulaciones set elementos = v where id = p_post_id;
  return jsonb_build_object('ok', true, 'elementos', v);
end $$;
grant  execute on function public.sup_elementos(uuid, uuid, text, jsonb) to authenticated;
revoke execute on function public.sup_elementos(uuid, uuid, text, jsonb) from anon, public;

-- La lista de la app, igual que la de presentes-hora-telefono.sql más los elementos.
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

-- ════════════════ PARTE 2 ════════════════

-- 3) Los comentarios en los turnos.
create table if not exists public.turno_comentarios (
  id uuid primary key default gen_random_uuid(),
  conv_id uuid not null,
  slot text,                     -- el turno o el día (vacío: del evento en general)
  post_id uuid,                  -- de quién es (vacío: del turno en general)
  tipo text not null default 'feedback',
  texto text not null,
  horas numeric,                 -- horas extra (los de liquidación)
  monto numeric,                 -- un monto de más o de menos (lo carga RR. HH. en el panel)
  autor text,                    -- quién lo dejó: "Ana López (Acreditaciones)" o "RR. HH."
  cuenta uuid,
  creado timestamptz not null default now()
);
alter table public.turno_comentarios drop constraint if exists turno_comentarios_tipo;
alter table public.turno_comentarios add constraint turno_comentarios_tipo check (tipo in ('feedback', 'liquidacion'));
create index if not exists turno_comentarios_conv_idx on public.turno_comentarios (conv_id, creado desc);
alter table public.turno_comentarios enable row level security;
drop policy if exists turno_comentarios_admin on public.turno_comentarios;
create policy turno_comentarios_admin on public.turno_comentarios for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
revoke all on public.turno_comentarios from public, anon;
grant select, insert, update, delete on public.turno_comentarios to authenticated;

-- Dejar un comentario desde la app (cualquier cuenta con el evento).
create or replace function public.sup_comentar(p_conv_id uuid, p_slot text, p_post_id uuid, p_tipo text, p_texto text, p_horas numeric)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_txt text := left(btrim(coalesce(p_texto, '')), 1000); v_tipo text := lower(coalesce(p_tipo, '')); v_fila public.turno_comentarios;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'Hay que iniciar sesión');
  end if;
  if not exists (select 1 from public.supervisor_convocatorias
                 where supervisor_id = auth.uid() and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', 'Ese evento no está asignado a vos');
  end if;
  if v_tipo not in ('feedback', 'liquidacion') then
    return jsonb_build_object('ok', false, 'error', 'Elegí si es de feedback o de liquidación');
  end if;
  if v_txt = '' and p_horas is null then
    return jsonb_build_object('ok', false, 'error', 'Escribí el comentario');
  end if;
  if p_horas is not null and (p_horas <= 0 or p_horas > 24) then
    return jsonb_build_object('ok', false, 'error', 'Las horas extra tienen que ser entre 0 y 24');
  end if;
  if p_post_id is not null and not exists (select 1 from public.postulaciones where id = p_post_id and conv_id = p_conv_id) then
    return jsonb_build_object('ok', false, 'error', 'Esa persona no está en este evento');
  end if;
  insert into public.turno_comentarios (conv_id, slot, post_id, tipo, texto, horas, autor, cuenta)
  values (p_conv_id, nullif(btrim(coalesce(p_slot, '')), ''), p_post_id, v_tipo, v_txt,
          case when v_tipo = 'liquidacion' then p_horas end,
          coalesce(public.supervisor_del_dia(auth.uid(), p_conv_id), (select nullif(nombre, '') from public.user_profiles where id = auth.uid())),
          auth.uid())
  returning * into v_fila;
  return jsonb_build_object('ok', true, 'comentario', to_jsonb(v_fila) - 'cuenta');
end $$;
grant  execute on function public.sup_comentar(uuid, text, uuid, text, text, numeric) to authenticated;
revoke execute on function public.sup_comentar(uuid, text, uuid, text, text, numeric) from anon, public;

-- Los comentarios del evento, para la app (las cuentas con el evento); "mio" = los dejó esta cuenta.
create or replace function public.sup_comentarios(p_conv_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when not exists (select 1 from public.supervisor_convocatorias
                     where supervisor_id = auth.uid() and conv_id = p_conv_id) then '[]'::jsonb
    else coalesce((
      select jsonb_agg((to_jsonb(tc) - 'cuenta') || jsonb_build_object('mio', tc.cuenta = auth.uid()) order by tc.creado desc)
        from public.turno_comentarios tc where tc.conv_id = p_conv_id
    ), '[]'::jsonb)
  end;
$$;
grant  execute on function public.sup_comentarios(uuid) to authenticated;
revoke execute on function public.sup_comentarios(uuid) from anon, public;

-- Borrar uno propio desde la app (el mismo día que se dejó).
create or replace function public.sup_comentario_borrar(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  delete from public.turno_comentarios
   where id = p_id and cuenta = auth.uid()
     and (creado at time zone 'America/Argentina/Buenos_Aires')::date = (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  if not found then return jsonb_build_object('ok', false, 'error', 'Sólo se puede borrar uno propio, el mismo día'); end if;
  return jsonb_build_object('ok', true);
end $$;
grant  execute on function public.sup_comentario_borrar(uuid) to authenticated;
revoke execute on function public.sup_comentario_borrar(uuid) from anon, public;

-- ── CÓMO QUEDÓ ── tiene que dar true en las cinco.
select pg_get_functiondef('public.confirmar_turno(uuid, text, text, text)'::regprocedure) like '%whatsapp%' as grupo_al_confirmar,
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'elementos') as elementos,
       pg_get_functiondef('public.sup_lista(uuid)'::regprocedure) like '%elementos%' as lista_con_elementos,
       exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'turno_comentarios') as comentarios,
       not has_table_privilege('anon', 'public.turno_comentarios', 'select') and has_function_privilege('authenticated', 'public.sup_comentar(uuid, text, uuid, text, text, numeric)', 'execute') as comentarios_con_usuario;
