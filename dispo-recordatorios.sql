-- ============================================================
--  RECORDATORIOS DE DISPONIBILIDAD (28-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Una parte; se puede volver a correr.
--
--  Mercedes (RR. HH.): «cuando queremos enviar un recordatorio únicamente a quienes no completaron la disponibilidad,
--  tenemos que armar un grupo nuevo, modificar los destinatarios de la disponibilidad original, realizar el envío y
--  después volver a configurar los grupos anteriores… Visualizar el historial de envíos, recordatorios, entregas y
--  rebotes por persona… evitar envíos duplicados».
--
--  dispo_mails: cada mail de una disponibilidad (el envío del link, el recordatorio a mano y el automático), a quién,
--  cuándo, quién lo mandó y cómo siguió en Resend (entregado, rebotó…). La lee y la escribe sólo el panel (admin) y el
--  servidor (los recordatorios automáticos); sin usuario, nada.
--  «tanda» es el envío al que pertenece: el recordatorio a mano de un día («rec:2027-01-05») o un horario de los
--  automáticos («auto:2027-01-05T10»). La base no deja anotar dos veces a la misma persona en la misma tanda: aunque dos
--  personas manden a la vez (o el servidor pase dos veces), a nadie le llega dos veces el mismo recordatorio.
--
--  dispo_reclamar (revisión del 28-dic): el panel y el servidor anotan cada recordatorio por acá antes de mandarlo, de a
--  uno por disponibilidad, así el de a mano y el automático a la vez no le mandan dos a la misma persona.
--
--  Sin este SQL el resto del panel anda como hoy, pero el recordatorio a los que faltan no sale (sin poder anotarlo antes
--  podría llegar dos veces), no queda el historial y los automáticos no se pueden prender (el servidor no manda ninguno).
-- ============================================================

create table if not exists public.dispo_mails (
  id uuid primary key default gen_random_uuid(),
  conv_id uuid not null,                       -- la disponibilidad
  persona_id uuid,                             -- la ficha de la nómina
  email text,
  tipo text not null default 'recordatorio',   -- 'envio' (el link), 'recordatorio' (a mano) o 'automatico'
  tanda text,                                  -- 'envio:<id>', 'rec:<día>' o 'auto:<día>T<hora>'
  resend_id text,                              -- el número del mail en Resend, para preguntarle cómo siguió
  estado text,                                 -- 'enviando', 'sent', 'delivered', 'bounced'… o 'fallo' si no salió
  detalle text,                                -- por qué no salió
  enviado_por text,                            -- quién lo mandó desde el panel ('Automático' si fue el servidor)
  fecha timestamptz not null default now()
);
create unique index if not exists dispo_mails_tanda_uq on public.dispo_mails (conv_id, persona_id, tanda);
create index if not exists dispo_mails_conv_idx on public.dispo_mails (conv_id, fecha desc);

alter table public.dispo_mails enable row level security;
drop policy if exists dispo_mails_admin on public.dispo_mails;
create policy dispo_mails_admin on public.dispo_mails for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
revoke all on public.dispo_mails from public, anon, authenticated;
grant select, insert on public.dispo_mails to authenticated;
-- El panel sólo corrige cómo siguió cada mail (lo que dice Resend) y, si no salió, lo vuelve a intentar.
grant update (estado, detalle, resend_id, fecha) on public.dispo_mails to authenticated;

-- ── El reclamo, antes de cada recordatorio (el de a mano y el automático) ──
-- De a uno por disponibilidad (el candado dura hasta el final del pedido): anota «enviando» sólo si a esa persona, ni a su
-- casilla si la comparte con otra ficha, le llegó un mail de esta disponibilidad que no haya fallado en las últimas 20 horas,
-- y nunca dos en la misma tanda. En la misma tanda sólo vuelve a dar el que falló: uno que quedó «enviando» pudo haber
-- salido, así que no se repite solo.
-- p_forzar: el de a mano a quien ya recibió (RR. HH. la tildó a propósito). No frenan los mails que RR. HH. ya tenía a la
-- vista (p_vistos); cualquier otro, sí: dos pestañas a la vez no le mandan dos.
-- Devuelve {"id": la fila} si hay que mandarlo, o {"id": null, "motivo": "ya" | "reciente"}.
create or replace function public.dispo_reclamar(p_conv uuid, p_persona uuid, p_email text, p_tipo text, p_tanda text,
  p_por text default null, p_forzar boolean default false, p_vistos uuid[] default '{}')
returns jsonb language plpgsql volatile security invoker set search_path = public as $$
declare
  v_mail text := lower(btrim(coalesce(p_email, '')));
  v_ant public.dispo_mails%rowtype;
  v_hay boolean;
  v_id uuid;
begin
  if current_user <> 'service_role' and not coalesce(public.es_admin(), false) then
    raise exception 'Sin permiso para anotar recordatorios' using errcode = '42501';
  end if;
  if p_conv is null or p_persona is null or coalesce(btrim(p_tanda), '') = '' or coalesce(p_tipo, '') not in ('recordatorio', 'automatico') then
    raise exception 'Faltan datos del recordatorio' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dispo_reclamar|' || p_conv::text, 0));
  select * into v_ant from public.dispo_mails where conv_id = p_conv and persona_id = p_persona and tanda = p_tanda;
  v_hay := found;
  if v_hay and v_ant.estado is distinct from 'fallo' then
    return jsonb_build_object('id', null, 'motivo', 'ya');
  end if;
  if exists (select 1 from public.dispo_mails m
      where m.conv_id = p_conv and m.fecha >= now() - interval '20 hours' and m.estado is distinct from 'fallo'
        and (m.persona_id = p_persona or (v_mail <> '' and lower(btrim(m.email)) = v_mail))
        and not (coalesce(p_forzar, false) and m.id = any(coalesce(p_vistos, '{}')))) then
    return jsonb_build_object('id', null, 'motivo', 'reciente');
  end if;
  if v_hay then
    update public.dispo_mails set estado = 'enviando', detalle = null, fecha = now() where id = v_ant.id returning id into v_id;
  else
    insert into public.dispo_mails (conv_id, persona_id, email, tipo, tanda, estado, enviado_por, fecha)
    values (p_conv, p_persona, nullif(btrim(coalesce(p_email, '')), ''), p_tipo, p_tanda, 'enviando', p_por, now())
    on conflict (conv_id, persona_id, tanda) do nothing returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id, 'motivo', case when v_id is null then 'ya' end);
end $$;
revoke all on function public.dispo_reclamar(uuid, uuid, text, text, text, text, boolean, uuid[]) from public, anon;
grant execute on function public.dispo_reclamar(uuid, uuid, text, text, text, text, boolean, uuid[]) to authenticated, service_role;

notify pgrst, 'reload schema';

-- ── CÓMO QUEDÓ ── (los seis, true)
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'dispo_mails')       as guarda_los_mails,
  exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'dispo_mails_tanda_uq')                 as nadie_recibe_dos_veces,
  (select c.relrowsecurity from pg_class c where c.oid = 'public.dispo_mails'::regclass)                               as con_reglas,
  has_table_privilege('authenticated', 'public.dispo_mails', 'insert')
    and has_column_privilege('authenticated', 'public.dispo_mails', 'estado', 'update')
    and not has_column_privilege('authenticated', 'public.dispo_mails', 'tipo', 'update')                              as el_panel_anota,
  not has_table_privilege('anon', 'public.dispo_mails', 'select')                                                      as sin_usuario_no_se_ve,
  has_function_privilege('authenticated', 'public.dispo_reclamar(uuid,uuid,text,text,text,text,boolean,uuid[])', 'execute')
    and not has_function_privilege('anon', 'public.dispo_reclamar(uuid,uuid,text,text,text,text,boolean,uuid[])', 'execute') as reclama_de_a_uno;
