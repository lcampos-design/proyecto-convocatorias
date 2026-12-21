-- ── LOS RECIBOS DE SUELDO, EN EL LEGAJO (21-dic-2026) ──
-- Supabase → SQL Editor → pegar todo → Run. Se puede correr más de una vez. No toca nada de lo que ya hay.
--
-- Thomas: «que dentro de legajos se puedan incorporar los recibos de sueldo de cada uno que están en Drive… que no
-- estén cargados en el disco, que quede todo en Drive, pero que se pueda hacer visible».
--
-- Los PDF siguen en Drive, como los contratos firmados. Acá se guarda sólo el índice: de quién es cada hoja de cada
-- archivo (el CUIL), de qué mes y de qué empresa, con el código del archivo en Drive. Ni el PDF, ni el texto, ni los
-- importes. Lo llena el script de Google (apps-script/planilla-presentes.gs, «leer_recibos»), que abre cada PDF dentro
-- de Drive; la plataforma lo recibe por api/contratos-firmados.js (api/_lib/recibos.js). El legajo lo lee con
-- recibos_de(): la lista de una persona, con «Ver», que abre el archivo en Drive (lo ve quien tiene permiso ahí).
--
-- Tres tablas, las tres cerradas: nadie las lee desde el sitio; sólo el servidor y las funciones de abajo.
--   recibos_carpetas: las carpetas de Drive que se miran (la que está en la propiedad CARPETA_RECIBOS y las de adentro).
--   recibos_archivos: cada PDF, si ya se leyó y cuántas hojas se pudieron identificar.
--   recibos:          una fila por hoja identificada: archivo, hoja, CUIL, mes, empresa.

create table if not exists public.recibos_carpetas (
  id          text primary key,                                              -- el código de la carpeta en Drive
  padre       text references public.recibos_carpetas(id) on delete cascade, -- la que la contiene (sin padre: la de la propiedad)
  nombre      text,
  ruta        text,                                                          -- «Recibos 2026 / 9. Noviembre duplicado 2026 / SBS»
  creada      timestamptz,
  nueva_at    timestamptz,                                                   -- lo último que se creó adentro (para mirar más seguido las de este mes)
  listada_at  timestamptz,                                                   -- cuándo se miró por última vez qué tiene
  falta_at    timestamptz,                                                   -- desde cuándo no aparece en Drive (a los 8 días se borra de acá)
  error       text,
  created_at  timestamptz not null default now()
);
create table if not exists public.recibos_archivos (
  id            text primary key,                                            -- el código del PDF en Drive
  carpeta       text not null references public.recibos_carpetas(id) on delete cascade,
  nombre        text,
  tam           bigint,
  modif         timestamptz,
  creada        timestamptz,                                                 -- cuándo se subió a Drive
  leido_at      timestamptz,
  leido_tam     bigint,                                                      -- con qué tamaño y fecha se leyó: si cambian, se lee de nuevo
  leido_modif   timestamptz,
  hojas         int,
  identificadas int,                                                         -- hojas en las que se encontró un CUIL (y uno solo)
  falta_at      timestamptz,
  error         text,
  intentos      int not null default 0,                                      -- lecturas fallidas seguidas: a la tercera no se pide más
  created_at    timestamptz not null default now()
);
create table if not exists public.recibos (
  archivo       text not null references public.recibos_archivos(id) on delete cascade,
  hoja          int  not null,
  cuil          text not null,
  doc           text not null,                                               -- los 8 dígitos del medio del CUIL: por ahí se busca
  periodo       date,                                                        -- el primer día del mes del recibo
  empresa       text,                                                        -- SBS o LEG, si lo dice el nombre del archivo o de su carpeta
  cuit_empresa  text,                                                        -- el CUIT de la empresa que trae el recibo
  huella        text,                                                        -- para reconocer el mismo recibo guardado dos veces
  primary key (archivo, hoja)
);
create index if not exists recibos_doc_idx              on public.recibos (doc);
create index if not exists recibos_archivos_carpeta_idx on public.recibos_archivos (carpeta);
create index if not exists recibos_archivos_falta_idx   on public.recibos_archivos (creada desc) where leido_at is null;
create index if not exists recibos_carpetas_padre_idx   on public.recibos_carpetas (padre);

alter table public.recibos_carpetas enable row level security;
alter table public.recibos_archivos enable row level security;
alter table public.recibos          enable row level security;
revoke all on public.recibos_carpetas, public.recibos_archivos, public.recibos from anon, authenticated;

-- ── 1) QUÉ TOCA: las carpetas para mirar y los archivos para leer, de a pocos ──
-- raices: las carpetas de la propiedad CARPETA_RECIBOS · forzar: «leer_recibos» a mano (mira ya las carpetas de este
-- mes y vuelve a intentar los archivos que habían fallado) · todo: «leer_recibos_todo» (vuelve a mirar todas las
-- carpetas) · contar: sólo cuánto queda.
-- Cada cuánto se mira una carpeta: la de la propiedad, las de cada año (las que tiene adentro, si son chicas) y las
-- que tienen algo de los últimos 45 días, cada 3 horas; las demás, una vez por semana.
-- Los archivos, primero los que se subieron último.
-- La propiedad manda: una carpeta que se saca de ahí (y no está adentro de otra que sí se mira) deja de verse en los
-- legajos, con todo lo de adentro; si se vuelve a poner dentro de los 8 días, vuelve sin leer nada de nuevo.
-- Para vaciar todo el índice a mano: delete from public.recibos_carpetas;
create or replace function public.recibos_que(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_raices text[] := coalesce(array(select r from jsonb_array_elements_text(coalesce(p -> 'raices', '[]'::jsonb)) r where r ~ '^[A-Za-z0-9_-]{10,80}$'), '{}');
  v_forzar boolean := coalesce((p ->> 'forzar')::boolean, false);
  v_contar boolean := coalesce((p ->> 'contar')::boolean, false);
  v_todo   boolean := coalesce((p ->> 'todo')::boolean, false);
  v_cada   interval := case when coalesce((p ->> 'forzar')::boolean, false) then interval '15 minutes' else interval '3 hours' end;
  v_listar jsonb := '[]'::jsonb;
  v_leer   jsonb := '[]'::jsonb;
  n_carp int; n_arch int; n_rotos int;
begin
  insert into recibos_carpetas (id) select r from unnest(v_raices) r on conflict (id) do nothing;
  -- La carpeta de la propiedad nunca «falta»: si la habían marcado (estaba adentro de otra y la sacaron), se mira de nuevo.
  update recibos_carpetas set falta_at = null, listada_at = null, padre = null where id = any(v_raices) and falta_at is not null;
  -- Lo que hace más de 8 días que no está en Drive se va de acá (con sus recibos).
  delete from recibos_archivos where falta_at < now() - interval '8 days';
  delete from recibos_carpetas where falta_at < now() - interval '8 days';
  if not v_contar then
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'nombre', x.nombre) order by x.k), '[]'::jsonb) into v_listar
    from (
      select c.id, c.nombre,
             row_number() over (order by (c.listada_at is null) desc, (c.id = any(v_raices)) desc, c.creada desc nulls first, c.listada_at nulls first, c.id) as k
        from recibos_carpetas c
       where c.falta_at is null
         and (c.listada_at is null
           or (v_todo and c.listada_at < now() - interval '60 minutes')
           or (c.listada_at < now() - v_cada
               and (c.id = any(v_raices) or c.creada > now() - interval '45 days' or c.nueva_at > now() - interval '45 days'
                 or (c.padre = any(v_raices) and (select count(*) from recibos_archivos z where z.carpeta = c.id and z.falta_at is null) < 100)))
           or c.listada_at < now() - interval '7 days')
       order by k limit 4
    ) x;
    -- Cuando ya no queda ninguna carpeta por mirar: la que no está en la propiedad ni adentro de otra deja de verse,
    -- con lo de adentro. (Recién ahí: si la hubieran puesto adentro de otra que se mira, ya se habría encontrado.)
    if v_listar = '[]'::jsonb then
      with recursive fuera as (
        select c.id from recibos_carpetas c where c.padre is null and c.falta_at is null and c.id <> all(v_raices)
        union all
        select h.id from recibos_carpetas h join fuera f on h.padre = f.id where h.id <> all(v_raices)
      ), marcadas as (
        update recibos_carpetas c set falta_at = coalesce(c.falta_at, now()) from fuera f where c.id = f.id returning 1
      )
      update recibos_archivos a set falta_at = now() from fuera f where a.carpeta = f.id and a.falta_at is null;
      -- La que sí está en la propiedad y colgaba de una que ya no se mira queda suelta (para que no se vaya con ella).
      update recibos_carpetas c set padre = null
       where c.id = any(v_raices) and c.padre is not null
         and exists (select 1 from recibos_carpetas pa where pa.id = c.padre and pa.falta_at is not null);
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'nombre', y.nombre, 'tam', y.tam) order by y.k), '[]'::jsonb) into v_leer
    from (
      select x.*, sum(coalesce(x.tam, 0)) over (order by x.k) as acum
        from (
          select a.id, a.nombre, a.tam, row_number() over (order by a.intentos, a.creada desc nulls last, a.id) as k
            from recibos_archivos a
           where a.falta_at is null
             and (a.leido_at is null or a.leido_tam is distinct from a.tam or a.leido_modif is distinct from a.modif)
             and (a.intentos < 3 or v_forzar)
           order by k limit 60
        ) x
    ) y
    where y.k = 1 or y.acum <= 30000000;
  end if;
  select count(*) into n_carp from recibos_carpetas where listada_at is null and falta_at is null;
  select count(*) into n_arch from recibos_archivos a
   where a.falta_at is null and a.intentos < 3
     and (a.leido_at is null or a.leido_tam is distinct from a.tam or a.leido_modif is distinct from a.modif);
  select count(*) into n_rotos from recibos_archivos a
   where a.falta_at is null and a.intentos >= 3
     and (a.leido_at is null or a.leido_tam is distinct from a.tam or a.leido_modif is distinct from a.modif);
  return jsonb_build_object('ok', true, 'listar', v_listar, 'leer', v_leer, 'quedan', jsonb_build_object('carpetas', n_carp, 'archivos', n_arch, 'rotos', n_rotos));
end $$;

-- ── 2) LO QUE HAY EN UNA CARPETA: sus subcarpetas y sus PDF ──
-- Lo que ya no aparece no se borra en el momento: queda marcado (falta_at) y deja de verse en el legajo. Si vuelve a
-- aparecer (lo movieron de carpeta), sigue como estaba, sin leerlo de nuevo; si no, a los 8 días se borra de acá.
-- parcial: la lista vino cortada (una carpeta enorme): no se marca nada como faltante.
create or replace function public.recibos_carpeta(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id text := p ->> 'id';
  v_nombre text := nullif(left(coalesce(p ->> 'nombre', ''), 200), '');
  v_carpetas jsonb := coalesce(p -> 'carpetas', '[]'::jsonb);
  v_archivos jsonb := coalesce(p -> 'archivos', '[]'::jsonb);
  v_parcial boolean := coalesce((p ->> 'parcial')::boolean, false);
  v_ruta text;
  v_ids_c text[]; v_ids_a text[];
  n_nuevos int := 0; n_fuera int := 0; n_carp_fuera int := 0;
begin
  if v_id is null or not exists (select 1 from recibos_carpetas where id = v_id) then
    return jsonb_build_object('ok', false, 'error', 'No conozco esa carpeta');
  end if;
  if coalesce(p ->> 'error', '') <> '' then
    update recibos_carpetas set error = left(p ->> 'error', 300), listada_at = now() where id = v_id;
    return jsonb_build_object('ok', true, 'con_error', true);
  end if;
  update recibos_carpetas c
     set nombre = coalesce(v_nombre, c.nombre),
         ruta = case when c.padre is null then coalesce(v_nombre, c.nombre)
                     else coalesce((select pa.ruta from recibos_carpetas pa where pa.id = c.padre) || ' / ', '') || coalesce(v_nombre, c.nombre, '') end,
         nueva_at = (select max(z.t) from (
                       select (x ->> 'creada')::timestamptz as t from jsonb_array_elements(v_carpetas) x
                       union all
                       select (x ->> 'creada')::timestamptz from jsonb_array_elements(v_archivos) x) z),
         listada_at = now(), falta_at = null, error = null
   where c.id = v_id
  returning c.ruta into v_ruta;

  v_ids_c := coalesce(array(select x ->> 'id' from jsonb_array_elements(v_carpetas) x where x ->> 'id' ~ '^[A-Za-z0-9_-]{10,80}$' and x ->> 'id' <> v_id), '{}');
  v_ids_a := coalesce(array(select x ->> 'id' from jsonb_array_elements(v_archivos) x where x ->> 'id' ~ '^[A-Za-z0-9_-]{10,80}$'), '{}');

  -- Las subcarpetas: las nuevas quedan para mirar; la que había dejado de aparecer, o cambió de lugar, se mira de nuevo.
  insert into recibos_carpetas (id, padre, nombre, ruta, creada)
  select distinct on (x ->> 'id') x ->> 'id', v_id, left(x ->> 'nombre', 200), coalesce(v_ruta || ' / ', '') || left(coalesce(x ->> 'nombre', ''), 200), (x ->> 'creada')::timestamptz
    from jsonb_array_elements(v_carpetas) x
   where x ->> 'id' ~ '^[A-Za-z0-9_-]{10,80}$' and x ->> 'id' <> v_id
  on conflict (id) do update
     set listada_at = case when recibos_carpetas.falta_at is not null or recibos_carpetas.padre is distinct from excluded.padre then null else recibos_carpetas.listada_at end,
         padre = excluded.padre, nombre = excluded.nombre, ruta = excluded.ruta, creada = excluded.creada, falta_at = null;

  if not v_parcial then
    -- Las subcarpetas que ya no están: ellas, las de adentro y todos sus archivos quedan marcados.
    with recursive fuera as (
      select c.id from recibos_carpetas c where c.padre = v_id and c.falta_at is null and not exists (select 1 from unnest(v_ids_c) u(id) where u.id = c.id)
      union all
      select h.id from recibos_carpetas h join fuera f on h.padre = f.id
    ), marcadas as (
      update recibos_carpetas c set falta_at = coalesce(c.falta_at, now()) from fuera f where c.id = f.id returning c.id
    ), arch as (
      update recibos_archivos a set falta_at = coalesce(a.falta_at, now()) from fuera f where a.carpeta = f.id returning 1
    )
    select (select count(*) from marcadas), (select count(*) from arch) into n_carp_fuera, n_fuera;
  end if;

  -- Los PDF: los nuevos quedan para leer; el que cambió de tamaño o de fecha se lee de nuevo.
  with ins as (
    insert into recibos_archivos (id, carpeta, nombre, tam, modif, creada)
    select distinct on (x ->> 'id') x ->> 'id', v_id, left(x ->> 'nombre', 300), (x ->> 'tam')::bigint, (x ->> 'modif')::timestamptz, (x ->> 'creada')::timestamptz
      from jsonb_array_elements(v_archivos) x
     where x ->> 'id' ~ '^[A-Za-z0-9_-]{10,80}$'
    on conflict (id) do update
       set intentos = case when recibos_archivos.tam is distinct from excluded.tam or recibos_archivos.modif is distinct from excluded.modif then 0 else recibos_archivos.intentos end,
           carpeta = excluded.carpeta, nombre = excluded.nombre, tam = excluded.tam, modif = excluded.modif, creada = excluded.creada, falta_at = null
    returning (xmax = 0) as nuevo
  )
  select count(*) filter (where nuevo) into n_nuevos from ins;

  if not v_parcial then
    with f as (
      update recibos_archivos a set falta_at = now()
       where a.carpeta = v_id and a.falta_at is null and not exists (select 1 from unnest(v_ids_a) u(id) where u.id = a.id) returning 1
    )
    select n_fuera + count(*) into n_fuera from f;
  end if;

  return jsonb_build_object('ok', true, 'archivos', coalesce(array_length(v_ids_a, 1), 0), 'nuevos', n_nuevos, 'faltan', n_fuera, 'carpetas_faltan', n_carp_fuera);
end $$;

-- ── 3) EL NOMBRE Y LA CARPETA DE UNOS ARCHIVOS (para sacar el mes y la empresa del nombre, si el recibo no lo dice) ──
create or replace function public.recibos_info(p_ids text[])
returns table (id text, nombre text, ruta text)
language sql stable security definer set search_path = public as $$
  select a.id, a.nombre, c.ruta from public.recibos_archivos a join public.recibos_carpetas c on c.id = a.carpeta where a.id = any(p_ids);
$$;

-- ── 4) LO LEÍDO: las hojas identificadas de cada archivo (reemplazan a las que hubiera de ese archivo) ──
-- { archivos: [ { id, hojas, filas: [ { h, cuil, periodo: 'AAAA-MM-01', empresa, cuit, huella } ] } | { id, error } ] }
create or replace function public.recibos_guardar(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a jsonb; v_id text; n int; n_arch int := 0; n_filas int := 0; n_fallas int := 0;
begin
  for a in select * from jsonb_array_elements(coalesce(p -> 'archivos', '[]'::jsonb)) loop
    v_id := a ->> 'id';
    if v_id is null or not exists (select 1 from recibos_archivos where id = v_id) then continue; end if;
    if coalesce(a ->> 'error', '') <> '' then
      update recibos_archivos set intentos = intentos + 1, error = left(a ->> 'error', 300) where id = v_id;
      n_fallas := n_fallas + 1;
      continue;
    end if;
    delete from recibos where archivo = v_id;
    insert into recibos (archivo, hoja, cuil, doc, periodo, empresa, cuit_empresa, huella)
    select distinct on ((f ->> 'h')::int) v_id, (f ->> 'h')::int, f ->> 'cuil', substr(f ->> 'cuil', 3, 8), (f ->> 'periodo')::date,
           nullif(f ->> 'empresa', ''), nullif(f ->> 'cuit', ''), nullif(f ->> 'huella', '')
      from jsonb_array_elements(coalesce(a -> 'filas', '[]'::jsonb)) f
     where f ->> 'cuil' ~ '^[0-9]{11}$' and f ->> 'h' ~ '^[0-9]{1,5}$'
     order by (f ->> 'h')::int;
    get diagnostics n = row_count;
    update recibos_archivos
       set leido_at = now(), leido_tam = tam, leido_modif = modif, hojas = nullif(a ->> 'hojas', '')::int, identificadas = n, error = null, intentos = 0
     where id = v_id;
    n_arch := n_arch + 1; n_filas := n_filas + n;
  end loop;
  return jsonb_build_object('ok', true, 'archivos', n_arch, 'filas', n_filas, 'fallas', n_fallas);
end $$;

-- ── 5) PARA EL LEGAJO: los recibos de una persona, del más nuevo al más viejo ──
-- Se busca por el documento (los 8 del medio del CUIL), como el resto de la plataforma. El mismo recibo guardado dos
-- veces (suelto y dentro de un PDF grande) sale una sola vez: el suelto. La empresa: la que dicen la mayoría de los
-- archivos con ese CUIT; si no se sabe, la del nombre del archivo. por_leer: cuántos PDF faltan leer todavía.
-- hay: si ya se leyó algo (mientras no, el legajo no muestra la tarjeta).
create or replace function public.recibos_de(p_cuil text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  d text := regexp_replace(coalesce(p_cuil, ''), '[^0-9]', '', 'g');
  v_doc text := case when length(d) = 11 then substr(d, 3, 8) when length(d) between 7 and 8 then lpad(d, 8, '0') else null end;
begin
  if not public.es_admin() then raise exception 'Sólo desde el panel'; end if;
  return jsonb_build_object(
    'hay', exists (select 1 from recibos),
    'recibos', coalesce((
      select jsonb_agg(jsonb_build_object('archivo', x.archivo, 'hoja', x.hoja, 'hojas', x.hojas, 'periodo', x.periodo, 'empresa', x.empresa, 'nombre', x.nombre)
                       order by x.periodo desc nulls last, x.empresa nulls last, x.nombre, x.hoja)
        from (
          select distinct on (coalesce(r.huella, r.archivo || '#' || r.hoja))
                 r.archivo, r.hoja, a.hojas, r.periodo, coalesce(em.empresa, r.empresa) as empresa, a.nombre
            from recibos r
            join recibos_archivos a on a.id = r.archivo and a.falta_at is null
            left join (
              select v.cuit_empresa, v.empresa
                from (select t.cuit_empresa, t.empresa, row_number() over (partition by t.cuit_empresa order by count(*) desc, t.empresa) as k
                        from recibos t where t.empresa is not null and t.cuit_empresa is not null group by t.cuit_empresa, t.empresa) v
               where v.k = 1
            ) em on em.cuit_empresa = r.cuit_empresa
           where v_doc is not null and r.doc = v_doc
           order by coalesce(r.huella, r.archivo || '#' || r.hoja), (coalesce(a.hojas, 1) > 1), a.creada desc nulls last, r.archivo, r.hoja
        ) x), '[]'::jsonb),
    'por_leer', (select count(*) from recibos_archivos a
                  where a.falta_at is null and a.intentos < 3
                    and (a.leido_at is null or a.leido_tam is distinct from a.tam or a.leido_modif is distinct from a.modif)));
end $$;

revoke execute on function public.recibos_que(jsonb), public.recibos_carpeta(jsonb), public.recibos_info(text[]), public.recibos_guardar(jsonb) from public, anon, authenticated;
grant  execute on function public.recibos_que(jsonb), public.recibos_carpeta(jsonb), public.recibos_info(text[]), public.recibos_guardar(jsonb) to service_role;
revoke execute on function public.recibos_de(text) from public, anon;
grant  execute on function public.recibos_de(text) to authenticated;

notify pgrst, 'reload schema';

-- ── CÓMO QUEDÓ ── la primera vez tiene que dar 0 · 0 · 0 (se llena cuando el script lee las carpetas)
select (select count(*) from public.recibos_carpetas) as carpetas,
       (select count(*) from public.recibos_archivos) as archivos,
       (select count(*) from public.recibos)          as recibos;
