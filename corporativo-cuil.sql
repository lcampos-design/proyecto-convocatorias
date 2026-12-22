-- ── CORPORATIVO: «ÁREA» EN VEZ DE «EQUIPO», Y EL CUIL BUSCADO EN LOS RECIBOS (22-dic-2026) ──
-- Supabase → SQL Editor → pegar todo → Run. Se puede correr más de una vez.
-- Necesita corporativo.sql y recibos.sql (corridos el 22-dic).
--
-- Thomas, con la lista ya cargada: «equipo que sea área, no equipo, y el CUIL, podés buscar en Drive y cambiarlo,
-- está todo».
--
-- 1) ÁREA. Lo que se pegó quedó como «equipo» (Socio/Dueño, RRHH, Operaciones…) y es el área. Pasa a la columna área,
--    que es la única que muestra el panel; la columna equipo queda en la tabla, vacía. No toca a quien ya tiene área.
--
-- 2) EL CUIL. Está en los recibos de sueldo de cada uno, que el script ya lee de Drive: de cada PDF la plataforma
--    guarda el nombre del archivo («RECIBO SUELDO NOVIEMBRE 2026 - APELLIDO NOMBRE.pdf») y el CUIL que trae adentro.
--    Con eso se empareja a cada persona de la lista que no tiene CUIL con su recibo, por el nombre, sin que nadie
--    escriba ni copie ningún CUIL:
--      corporativo_cuil_buscar(): qué recibo encontró para cada uno, para revisarlo en el panel. No devuelve CUIL.
--      corporativo_cuil_poner():  a las personas que se tildaron les guarda el CUIL del recibo elegido.
--    Sólo mira los PDF de una sola persona (los de muchas hojas no dicen de quién son). Queda como «seguro» (tildado
--    en el panel) sólo cuando el archivo dice justo el nombre de la lista y no hay otro CUIL con ese nombre; lo
--    parecido (un segundo nombre, «Chris» por «Christian») se muestra sin tildar, para que lo decida una persona.
--    Nunca pisa un CUIL ya cargado ni propone uno que ya tiene otra persona de la lista.
--
-- Todo sigue reservado a quien entra con «Todo el panel». Acá no va ningún nombre.

-- ── 1) LO PEGADO COMO EQUIPO ES EL ÁREA ──
update public.corporativo
   set area = btrim(equipo), equipo = null, updated_at = now()
 where nullif(btrim(coalesce(area, '')), '') is null
   and nullif(btrim(coalesce(equipo, '')), '') is not null;

-- ── 2) LAS PALABRAS DE UN NOMBRE, para comparar el de la lista con el del archivo ──
-- Sin tildes, en minúscula, sólo letras, de 3 o más, en su orden. Fuera lo que dice cualquier recibo («recibo»,
-- «sueldo», la empresa) y los meses: en «RECIBO DE SUELDO APELLIDO NOMBRE JULIO», «julio» es el mes.
create or replace function public.corporativo_palabras(p text)
returns text[] language sql immutable as $$
  select coalesce(array_agg(t.w order by t.i), '{}'::text[])
    from regexp_split_to_table(
           regexp_replace(public.corporativo_norm(regexp_replace(coalesce(p, ''), '\.pdf\s*$', '', 'i')), '[^a-z]+', ' ', 'g'),
           ' ') with ordinality as t(w, i)
   where length(t.w) >= 3
     and t.w <> all (array[
           'recibo', 'recibos', 'sueldo', 'sueldos', 'haberes', 'liquidacion', 'duplicado', 'original', 'firmado', 'copia', 'pdf',
           'sac', 'aguinaldo', 'vacaciones', 'final', 'quincena', 'mensual', 'mes', 'ano', 'bono', 'ajuste',
           'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'setiembre', 'octubre', 'noviembre', 'diciembre',
           'sbs', 'leg', 'srl', 'sas', 'del', 'las', 'los']);
$$;

-- ── 3) BUSCAR: para cada persona sin CUIL, el recibo que lleva su nombre ──
-- Devuelve { personas: [ { id, nombre, opciones: [ { archivo, figura, recibos, ultimo, seguro } ] } ], por_leer }.
-- archivo: el código del PDF en Drive (con eso se guarda después); figura: el nombre del archivo, sin números largos
-- (por si alguno lleva el DNI o el CUIL); seguro: coincide justo y es el único. Sin opciones: no apareció ninguno.
-- por_leer: cuántos PDF le falta leer todavía al script (lo que no aparece hoy puede aparecer más adelante).
create or replace function public.corporativo_cuil_buscar()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_personas jsonb; v_por_leer bigint;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  with gente as (        -- quien no tiene CUIL, con las palabras de su nombre
    select c.id, c.nombre, c.orden, c.created_at, corporativo_palabras(c.nombre) as pal
      from corporativo c where c.cuil is null
  ), arch as (           -- los PDF de una sola persona: pocas hojas y todas las identificadas con el mismo CUIL
    select a.id, a.nombre, a.creada, min(r.cuil) as cuil, max(r.periodo) as periodo, corporativo_palabras(a.nombre) as pal
      from recibos_archivos a join recibos r on r.archivo = a.id
     where a.falta_at is null and coalesce(a.hojas, 1) <= 6
     group by a.id
    having count(distinct r.cuil) = 1
  ), par as (            -- cada persona con cada archivo que lleva alguna palabra de su nombre
    select g.id as persona, f.id as archivo, f.nombre as archivo_nombre, f.cuil, f.periodo, f.creada, cardinality(g.pal) as n,
           (g.pal <@ f.pal and f.pal <@ g.pal) as igual,                                       -- las mismas palabras, ni una más
           (select count(*) from unnest(g.pal) w where w = any (f.pal)) as enteras,
           (select count(*) from unnest(g.pal) w
             where w <> all (f.pal) and exists (select 1 from unnest(f.pal) v where v like w || '%')) as empiezan   -- «Chris» en «Christian»
      from gente g join arch f on g.pal && f.pal
     where not exists (select 1 from corporativo o where o.cuil = f.cuil)                      -- ese CUIL ya es de otro de la lista
  ), cand as (           -- por persona y CUIL: lo mejor que coincide alguno de sus archivos, y ese archivo
    select p.persona, p.cuil,
           bool_or(p.igual and p.n >= 2) as igual,
           bool_or(p.enteras = p.n and p.n >= 2) as completo,
           max(p.enteras + p.empiezan) as puntos, max(p.n) as n,
           count(*) as recibos, max(p.periodo) as ultimo,
           (array_agg(p.archivo        order by p.igual desc, (p.enteras + p.empiezan) desc, p.periodo desc nulls last, p.creada desc nulls last, p.archivo))[1] as archivo,
           (array_agg(p.archivo_nombre order by p.igual desc, (p.enteras + p.empiezan) desc, p.periodo desc nulls last, p.creada desc nulls last, p.archivo))[1] as archivo_nombre
      from par p
     group by p.persona, p.cuil
  ), mejores as (        -- si algún CUIL tiene el nombre completo, sólo esos; si no, los que tienen todas las palabras contando las que empiezan igual
    select k.*, count(*) over (partition by k.persona) as cuantos
      from (select c.*, bool_or(c.completo) over (partition by c.persona) as hay_completo from cand c) k
     where case when k.hay_completo then k.completo else k.puntos = k.n end
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'nombre', g.nombre, 'opciones', coalesce(o.l, '[]'::jsonb))
                            order by g.orden nulls last, g.created_at, g.nombre), '[]'::jsonb)
    into v_personas
    from gente g
    left join lateral (
      select jsonb_agg(jsonb_build_object(
               'archivo', m.archivo,
               'figura', btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(m.archivo_nombre, ''),
                           '\.pdf\s*$', '', 'i'), '[0-9][0-9.-]{5,}[0-9]', ' ', 'g'), '(\s*[-–]\s*){2,}', ' - ', 'g'), '\s+', ' ', 'g'), ' -–·_'),
               'recibos', m.recibos, 'ultimo', m.ultimo,
               'seguro', (m.igual and m.cuantos = 1))
             order by m.igual desc, m.recibos desc, m.archivo_nombre, m.archivo) as l
        from mejores m
       where m.persona = g.id and m.cuantos <= 5          -- más de cinco con ese nombre: no se puede distinguir, se carga a mano
    ) o on true;
  select count(*) into v_por_leer
    from recibos_archivos a
   where a.falta_at is null and a.intentos < 3
     and (a.leido_at is null or a.leido_tam is distinct from a.tam or a.leido_modif is distinct from a.modif);
  return jsonb_build_object('ok', true, 'personas', v_personas, 'por_leer', v_por_leer);
end $$;

-- ── 4) GUARDAR: a cada persona tildada, el CUIL del recibo elegido ──
-- { personas: [ { id, archivo } ] }. El CUIL sale del índice (el archivo tiene que ser de una sola persona), no del
-- pedido. No pisa un CUIL ya cargado. Devuelve a cuántas se lo puso y las que no entraron, con el motivo.
create or replace function public.corporativo_cuil_poner(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  x jsonb; v_id uuid; v_nombre text; v_cuil text; v_n bigint; n_ok int := 0; v_errores jsonb := '[]'::jsonb;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  for x in select * from jsonb_array_elements(case when jsonb_typeof(p -> 'personas') = 'array' then p -> 'personas' else '[]'::jsonb end) loop
    if jsonb_typeof(x) <> 'object'
       or coalesce(x ->> 'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or coalesce(x ->> 'archivo', '') = '' then continue; end if;
    v_id := (x ->> 'id')::uuid;
    select c.nombre into v_nombre from corporativo c where c.id = v_id;
    if not found then continue; end if;
    select min(r.cuil), count(distinct r.cuil) into v_cuil, v_n
      from recibos r join recibos_archivos a on a.id = r.archivo
     where r.archivo = x ->> 'archivo' and a.falta_at is null and coalesce(a.hojas, 1) <= 6;
    if v_n is distinct from 1 or v_cuil is null or v_cuil !~ '^[0-9]{11}$' then
      v_errores := v_errores || jsonb_build_object('nombre', v_nombre, 'error', 'Ese recibo ya no está en Drive');
      continue;
    end if;
    begin
      update corporativo set cuil = v_cuil, updated_at = now() where id = v_id and cuil is null;
      if found then n_ok := n_ok + 1;
      else v_errores := v_errores || jsonb_build_object('nombre', v_nombre, 'error', 'Ya tenía el CUIL cargado'); end if;
    exception when unique_violation then
      v_errores := v_errores || jsonb_build_object('nombre', v_nombre, 'error', 'Ese CUIL ya lo tiene otra persona de la lista');
    end;
  end loop;
  return jsonb_build_object('ok', true, 'puestos', n_ok, 'errores', v_errores);
end $$;

-- ── 5) LA LISTA, igual que la de corporativo.sql más el aviso para el panel (buscar: ya se puede buscar el CUIL) ──
create or replace function public.corporativo_lista()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_personas jsonb; v_hay boolean := false;
begin
  if not public.corporativo_puede() then return jsonb_build_object('ok', false, 'error', 'Sólo con todo el panel'); end if;
  begin
    select exists (select 1 from recibos) into v_hay;
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre, 'equipo', c.equipo, 'area', c.area, 'cuil', c.cuil,
                                                 'recibos', coalesce(x.n, 0), 'ultimo', x.ultimo)
                              order by c.orden nulls last, c.created_at, c.nombre), '[]'::jsonb)
      into v_personas
      from corporativo c
      left join lateral (
        select count(distinct coalesce(r.huella, r.archivo || '#' || r.hoja)) as n, max(r.periodo) as ultimo
          from recibos r join recibos_archivos a on a.id = r.archivo and a.falta_at is null
         where c.cuil is not null and r.doc = substr(c.cuil, 3, 8)
      ) x on true;
  exception when undefined_table then   -- sin recibos.sql: la lista sola
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre, 'equipo', c.equipo, 'area', c.area, 'cuil', c.cuil, 'recibos', 0, 'ultimo', null)
                              order by c.orden nulls last, c.created_at, c.nombre), '[]'::jsonb)
      into v_personas from corporativo c;
  end;
  return jsonb_build_object('ok', true, 'personas', v_personas, 'hay', v_hay, 'buscar', v_hay);
end $$;

revoke execute on function public.corporativo_palabras(text), public.corporativo_cuil_buscar(), public.corporativo_cuil_poner(jsonb), public.corporativo_lista() from public, anon;
grant  execute on function public.corporativo_cuil_buscar(), public.corporativo_cuil_poner(jsonb), public.corporativo_lista() to authenticated;

notify pgrst, 'reload schema';

-- ── CÓMO QUEDÓ ── cuántas personas hay, cuántas ya tienen el área y a cuántas les falta el CUIL; lo último tiene que dar true
select (select count(*) from public.corporativo)                                                        as personas_en_la_lista,
       (select count(*) from public.corporativo where nullif(btrim(coalesce(area, '')), '') is not null) as con_area,
       (select count(*) from public.corporativo where cuil is null)                                     as sin_cuil,
       to_regprocedure('public.corporativo_cuil_buscar()') is not null
         and to_regprocedure('public.corporativo_cuil_poner(jsonb)') is not null                        as estan_las_funciones;
