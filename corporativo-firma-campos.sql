-- ============================================================
--  DOCUMENTOS PARA FIRMAR: LOS LUGARES DE LA FIRMA EN EL DOCUMENTO (29-dic-2026)
--  Correr en Supabase → SQL Editor → Run, después de corporativo-documentos.sql. Se puede volver a correr.
-- ============================================================
--  Thomas (29-dic, con los PDF de una persona del Corporativo): «¿hay posibilidad de poner campo de firma? Estilo Adobe,
--  sobre el mismo documento, no algo aparte».
--
--  · Al subir un PDF para firmar, RR. HH. marca en sus hojas dónde va la firma (uno o varios recuadros). Cada recuadro se
--    guarda con el PDF: la hoja y dónde está, en proporción a la hoja (de 0 a 1, desde arriba a la izquierda, como se ve).
--  · La página del link muestra los recuadros sobre el documento y, al firmar, la firma, el nombre y la fecha van adentro
--    de cada uno. Sigue la hoja final con la constancia.
--  · Un PDF sin recuadros sigue como hasta hoy: la firma al pie de cada hoja.
--  · Lo que ya se mandó no cambia: los recuadros no se pueden tocar después de mandar (se guardan con el PDF, y la firma
--    ya verifica la huella de cada PDF).
--  · Hasta 30 recuadros por PDF.
--
--  Al final, una fila de chequeo: todo tiene que decir true.
-- ============================================================

alter table public.corporativo_firmas_docs add column if not exists campos jsonb;

-- Los recuadros que manda el panel, revisados: [{ p: hoja (desde 1), x, y, w, h: de 0 a 1 }]. Sin recuadros, null.
create or replace function public.corpfirma_campos_de(p jsonb)
returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  x jsonb; v_out jsonb := '[]'::jsonb; v_p int; v_x numeric; v_y numeric; v_w numeric; v_h numeric; v_mal boolean;
begin
  if p is null or jsonb_typeof(p) = 'null' then return null; end if;
  if jsonb_typeof(p) <> 'array' then raise exception using errcode = 'P0001', message = 'No se pudieron leer los lugares de la firma'; end if;
  if jsonb_array_length(p) = 0 then return null; end if;
  if jsonb_array_length(p) > 30 then raise exception using errcode = 'P0001', message = 'Hasta 30 lugares de firma por PDF'; end if;
  for x in select * from jsonb_array_elements(p) loop
    v_mal := false;
    begin
      v_p := (x ->> 'p')::int; v_x := (x ->> 'x')::numeric; v_y := (x ->> 'y')::numeric; v_w := (x ->> 'w')::numeric; v_h := (x ->> 'h')::numeric;
    exception when others then v_mal := true;
    end;
    if v_mal or jsonb_typeof(x) <> 'object' or v_p is null or v_x is null or v_y is null or v_w is null or v_h is null
       or v_p < 1 or v_p > 5000 or v_x < 0 or v_y < 0 or v_w < 0.02 or v_h < 0.01 or v_x + v_w > 1.001 or v_y + v_h > 1.001 then
      raise exception using errcode = 'P0001', message = 'No se pudieron leer los lugares de la firma';
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('p', v_p, 'x', round(v_x, 4), 'y', round(v_y, 4), 'w', round(v_w, 4), 'h', round(v_h, 4)));
  end loop;
  return v_out;
end;
$$;
revoke execute on function public.corpfirma_campos_de(jsonb) from public, anon, authenticated;

-- Subir: lo mismo que corporativo-documentos.sql, y los recuadros de cada PDF (campos). Devuelve campos: true, para que el
-- panel sepa que se guardaron.
create or replace function public.corporativo_firma_crear(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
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
    insert into corporativo_firmas_docs (firma, orden, titulo, archivo, pdf, bytes, huella, campos)
      values (v_id, n, v_tit, nullif(left(btrim(coalesce(x ->> 'archivo', '')), 200), ''), v_pdf, length(v_pdf), encode(sha256(v_pdf), 'hex'),
              corpfirma_campos_de(x -> 'campos'));
  end loop;
  return jsonb_build_object('ok', true, 'id', v_id, 'token', corpfirma_link_nuevo(v_id), 'campos', true);
exception when sqlstate 'P0001' then return jsonb_build_object('ok', false, 'error', sqlerrm);   -- no queda nada a medias
end $$;

-- Los documentos de un envío (para el panel y para la página del link): con sus recuadros.
create or replace function public.corpfirma_docs(p_firma uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'titulo', d.titulo, 'archivo', d.archivo, 'bytes', d.bytes, 'huella', d.huella,
                                               'firmado', d.firmado is not null, 'firmado_at', d.firmado_at, 'campos', d.campos) order by d.orden), '[]'::jsonb)
    from corporativo_firmas_docs d where d.firma = p_firma;
$$;
revoke execute on function public.corpfirma_docs(uuid) from public, anon, authenticated;

-- Para que el panel sepa, antes de dejar marcar los lugares, que este SQL está corrido.
create or replace function public.corporativo_firma_campos_listo()
returns boolean
language sql stable set search_path = public as $$ select true $$;
revoke execute on function public.corporativo_firma_campos_listo() from public, anon;
grant execute on function public.corporativo_firma_campos_listo() to authenticated;

-- Cómo quedó.
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'corporativo_firmas_docs' and column_name = 'campos') as columna_campos,
  exists (select 1 from pg_proc where proname = 'corporativo_firma_crear' and prosrc like '%corpfirma_campos_de%') as subir_guarda_los_lugares,
  exists (select 1 from pg_proc where proname = 'corpfirma_docs' and prosrc like '%d.campos%') as la_pagina_los_recibe,
  has_function_privilege('authenticated', 'public.corporativo_firma_crear(jsonb)', 'execute') as panel_sube,
  not has_function_privilege('anon', 'public.corporativo_firma_crear(jsonb)', 'execute') as anon_no_sube,
  not has_function_privilege('anon', 'public.corpfirma_campos_de(jsonb)', 'execute') as anon_no_corre_la_revision,
  not has_function_privilege('anon', 'public.corpfirma_docs(uuid)', 'execute') as anon_no_lee_docs_sueltos,
  has_function_privilege('authenticated', 'public.corporativo_firma_campos_listo()', 'execute') as panel_lo_ve;
