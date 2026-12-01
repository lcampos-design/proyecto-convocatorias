-- ============================================================
--  MANÁ Y AIRBAG: LOS TURNOS DE CADA DÍA SEGÚN LA GRILLA DE RR. HH. (1-dic-2026)
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr.
--
--  Pone en la convocatoria "Maná y Airbag" los turnos de la grilla de RR. HH. (del 5 al 14 de
--  diciembre): TM 07:00 a 16:00, TM Operador ECSA, TC 10:30 a 16:30, TT 14:00 a 23:00,
--  TT Operador ECSA y TN 22:30 a 07:30, con cuántas personas cada día.
--  Los turnos que ya están (por nombre, o por horario) conservan su id: la gente asignada y la
--  disponibilidad siguen valiendo. Los que no están en la grilla se sacan, salvo que tengan
--  gente asignada.
-- ============================================================
do $$
declare
  v_id uuid; v_turnos jsonb; v_nuevos jsonb := '[]'::jsonb; v_usados text[] := '{}';
  d record; e jsonb; v_match jsonb; v_asig boolean; v_fecha text;
  deseados jsonb := '[
    {"fecha":"2026-12-05","nombre":"TM","horario":"07:00 a 16:00","cupo":2},
    {"fecha":"2026-12-05","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-05","nombre":"TT","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-05","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-06","nombre":"TM","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-06","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-06","nombre":"TT","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-06","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-07","nombre":"TM","horario":"07:00 a 16:00","cupo":2},
    {"fecha":"2026-12-07","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-07","nombre":"TT","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-07","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-08","nombre":"TM","horario":"07:00 a 16:00","cupo":4},
    {"fecha":"2026-12-08","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-08","nombre":"TT","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-08","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-08","nombre":"TN","horario":"22:30 a 07:30","cupo":2},
    {"fecha":"2026-12-09","nombre":"TM","horario":"07:00 a 16:00","cupo":4},
    {"fecha":"2026-12-09","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-09","nombre":"TT","horario":"14:00 a 23:00","cupo":2},
    {"fecha":"2026-12-09","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-09","nombre":"TN","horario":"22:30 a 07:30","cupo":2},
    {"fecha":"2026-12-10","nombre":"TM","horario":"07:00 a 16:00","cupo":5},
    {"fecha":"2026-12-10","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-10","nombre":"TC","horario":"10:30 a 16:30","cupo":6},
    {"fecha":"2026-12-10","nombre":"TT","horario":"14:00 a 23:00","cupo":2},
    {"fecha":"2026-12-10","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-10","nombre":"TN","horario":"22:30 a 07:30","cupo":2},
    {"fecha":"2026-12-11","nombre":"TM","horario":"07:00 a 16:00","cupo":5},
    {"fecha":"2026-12-11","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-11","nombre":"TC","horario":"10:30 a 16:30","cupo":6},
    {"fecha":"2026-12-11","nombre":"TT","horario":"14:00 a 23:00","cupo":2},
    {"fecha":"2026-12-11","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-11","nombre":"TN","horario":"22:30 a 07:30","cupo":2},
    {"fecha":"2026-12-12","nombre":"TM","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-12","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-12","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-13","nombre":"TM","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-13","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1},
    {"fecha":"2026-12-13","nombre":"TT Operador ECSA","horario":"14:00 a 23:00","cupo":1},
    {"fecha":"2026-12-14","nombre":"TM Operador ECSA","horario":"07:00 a 16:00","cupo":1}
  ]'::jsonb;
begin
  select c.id, coalesce(c.turnos, '[]'::jsonb) into v_id, v_turnos
    from public.convocatorias c
   where c.nombre ilike '%man_ y airbag%' and coalesce(c.disp_general, false) = false
   order by c.created_at desc limit 1;
  if v_id is null then raise exception 'No encontré la convocatoria Maná y Airbag'; end if;

  -- 1) Cada turno de la grilla: si ya está ese día (mismo nombre, o mismo horario con o sin ECSA según
  --    corresponda), conserva su id; si no, uno nuevo.
  for d in select * from jsonb_to_recordset(deseados) as x(fecha text, nombre text, horario text, cupo int) loop
    select x.e into v_match from jsonb_array_elements(v_turnos) as x(e)
     where x.e->>'fecha' = d.fecha and not ((x.e->>'id') = any (v_usados))
       and (lower(coalesce(x.e->>'nombre', '')) = lower(d.nombre)
            or (replace(coalesce(x.e->>'horario', ''), '.', ':') ilike '%' || d.horario || '%'
                and ((coalesce(x.e->>'nombre', '') ilike '%ecsa%') = (d.nombre ilike '%ecsa%'))))
     order by (lower(coalesce(x.e->>'nombre', '')) = lower(d.nombre)) desc
     limit 1;
    if v_match is null then v_match := jsonb_build_object('id', gen_random_uuid()::text); end if;
    v_usados := v_usados || (v_match->>'id');
    v_nuevos := v_nuevos || jsonb_build_array(v_match || jsonb_build_object('fecha', d.fecha, 'nombre', d.nombre, 'horario', d.horario, 'cupo', d.cupo));
  end loop;

  -- 2) Los que ya estaban y no están en la grilla: se conservan sólo si tienen gente asignada.
  for e in select x.e from jsonb_array_elements(v_turnos) as x(e) where not ((x.e->>'id') = any (v_usados)) loop
    select exists (select 1 from public.postulaciones p where p.conv_id = v_id and p.asignaciones ? (e->>'id')) into v_asig;
    if v_asig then v_nuevos := v_nuevos || jsonb_build_array(e); end if;
  end loop;

  select string_agg(f, ',' order by f) into v_fecha from (select distinct x.e->>'fecha' as f from jsonb_array_elements(v_nuevos) as x(e)) z;
  update public.convocatorias set turnos = v_nuevos, fecha = v_fecha where id = v_id;
  raise notice 'Listo: % turnos en % días', jsonb_array_length(v_nuevos), (select count(distinct x.e->>'fecha') from jsonb_array_elements(v_nuevos) as x(e));
end $$;

-- ── CÓMO QUEDÓ ──
select x.e->>'fecha' as dia,
       string_agg((x.e->>'nombre') || ' ×' || coalesce(x.e->>'cupo', '1'), ' · ' order by x.e->>'horario', x.e->>'nombre') as turnos
  from public.convocatorias c, jsonb_array_elements(c.turnos) as x(e)
 where c.nombre ilike '%man_ y airbag%' and coalesce(c.disp_general, false) = false
 group by 1 order by 1;
--  Tiene que dar 10 días (del 5 al 14 de diciembre), con los turnos y las personas de la grilla.
