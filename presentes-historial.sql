-- ── HISTORIAL DE LOS PRESENTES (20-dic-2026) ──
-- Mercedes, después de que en Boca aparecieran nueve presentes de Acomodadores sin la marca: «estaría bueno que nos
-- quede visible el historial de quién marca, modifica o elimina un presente, con usuario, fecha y hora».
-- Desde que se corre esto, la base anota sola cada cambio de un presente (ponerlo, sacarlo, pasarlo a «faltó», o sacar a
-- la persona del evento), venga de la app de supervisores o del panel: a quién, en qué turno o día, cómo estaba, cómo
-- quedó, quién lo hizo (su nombre en la app o su usuario del panel), desde dónde y a qué hora. No depende de que el
-- panel o la app avisen: lo escribe la base al guardar.
-- Se ve en el panel: el evento › Pasar lista › «Historial».
-- Lo de antes de correrlo no se puede reconstruir. No cambia nada de lo ya cargado. Se puede correr más de una vez.
-- Si anotar fallara por lo que sea, el presente se guarda igual (el historial nunca frena una marca).
-- Volver atrás:  drop trigger presentes_historial on public.postulaciones;

create table if not exists public.presentes_historial (
  id          bigint generated always as identity primary key,
  fecha       timestamptz not null default clock_timestamp(),
  post_id     uuid not null,     -- la postulación (sin referencia: si se saca a la persona del evento, el historial queda)
  conv_id     uuid,
  persona_id  uuid,
  puesto_id   uuid,
  nombre      text,
  turno       text not null,     -- el turno o el día (la clave de postulaciones.presentes)
  antes       text,              -- presente | ausente | vacío (sin marca)
  despues     text,
  cuenta      uuid,              -- la cuenta que lo hizo
  quien       text,              -- su nombre en ese momento
  desde       text,              -- app | panel | servidor
  detalle     text
);
create index if not exists presentes_historial_conv on public.presentes_historial (conv_id, fecha desc);
create index if not exists presentes_historial_post on public.presentes_historial (post_id, fecha desc);

-- Sólo lo lee el panel; nadie lo escribe ni lo borra desde afuera (lo escribe la base).
alter table public.presentes_historial enable row level security;
drop policy if exists presentes_historial_leer on public.presentes_historial;
create policy presentes_historial_leer on public.presentes_historial
  for select to authenticated using (public.es_admin());
revoke all on public.presentes_historial from anon, public;
revoke insert, update, delete, truncate on public.presentes_historial from authenticated;
grant select on public.presentes_historial to authenticated;

create or replace function public.presentes_historial_anotar()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_antes  jsonb;
  v_desp   jsonb;
  v_fila   public.postulaciones;
  v_uid    uuid;
  v_perfil jsonb;
  v_quien  text;
  v_desde  text;
begin
  begin
    if tg_op = 'DELETE' then v_fila := old; v_antes := old.presentes; v_desp := '{}'::jsonb;
    elsif tg_op = 'INSERT' then v_fila := new; v_antes := '{}'::jsonb; v_desp := new.presentes;
    else v_fila := new; v_antes := old.presentes; v_desp := new.presentes;
    end if;
    if v_antes is null or jsonb_typeof(v_antes) <> 'object' then v_antes := '{}'::jsonb; end if;
    if v_desp  is null or jsonb_typeof(v_desp)  <> 'object' then v_desp  := '{}'::jsonb; end if;
    if v_antes = v_desp then return null; end if;

    -- Quién: la cuenta que hace el pedido. En una cuenta compartida de la app, el nombre que puso al entrar.
    v_uid := auth.uid();
    if v_uid is null then
      v_desde := 'servidor'; v_quien := 'Proceso automático';
    else
      select to_jsonb(up) into v_perfil from public.user_profiles up where up.id = v_uid;
      v_desde := case when coalesce(v_perfil ->> 'rol', '') in ('supervisor', 'gerencia') then 'app' else 'panel' end;
      if v_perfil ->> 'zona' is not null then
        begin v_quien := public.supervisor_del_dia(v_uid, v_fila.conv_id); exception when others then v_quien := null; end;
      end if;
      if coalesce(btrim(v_quien), '') = '' then v_quien := nullif(btrim(coalesce(v_perfil ->> 'nombre', '')), ''); end if;
      if v_quien is null then v_quien := nullif(btrim(coalesce(v_perfil ->> 'email', '')), ''); end if;
      if v_quien is null then
        begin select u.email into v_quien from auth.users u where u.id = v_uid; exception when others then v_quien := null; end;
      end if;
      v_quien := coalesce(v_quien, 'Cuenta sin nombre');
    end if;

    insert into public.presentes_historial (post_id, conv_id, persona_id, puesto_id, nombre, turno, antes, despues, cuenta, quien, desde, detalle)
    select v_fila.id, v_fila.conv_id, v_fila.persona_id, v_fila.puesto_id, v_fila.nombre, t.k,
           v_antes ->> t.k, v_desp ->> t.k, v_uid, v_quien, v_desde,
           case when tg_op = 'DELETE' then 'Se sacó a la persona del evento' end
      from (select jsonb_object_keys(v_antes) as k union select jsonb_object_keys(v_desp)) t
     where (v_antes ->> t.k) is distinct from (v_desp ->> t.k);
  exception when others then
    null;   -- anotar nunca frena que se guarde el presente
  end;
  return null;
end;
$$;
revoke all on function public.presentes_historial_anotar() from public, anon, authenticated;

drop trigger if exists presentes_historial on public.postulaciones;
create trigger presentes_historial
  after insert or delete or update of presentes on public.postulaciones
  for each row execute function public.presentes_historial_anotar();

-- Que el panel vea la tabla nueva enseguida.
notify pgrst, 'reload schema';

-- ── CÓMO QUEDÓ ── (tienen que dar true las tres)
select to_regclass('public.presentes_historial') is not null                                                            as esta_la_tabla,
       exists (select 1 from pg_trigger where tgname = 'presentes_historial' and not tgisinternal)                      as la_base_anota_sola,
       (select relrowsecurity from pg_class where oid = 'public.presentes_historial'::regclass)                          as solo_lo_lee_el_panel;
