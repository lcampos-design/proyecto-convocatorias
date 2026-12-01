-- ============================================================
--  HISTORIAL DE MAILS DE TURNOS (1-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr.
--
--  Thomas: "un historial de los mails enviados, ahí mismo (en Turnos), y un estado de los mails:
--  sin enviar, pendiente, confirmado…, como los contratos". Lo nuevo:
--    · turnos_mails: cada mail de turnos que sale desde la grilla (a quién, qué turnos, cuándo, quién
--      lo mandó). La lee y la escribe sólo el panel (admin); sin usuario, nada.
--    · postulaciones.turnos_visto: la última vez que la persona abrió el link "Mis turnos". Lo registra
--      confirmar_turno con p_resp 'ver' (como el "lo abrió" de los contratos). El resto de la función
--      es el mismo de turnos-acreditaciones.sql.
-- ============================================================

-- 1) El historial.
create table if not exists public.turnos_mails (
  id uuid primary key default gen_random_uuid(),
  conv_id uuid not null,
  postulacion_id uuid not null,
  persona_id uuid,
  email text,
  turnos jsonb not null default '[]'::jsonb,   -- los ids de los turnos que llevaba el mail
  tipo text not null default 'aviso',           -- 'aviso' (el primer mail) o 'reenvio'
  enviado_por text,                             -- quién lo mandó desde el panel
  fecha timestamptz not null default now()
);
create index if not exists turnos_mails_conv_idx on public.turnos_mails (conv_id, fecha desc);
alter table public.turnos_mails enable row level security;
drop policy if exists turnos_mails_admin on public.turnos_mails;
create policy turnos_mails_admin on public.turnos_mails for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
revoke all on public.turnos_mails from public, anon;
grant select, insert on public.turnos_mails to authenticated;

-- 2) Lo abrió.
alter table public.postulaciones add column if not exists turnos_visto timestamptz;

-- 3) confirmar_turno, igual que antes más el registro de "lo abrió".
-- El operador confirma (o dice que no puede) desde el link del mail. Sólo con la firma justa y sólo si
-- todavía está asignado a ese turno. Devuelve lo que la página muestra (sin datos personales salvo el nombre).
-- Con p_resp 'ver' no cambia el turno: muestra cómo está y registra que la persona abrió el link (turnos_visto).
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
       set asignaciones = jsonb_set(coalesce(asignaciones, '{}'::jsonb), array[p_slot], to_jsonb(v_nuevo))
     where id = p_post;
  end if;
  return jsonb_build_object('ok', true, 'estado', v_nuevo, 'nombre', v_post.nombre, 'evento', v_conv.nombre,
    'fecha', v_turno ->> 'fecha', 'horario', v_turno ->> 'horario', 'turno', coalesce(v_turno ->> 'nombre', v_turno ->> 'franja'));
end;
$$;
revoke execute on function public.confirmar_turno(uuid, text, text, text) from public;
grant  execute on function public.confirmar_turno(uuid, text, text, text) to anon, authenticated;

-- ── CÓMO QUEDÓ ── tiene que dar: historial true · visto true · historial_sin_usuario false · confirmar_sin_usuario true.
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'turnos_mails') as historial,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'postulaciones' and column_name = 'turnos_visto') as visto,
  has_table_privilege('anon', 'public.turnos_mails', 'select') as historial_sin_usuario,
  has_function_privilege('anon', 'public.confirmar_turno(uuid, text, text, text)', 'execute') as confirmar_sin_usuario;
