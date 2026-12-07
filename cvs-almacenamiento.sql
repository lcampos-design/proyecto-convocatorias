-- ============================================================
--  LOS CV, DE LA BASE AL ALMACENAMIENTO DE ARCHIVOS (7-dic-2026)
--  Supabase → SQL Editor → pegar → Run. Dos partes: cada una en una consulta nueva, primero la 1.
--  Se pueden volver a correr.
--
--  Los CV (y los otros archivos que sube la gente) estaban guardados adentro de la base: 4,2 GB en las inscripciones
--  y 1,3 GB en la nómina, de 5,7 GB, con un tope de 8 GB. Pasan a una carpeta privada del almacenamiento de Supabase
--  («cvs»), que es aparte y trae 100 GB en el plan. En la base queda sólo la referencia («ruta»).
--  - El formulario de inscripción y Mis datos siguen igual: el CV entra a la base y después se muda solo.
--  - La mudanza la hace el servidor (api/_lib/cvs.js, por api/contratos-firmados?cvs=1), de a pocos: sube cada archivo, lo vuelve a bajar y lo compara, y
--    recién ahí lo saca de la base. Si la fila cambió mientras tanto, no la toca (la próxima vuelta la vuelve a tomar).
--  - El panel baja cada CV del almacenamiento al abrirlo, igual que antes.
--  Este SQL no mueve nada: prepara la carpeta, la marca de qué falta mudar y las funciones del servidor.
-- ============================================================

-- ════════════════ PARTE 1 ════════════════

-- 1) La carpeta (privada). La ve sólo el panel, que también borra los archivos de lo que se elimina (una inscripción
--    rechazada, una ficha); sube sólo el servidor. Hasta 50 MB por archivo.
insert into storage.buckets (id, name, public, file_size_limit)
values ('cvs', 'cvs', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

drop policy if exists cvs_panel_ve on storage.objects;
create policy cvs_panel_ve on storage.objects for select to authenticated
  using (bucket_id = 'cvs' and public.es_admin());
drop policy if exists cvs_panel_borra on storage.objects;
create policy cvs_panel_borra on storage.objects for delete to authenticated
  using (bucket_id = 'cvs' and public.es_admin());

-- 2) ¿Tiene algún archivo todavía adentro de la base? (el CV, los extras de la inscripción o los adjuntos de la ficha)
create or replace function public.cv_tiene_datos(j jsonb)
returns boolean
language sql immutable set search_path = public as $$
  select coalesce(jsonb_typeof(j) = 'object' and (
       j ? 'datos'
    or (jsonb_typeof(j -> 'archivo') = 'object' and (j -> 'archivo') ? 'datos')
    or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(j -> 'extras') = 'array' then j -> 'extras' else '[]'::jsonb end) e
                where jsonb_typeof(e) = 'object' and e ? 'datos')
    or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(j -> 'adjuntos') = 'array' then j -> 'adjuntos' else '[]'::jsonb end) e
                where jsonb_typeof(e) = 'object' and e ? 'datos')), false)
$$;

-- 3) La marca de lo que falta mudar, al día sola (cuando entra un CV nuevo, se marca).
alter table public.solicitudes add column if not exists cv_pendiente boolean not null default false;
alter table public.personas    add column if not exists cv_pendiente boolean not null default false;

create or replace function public.cv_marcar_solicitud() returns trigger
language plpgsql set search_path = public as $$
begin new.cv_pendiente := public.cv_tiene_datos(new.archivo_cv); return new; end $$;
drop trigger if exists solicitudes_cv_pendiente on public.solicitudes;
create trigger solicitudes_cv_pendiente before insert or update of archivo_cv on public.solicitudes
  for each row execute function public.cv_marcar_solicitud();

create or replace function public.cv_marcar_persona() returns trigger
language plpgsql set search_path = public as $$
begin new.cv_pendiente := public.cv_tiene_datos(new.cv); return new; end $$;
drop trigger if exists personas_cv_pendiente on public.personas;
create trigger personas_cv_pendiente before insert or update of cv on public.personas
  for each row execute function public.cv_marcar_persona();

create index if not exists solicitudes_cv_pendiente_idx on public.solicitudes (id) where cv_pendiente;
create index if not exists personas_cv_pendiente_idx    on public.personas (id) where cv_pendiente;

-- 4) Lo que ya está: se marca sin leer los archivos (con las columnas livianas: el nombre del CV de la inscripción y
--    la ficha sin el archivo). Si alguna marcada no tenía nada, la mudanza la desmarca al pasar.
update public.solicitudes set cv_pendiente = true where cv_nombre is not null and not cv_pendiente;
update public.personas set cv_pendiente = true
 where not cv_pendiente and jsonb_typeof(cv_liviano) = 'object'
   and (jsonb_typeof(cv_liviano -> 'archivo') = 'object'
        or (jsonb_typeof(cv_liviano -> 'adjuntos') = 'array' and jsonb_array_length(cv_liviano -> 'adjuntos') > 0));

-- ── CÓMO QUEDÓ (parte 1) ── true, true y cuántas inscripciones y fichas tienen archivos para mudar.
select exists (select 1 from storage.buckets where id = 'cvs' and not public) as carpeta_privada,
       (select count(*) = 2 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname in ('cvs_panel_ve', 'cvs_panel_borra')) as solo_el_panel_la_ve,
       (select count(*) from public.solicitudes where cv_pendiente) as inscripciones_para_mudar,
       (select count(*) from public.personas where cv_pendiente) as fichas_para_mudar;


-- ════════════════ PARTE 2 ════════════════

-- 5) Las funciones de la mudanza: sólo el servidor (la clave de servicio de Vercel).
--    Cuáles faltan (al azar, para que dos vueltas a la vez no se pisen).
create or replace function public.cv_pendientes(p_tabla text, p_cantidad int)
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare v_n int := least(greatest(coalesce(p_cantidad, 10), 1), 50); v uuid[];
begin
  if p_tabla = 'solicitudes' then
    select array_agg(id) into v from (select id from public.solicitudes where cv_pendiente order by random() limit v_n) x;
  elsif p_tabla = 'personas' then
    select array_agg(id) into v from (select id from public.personas where cv_pendiente order by random() limit v_n) x;
  end if;
  return coalesce(v, '{}');
end $$;

--    Lo de una fila, con su «firma» (para no pisarla si cambia mientras se muda).
create or replace function public.cv_de(p_tabla text, p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if p_tabla = 'solicitudes' then select archivo_cv into v from public.solicitudes where id = p_id;
  elsif p_tabla = 'personas' then select cv into v from public.personas where id = p_id;
  else return null; end if;
  if not found then return null; end if;
  return jsonb_build_object('cv', v, 'firma', md5(coalesce(v::text, '')));
end $$;

--    Guardar la fila ya mudada (con «ruta» en lugar de «datos»), sólo si no cambió.
create or replace function public.cv_guardar_ruta(p_tabla text, p_id uuid, p_nuevo jsonb, p_firma text)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if public.cv_tiene_datos(p_nuevo) then return false; end if;
  if p_tabla = 'solicitudes' then
    update public.solicitudes set archivo_cv = p_nuevo where id = p_id and md5(coalesce(archivo_cv::text, '')) = p_firma;
  elsif p_tabla = 'personas' then
    update public.personas set cv = p_nuevo where id = p_id and md5(coalesce(cv::text, '')) = p_firma;
  else return false; end if;
  return found;
end $$;

--    Cuántas faltan (también para el panel).
create or replace function public.cv_quedan()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when coalesce(public.es_admin(), false) or coalesce(auth.role(), '') = 'service_role' then jsonb_build_object(
    'solicitudes', (select count(*) from public.solicitudes where cv_pendiente),
    'personas', (select count(*) from public.personas where cv_pendiente)) end
$$;

revoke execute on function public.cv_pendientes(text, int) from public, anon, authenticated;
revoke execute on function public.cv_de(text, uuid) from public, anon, authenticated;
revoke execute on function public.cv_guardar_ruta(text, uuid, jsonb, text) from public, anon, authenticated;
revoke execute on function public.cv_quedan() from public, anon;
grant execute on function public.cv_pendientes(text, int) to service_role;
grant execute on function public.cv_de(text, uuid) to service_role;
grant execute on function public.cv_guardar_ruta(text, uuid, jsonb, text) to service_role;
grant execute on function public.cv_quedan() to authenticated, service_role;

-- ── CÓMO QUEDÓ (parte 2) ── true, true y true.
select has_function_privilege('service_role', 'public.cv_guardar_ruta(text, uuid, jsonb, text)', 'execute') as el_servidor_puede,
       not has_function_privilege('authenticated', 'public.cv_de(text, uuid)', 'execute') as el_panel_no_lee_de_a_mano,
       not has_function_privilege('anon', 'public.cv_quedan()', 'execute') as sin_usuario_no;
