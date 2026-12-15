-- ============================================================
--  CÓDIGO POR MAIL PARA ENTRAR AL PANEL (15-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr (no cambia el modo si ya estaba).
--
--  Thomas: «tengo miedo de que se roben usuarios, contraseñas… ¿doble verificación para ingresar?».
--  Después de la clave, si el aparato es nuevo para ese usuario, el panel pide un código de 6 números
--  que llega a su casilla. El aparato queda verificado 30 días. Lo maneja api/_lib/ingreso.js.
--
--    · ingreso_ajustes: una sola fila con el modo: 'apagado', 'prueba' (sólo a quien entra con
--      ?probar-codigo en la dirección) o 'todos'. Arranca en 'prueba'.
--    · ingreso_aparatos: los aparatos verificados de cada usuario (la huella, no el secreto).
--    · ingreso_codigos: los códigos pedidos (la huella del código, no el código).
--  Las tres las lee y las escribe sólo el servidor: desde el panel o sin usuario, nada.
--
--  Para prenderlo para todos:   update public.ingreso_ajustes set modo = 'todos'   where id = 1;
--  Para apagarlo:               update public.ingreso_ajustes set modo = 'apagado' where id = 1;
--  Si alguien perdió o le robaron un aparato (lo saca de los verificados):
--    delete from public.ingreso_aparatos where user_id = (select id from auth.users where email = 'SU MAIL');
-- ============================================================

create table if not exists public.ingreso_ajustes (
  id   int  primary key default 1 check (id = 1),
  modo text not null default 'prueba' check (modo in ('apagado', 'prueba', 'todos'))
);
insert into public.ingreso_ajustes (id, modo) values (1, 'prueba') on conflict (id) do nothing;

create table if not exists public.ingreso_aparatos (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  huella     text not null,
  verificado timestamptz not null default now(),
  vence      timestamptz not null,
  navegador  text,
  ip         text,
  unique (user_id, huella)
);

create table if not exists public.ingreso_codigos (
  id       uuid primary key,
  user_id  uuid not null,
  huella   text not null,
  codigo   text not null,
  creado   timestamptz not null default now(),
  vence    timestamptz not null,
  intentos int  not null default 0,
  usado    boolean not null default false
);
create index if not exists ingreso_codigos_user_idx on public.ingreso_codigos (user_id, creado desc);

alter table public.ingreso_ajustes  enable row level security;
alter table public.ingreso_aparatos enable row level security;
alter table public.ingreso_codigos  enable row level security;
revoke all on public.ingreso_ajustes, public.ingreso_aparatos, public.ingreso_codigos from public, anon, authenticated;

-- Los códigos viejos no sirven para nada: se van.
delete from public.ingreso_codigos where creado < now() - interval '7 days';

-- ── CÓMO QUEDÓ ── tiene que dar: tablas 3 · modo prueba (o el que ya tenía) · desde_el_panel false · sin_usuario false.
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('ingreso_ajustes', 'ingreso_aparatos', 'ingreso_codigos')) as tablas,
  (select modo from public.ingreso_ajustes where id = 1) as modo,
  has_table_privilege('authenticated', 'public.ingreso_aparatos', 'select') as desde_el_panel,
  has_table_privilege('anon', 'public.ingreso_codigos', 'select') as sin_usuario;
