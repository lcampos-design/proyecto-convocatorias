-- ── DOCUMENTOS PARA FIRMAR, EN LEGAJOS › CORPORATIVO (29-dic-2026) ──
-- Supabase → SQL Editor → pegar todo → Run. Se puede correr más de una vez. No toca nada de lo que ya hay.
-- Necesita corporativo.sql (corrido el 22-dic).
--
-- Thomas: «necesito subir estas dos cosas… para que las firme, en corporativo» (un alta y un contrato, en PDF). Desde el
-- legajo de alguien del Corporativo, RR. HH. sube uno o varios PDF y le manda por mail un link a /documento: ahí los
-- lee, pone su nombre, dibuja la firma y los firma todos juntos. Su navegador arma cada PDF firmado (la firma al pie de
-- cada hoja y una hoja final con la constancia) y lo guarda acá. En el legajo se ve cómo va cada envío.
--
-- Tres tablas, cerradas: nadie las lee desde el sitio.
--   corporativo_firmas:        cada envío (a quién, a qué mail, cómo va, la firma).
--   corporativo_firmas_docs:   los PDF de cada envío, el original y el firmado, con la huella SHA-256 del original.
--   corporativo_firmas_links:  la huella de cada link que se mandó. El link no se guarda: con la huella se lo reconoce.
-- Las funciones del panel atienden sólo a «Todo el panel» (corporativo_puede, de corporativo.sql); las de la página,
-- sólo a quien trae un link válido, y nada más que lo de ese envío. Acá no va ningún nombre ni ningún mail.

create table if not exists public.corporativo_firmas (
  id          uuid primary key default gen_random_uuid(),
  persona     uuid references public.corporativo(id) on delete set null,   -- si se la saca de la lista, lo firmado queda
  nombre      text not null,                                               -- como estaba en la lista al mandarlo
  email       text not null,
  estado      text not null default 'enviado' check (estado in ('enviado', 'visto', 'firmado', 'anulado')),
  creado_por  uuid,
  eventos     jsonb not null default '[]'::jsonb,                          -- creado, enviado, reenviado, visto, firmado, anulado
  mails       int not null default 0, mail_at timestamptz, mail_error text,      -- los mails que salieron con el link
  visto_at    timestamptz, firmado_at timestamptz, anulado_at timestamptz,
  aclaracion  text, firma_png text, firma_ip text, firma_ua text,              -- lo que puso al firmar
  created_at  timestamptz not null default now()
);
create table if not exists public.corporativo_firmas_docs (
  id          uuid primary key default gen_random_uuid(),
  firma       uuid not null references public.corporativo_firmas(id) on delete cascade,
  orden       int not null,
  titulo      text not null,
  archivo     text,                                                        -- el nombre del archivo que se subió
  pdf         bytea not null, bytes int not null,
  huella      text not null,                                               -- SHA-256 del original
  firmado     bytea, firmado_at timestamptz,                               -- el PDF firmado (lo arma la página)
  unique (firma, orden)
);
create table if not exists public.corporativo_firmas_links (
  huella      text primary key,
  firma       uuid not null references public.corporativo_firmas(id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists corporativo_firmas_persona_idx on public.corporativo_firmas (persona, created_at desc);
create index if not exists corporativo_firmas_links_firma_idx on public.corporativo_firmas_links (firma);
alter table public.corporativo_firmas enable row level security; alter table public.corporativo_firmas_docs enable row level security;
alter table public.corporativo_firmas_links enable row level security;
revoke all on public.corporativo_firmas, public.corporativo_firmas_docs, public.corporativo_firmas_links from anon, authenticated;

-- ── DE USO INTERNO ──
-- La huella de un link; el envío de un link (o null); un link nuevo; la IP y el navegador de quien llama.
create or replace function public.corpfirma_huella(p text)
returns text language sql immutable set search_path = public as $$ select encode(sha256(convert_to(coalesce(p, ''), 'UTF8')), 'hex') $$;
create or replace function public.corpfirma_de(p_token text)
returns uuid language sql stable security definer set search_path = public as $$
  select l.firma from corporativo_firmas_links l
   where length(btrim(coalesce(p_token, ''))) between 40 and 128 and l.huella = corpfirma_huella(btrim(p_token));
$$;
create or replace function public.corpfirma_link_nuevo(p_firma uuid)
returns text language plpgsql security definer set search_path = public as $$
declare v text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin insert into corporativo_firmas_links (huella, firma) values (corpfirma_huella(v), p_firma); return v; end $$;
create or replace function public.corpfirma_quien()
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('ip', nullif(btrim(split_part(coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ''), ',', 1)), ''),
                            'ua', left(nullif(nullif(current_setting('request.headers', true), '')::json ->> 'user-agent', ''), 300));
$$;
-- Un PDF que llega en base64 (con o sin «data:…,»): null si no se puede leer o no empieza como un PDF.
create or replace function public.corpfirma_pdf_de(p text)
returns bytea language plpgsql immutable set search_path = public as $$
declare v bytea;
begin
  v := decode(regexp_replace(coalesce(p, ''), '^data:[^,]*,', ''), 'base64');
  if v is null or length(v) < 8 or substring(v from 1 for 5) <> '\x255044462d'::bytea then return null; end if;   -- «%PDF-»
  return v;
exception when others then return null;
end $$;
-- Los PDF de un envío, para la lista (sin el contenido).
create or replace function public.corpfirma_docs(p_firma uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'titulo', d.titulo, 'archivo', d.archivo, 'bytes', d.bytes, 'huella', d.huella,
                                               'firmado', d.firmado is not null, 'firmado_at', d.firmado_at) order by d.orden), '[]'::jsonb)
    from corporativo_firmas_docs d where d.firma = p_firma;
$$;

-- ── EL PANEL ──
-- 1) Crear un envío: { persona, email, docs: [ { titulo, archivo, pdf (base64) } ] }. Hasta 10 PDF, 10 MB cada uno y 20
--    MB entre todos. Devuelve el link (el token) para mandarlo; el panel avisa después si el mail salió (corporativo_firma_mandado).
create or replace function public.corporativo_firma_crear(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c corporativo; v_mail text := lower(btrim(coalesce(p ->> 'email', ''))); v_id uuid; x jsonb; v_pdf bytea; v_tit text;
  n int := 0; v_total bigint := 0;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  if coalesce(p ->> 'persona', '') !~ '^[0-9a-fA-F-]{36}$' then return jsonb_build_object('ok', false, 'error', 'Falta la persona'); end if;
  select * into c from corporativo where id = (p ->> 'persona')::uuid;
  if not found then return jsonb_build_object('ok', false, 'error', 'Ya no está en la lista'); end if;
  if v_mail !~ '^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$' then return jsonb_build_object('ok', false, 'error', 'El mail está mal escrito'); end if;
  if jsonb_typeof(p -> 'docs') is distinct from 'array' then return jsonb_build_object('ok', false, 'error', 'Falta el PDF'); end if;
  if jsonb_array_length(p -> 'docs') not between 1 and 10 then
    return jsonb_build_object('ok', false, 'error', case when jsonb_array_length(p -> 'docs') = 0 then 'Falta el PDF' else 'Hasta 10 PDF por envío' end);
  end if;
  insert into corporativo_firmas (persona, nombre, email, creado_por, eventos) values (c.id, c.nombre, v_mail, auth.uid(),
    jsonb_build_array(jsonb_build_object('tipo', 'creado', 'fecha', clock_timestamp()))) returning id into v_id;
  for x in select * from jsonb_array_elements(p -> 'docs') loop
    n := n + 1;
    v_tit := left(btrim(regexp_replace(coalesce(x ->> 'titulo', ''), '\s+', ' ', 'g')), 150);
    if v_tit = '' then raise exception using errcode = 'P0001', message = 'Falta el título del PDF ' || n; end if;
    v_pdf := corpfirma_pdf_de(x ->> 'pdf');
    if v_pdf is null then raise exception using errcode = 'P0001', message = '«' || v_tit || '» no es un PDF o no se pudo leer'; end if;
    if length(v_pdf) > 10485760 then raise exception using errcode = 'P0001', message = '«' || v_tit || '» pesa más de 10 MB'; end if;
    v_total := v_total + length(v_pdf);
    if v_total > 20971520 then raise exception using errcode = 'P0001', message = 'Entre todos los PDF pesan más de 20 MB'; end if;
    insert into corporativo_firmas_docs (firma, orden, titulo, archivo, pdf, bytes, huella)
      values (v_id, n, v_tit, nullif(left(btrim(coalesce(x ->> 'archivo', '')), 200), ''), v_pdf, length(v_pdf), encode(sha256(v_pdf), 'hex'));
  end loop;
  return jsonb_build_object('ok', true, 'id', v_id, 'token', corpfirma_link_nuevo(v_id));
exception when sqlstate 'P0001' then return jsonb_build_object('ok', false, 'error', sqlerrm);   -- no queda nada a medias
end $$;

-- 2) Los envíos de una persona, del último al primero. hay: para que el panel sepa que este SQL está corrido.
create or replace function public.corporativo_firma_lista(p_persona uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  return jsonb_build_object('ok', true, 'hay', true, 'envios', (
    select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'email', f.email, 'estado', f.estado, 'created_at', f.created_at, 'mails', f.mails,
             'mail_at', f.mail_at, 'mail_error', f.mail_error, 'visto_at', f.visto_at, 'firmado_at', f.firmado_at, 'aclaracion', f.aclaracion,
             'anulado_at', f.anulado_at, 'docs', corpfirma_docs(f.id)) order by f.created_at desc), '[]'::jsonb)
      from corporativo_firmas f where f.persona = p_persona));
end $$;

-- 3) Un PDF, el original o el firmado, para verlo desde el panel.
create or replace function public.corporativo_firma_pdf(p_doc uuid, p_firmado boolean default false)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare d corporativo_firmas_docs;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  select * into d from corporativo_firmas_docs where id = p_doc;
  if not found then return jsonb_build_object('ok', false, 'error', 'Ese PDF ya no está'); end if;
  if coalesce(p_firmado, false) and d.firmado is null then return jsonb_build_object('ok', false, 'error', 'Todavía no está el PDF firmado'); end if;
  return jsonb_build_object('ok', true, 'titulo', d.titulo, 'archivo', d.archivo,
    'pdf', translate(encode(case when coalesce(p_firmado, false) then d.firmado else d.pdf end, 'base64'), E'\n\r', ''));
end $$;

-- 4) Un link nuevo para el mismo envío (reenviar o copiar). Los de antes siguen sirviendo hasta que se firma o se anula.
create or replace function public.corporativo_firma_link(p_firma uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f corporativo_firmas;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  select * into f from corporativo_firmas where id = p_firma;
  if not found then return jsonb_build_object('ok', false, 'error', 'Ese envío ya no está'); end if;
  if f.estado = 'firmado' then return jsonb_build_object('ok', false, 'error', 'Ya está firmado'); end if;
  if f.estado = 'anulado' then return jsonb_build_object('ok', false, 'error', 'Está anulado'); end if;
  return jsonb_build_object('ok', true, 'token', corpfirma_link_nuevo(f.id));
end $$;

-- 5) Cómo salió el mail. Con otro mail (se corrigió al reenviar), queda ese.
create or replace function public.corporativo_firma_mandado(p_firma uuid, p_ok boolean, p_email text default null, p_error text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f corporativo_firmas; v_mail text := lower(btrim(coalesce(p_email, '')));
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  select * into f from corporativo_firmas where id = p_firma for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Ese envío ya no está'); end if;
  if v_mail !~ '^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$' then v_mail := f.email; end if;
  if coalesce(p_ok, false) then
    update corporativo_firmas set mails = mails + 1, mail_at = clock_timestamp(), mail_error = null, email = v_mail,
           eventos = eventos || jsonb_build_object('tipo', case when f.mails = 0 then 'enviado' else 'reenviado' end, 'fecha', clock_timestamp(), 'email', v_mail)
     where id = f.id;
  else update corporativo_firmas set mail_error = coalesce(nullif(left(btrim(coalesce(p_error, '')), 300), ''), 'No salió') where id = f.id;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- 6) Anular un envío sin firmar: el link deja de abrir.
create or replace function public.corporativo_firma_anular(p_firma uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f corporativo_firmas;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  select * into f from corporativo_firmas where id = p_firma for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Ese envío ya no está'); end if;
  if f.estado = 'firmado' then return jsonb_build_object('ok', false, 'error', 'Ya está firmado: no se puede anular'); end if;
  update corporativo_firmas set estado = 'anulado', anulado_at = clock_timestamp(),
         eventos = eventos || jsonb_build_object('tipo', 'anulado', 'fecha', clock_timestamp()) where id = f.id and f.estado <> 'anulado';
  return jsonb_build_object('ok', true);
end $$;

-- ── LA PÁGINA (/documento?t=…) ──
-- 7) Lo que ve: sin un link válido, nada. Anulado: sólo eso. La primera vez que lo abre queda «visto».
create or replace function public.documento_ver(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f corporativo_firmas; v_id uuid := corpfirma_de(p_token); q jsonb;
begin
  if v_id is null then return null; end if;
  select * into f from corporativo_firmas where id = v_id for update;
  if f.estado = 'anulado' then return jsonb_build_object('estado', 'anulado'); end if;
  if f.estado = 'enviado' then
    q := corpfirma_quien();
    update corporativo_firmas set estado = 'visto', visto_at = clock_timestamp(),
           eventos = eventos || jsonb_build_object('tipo', 'visto', 'fecha', clock_timestamp(), 'ip', q ->> 'ip', 'ua', q ->> 'ua')
     where id = f.id returning * into f;
  end if;
  return jsonb_build_object('estado', f.estado, 'nombre', f.nombre, 'email', f.email, 'docs', corpfirma_docs(f.id))
    || case when f.estado = 'firmado' then jsonb_build_object('firmado_at', f.firmado_at, 'aclaracion', f.aclaracion, 'ip', f.firma_ip, 'eventos', f.eventos,
         'firma_png', case when exists (select 1 from corporativo_firmas_docs d where d.firma = f.id and d.firmado is null) then f.firma_png end)
       else '{}'::jsonb end;
end $$;

-- 8) Un PDF del envío: el original o, ya firmado, el firmado.
create or replace function public.documento_pdf(p_token text, p_doc uuid, p_firmado boolean default false)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_id uuid := corpfirma_de(p_token); v_estado text; d corporativo_firmas_docs;
begin
  select estado into v_estado from corporativo_firmas where id = v_id;
  if v_id is null or v_estado = 'anulado' then return null; end if;
  select * into d from corporativo_firmas_docs where id = p_doc and firma = v_id;
  if not found or (coalesce(p_firmado, false) and d.firmado is null) then return null; end if;
  return jsonb_build_object('titulo', d.titulo, 'pdf', translate(encode(case when coalesce(p_firmado, false) then d.firmado else d.pdf end, 'base64'), E'\n\r', ''));
end $$;

-- 9) Firmar: una sola vez, con el nombre, la firma y la huella de cada PDF que vio (tienen que ser los del envío).
create or replace function public.documento_firmar(p_token text, p_aclaracion text, p_firma_png text, p_huellas jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  f corporativo_firmas; v_id uuid := corpfirma_de(p_token); q jsonb; v_ahora timestamptz;
  v_acl text := left(btrim(regexp_replace(coalesce(p_aclaracion, ''), '\s+', ' ', 'g')), 120);
begin
  if v_id is null then return jsonb_build_object('ok', false, 'motivo', 'no_encontrado'); end if;
  select * into f from corporativo_firmas where id = v_id for update;
  if f.estado = 'anulado' then return jsonb_build_object('ok', false, 'motivo', 'anulado'); end if;
  if f.estado = 'firmado' then return jsonb_build_object('ok', false, 'motivo', 'ya_firmado', 'firmado_at', f.firmado_at); end if;
  if length(v_acl) < 3 then return jsonb_build_object('ok', false, 'motivo', 'aclaracion'); end if;
  if coalesce(p_firma_png, '') !~ '^data:image/png;base64,[A-Za-z0-9+/=]+$' or length(p_firma_png) > 600000 then return jsonb_build_object('ok', false, 'motivo', 'firma'); end if;
  if jsonb_typeof(p_huellas) is distinct from 'array' then return jsonb_build_object('ok', false, 'motivo', 'documentos'); end if;
  if jsonb_array_length(p_huellas) <> (select count(*) from corporativo_firmas_docs d where d.firma = f.id)
     or exists (select 1 from corporativo_firmas_docs d where d.firma = f.id
                 and not exists (select 1 from jsonb_array_elements(p_huellas) h where h ->> 'id' = d.id::text and h ->> 'huella' = d.huella)) then
    return jsonb_build_object('ok', false, 'motivo', 'documentos');
  end if;
  q := corpfirma_quien(); v_ahora := clock_timestamp();
  update corporativo_firmas set estado = 'firmado', firmado_at = v_ahora, aclaracion = v_acl, firma_png = p_firma_png,
         firma_ip = q ->> 'ip', firma_ua = q ->> 'ua',
         eventos = eventos || jsonb_build_object('tipo', 'firmado', 'fecha', v_ahora, 'ip', q ->> 'ip', 'ua', q ->> 'ua', 'aclaracion', v_acl)
   where id = f.id returning * into f;
  return jsonb_build_object('ok', true, 'firmado_at', f.firmado_at, 'ip', f.firma_ip, 'nombre', f.nombre, 'email', f.email,
                            'aclaracion', f.aclaracion, 'eventos', f.eventos);
end $$;

-- 10) Guardar cada PDF firmado (lo arma la página): sólo después de firmar y una sola vez por PDF.
create or replace function public.documento_guardar(p_token text, p_doc uuid, p_pdf text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid := corpfirma_de(p_token); v_estado text; d corporativo_firmas_docs; v_pdf bytea;
begin
  select estado into v_estado from corporativo_firmas where id = v_id;
  if v_id is null then return jsonb_build_object('ok', false, 'motivo', 'no_encontrado'); end if;
  if v_estado <> 'firmado' then return jsonb_build_object('ok', false, 'motivo', 'sin_firmar'); end if;
  select * into d from corporativo_firmas_docs where id = p_doc and firma = v_id for update;
  if not found then return jsonb_build_object('ok', false, 'motivo', 'no_encontrado'); end if;
  if d.firmado is not null then return jsonb_build_object('ok', true, 'motivo', 'ya_guardado'); end if;
  v_pdf := corpfirma_pdf_de(p_pdf);
  if v_pdf is null or length(v_pdf) > 31457280 then return jsonb_build_object('ok', false, 'motivo', 'pdf'); end if;
  update corporativo_firmas_docs set firmado = v_pdf, firmado_at = clock_timestamp() where id = d.id;
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.corpfirma_huella(text), public.corpfirma_de(text), public.corpfirma_link_nuevo(uuid), public.corpfirma_quien(),
  public.corpfirma_pdf_de(text), public.corpfirma_docs(uuid) from public, anon, authenticated;
revoke execute on function public.corporativo_firma_crear(jsonb), public.corporativo_firma_lista(uuid), public.corporativo_firma_pdf(uuid, boolean),
  public.corporativo_firma_link(uuid), public.corporativo_firma_mandado(uuid, boolean, text, text), public.corporativo_firma_anular(uuid) from public, anon;
grant execute on function public.corporativo_firma_crear(jsonb), public.corporativo_firma_lista(uuid), public.corporativo_firma_pdf(uuid, boolean),
  public.corporativo_firma_link(uuid), public.corporativo_firma_mandado(uuid, boolean, text, text), public.corporativo_firma_anular(uuid) to authenticated;
revoke execute on function public.documento_ver(text), public.documento_pdf(text, uuid, boolean), public.documento_firmar(text, text, text, jsonb),
  public.documento_guardar(text, uuid, text) from public;
grant execute on function public.documento_ver(text), public.documento_pdf(text, uuid, boolean), public.documento_firmar(text, text, text, jsonb),
  public.documento_guardar(text, uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ── CÓMO QUEDÓ ── tienen que dar todos true
select
  (select count(*) = 3 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
     and c.relname in ('corporativo_firmas', 'corporativo_firmas_docs', 'corporativo_firmas_links')) as tablas_con_rls,
  not exists (select 1 from unnest(array['anon', 'authenticated']) r, unnest(array['public.corporativo_firmas', 'public.corporativo_firmas_docs', 'public.corporativo_firmas_links']) t,
                unnest(array['select', 'insert', 'update', 'delete']) a where has_table_privilege(r, t, a)) as tablas_cerradas,
  (select count(*) = 6 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.proname in
     ('corporativo_firma_crear', 'corporativo_firma_lista', 'corporativo_firma_pdf', 'corporativo_firma_link', 'corporativo_firma_mandado', 'corporativo_firma_anular')) as funciones_del_panel,
  (select count(*) = 4 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.proname in
     ('documento_ver', 'documento_pdf', 'documento_firmar', 'documento_guardar')) as funciones_de_la_pagina,
  (not has_function_privilege('anon', 'public.corporativo_firma_crear(jsonb)', 'execute') and not has_function_privilege('anon', 'public.corporativo_firma_pdf(uuid, boolean)', 'execute')
     and not has_function_privilege('anon', 'public.corpfirma_link_nuevo(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.corpfirma_de(text)', 'execute')
     and has_function_privilege('authenticated', 'public.corporativo_firma_crear(jsonb)', 'execute') and has_function_privilege('anon', 'public.documento_ver(text)', 'execute')
     and has_function_privilege('anon', 'public.documento_guardar(text, uuid, text)', 'execute')) as permisos;
