-- ============================================================
--  BACK-UPS EN AUTOMÁTICO (11-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr.
--
--  Mercedes: «tenemos un pedido de 50, los cargamos y cargamos otros 100 de back para los que no
--  confirmen, y que vaya en automático: resolvemos un súper embudo, que es ir sumando a mano a
--  medida que nos faltan confirmaciones».
--  Lo nuevo (dos tablas vacías; no cambia nada de lo que ya hay):
--    · backups_auto: en qué puestos está prendido el automático (arranca apagado en todos).
--    · backups_cola: el mail de confirmación de cada back-up, ya armado por el panel, guardado para
--      que el servidor lo mande en el momento en que a esa persona le toca subir al cupo.
--  Las lee y las escribe sólo el panel (admin); sin usuario, nada. El servidor entra con su clave.
-- ============================================================

create table if not exists public.backups_auto (
  puesto_id uuid primary key,
  conv_id uuid not null,
  activo boolean not null default false,
  avisar_baja boolean not null default true,     -- mail «Tu lugar fue reasignado» a quien baja
  activado_por text,
  updated_at timestamptz not null default now(),
  ultima_pasada timestamptz,                     -- la última vez que el servidor lo miró
  ultimo_resultado jsonb                         -- qué hizo la última vez que movió a alguien
);
create index if not exists backups_auto_conv_idx on public.backups_auto (conv_id);
alter table public.backups_auto enable row level security;
drop policy if exists backups_auto_admin on public.backups_auto;
create policy backups_auto_admin on public.backups_auto for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
revoke all on public.backups_auto from public, anon;
grant select, insert, update, delete on public.backups_auto to authenticated;

create table if not exists public.backups_cola (
  postulacion_id uuid primary key,
  conv_id uuid not null,
  puesto_id uuid not null,
  email text not null,
  de text not null,                              -- la casilla desde la que sale
  asunto text not null,
  html text not null,
  texto text not null,
  cc jsonb not null default '[]'::jsonb,
  adjuntos jsonb not null default '[]'::jsonb,   -- la imagen de referencia del puesto (sólo el link)
  preparado_por text,
  preparado_at timestamptz not null default now(),
  enviado_at timestamptz,                        -- cuándo lo mandó el servidor (vacío: todavía espera)
  error text
);
create index if not exists backups_cola_puesto_idx on public.backups_cola (puesto_id);
create index if not exists backups_cola_conv_idx on public.backups_cola (conv_id);
alter table public.backups_cola enable row level security;
drop policy if exists backups_cola_admin on public.backups_cola;
create policy backups_cola_admin on public.backups_cola for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
revoke all on public.backups_cola from public, anon;
grant select, insert, update, delete on public.backups_cola to authenticated;

-- ── CÓMO QUEDÓ ── (los cuatro, true)
select
  to_regclass('public.backups_auto') is not null                                as guarda_los_puestos_en_automatico,
  to_regclass('public.backups_cola') is not null                                as guarda_los_mails_preparados,
  has_table_privilege('authenticated', 'public.backups_cola', 'insert')         as el_panel_los_guarda,
  not has_table_privilege('anon', 'public.backups_cola', 'select')
    and not has_table_privilege('anon', 'public.backups_auto', 'select')        as sin_usuario_no_se_ve;

-- ── PARA VOLVER ATRÁS ──
-- drop table if exists public.backups_cola;
-- drop table if exists public.backups_auto;
