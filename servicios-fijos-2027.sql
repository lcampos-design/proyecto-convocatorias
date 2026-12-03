-- ============================================================
--  SERVICIOS FIJOS: LOS 12 MESES DE 2027 (2-dic-2026)
--  Correr en Supabase → SQL Editor → Run. Se puede volver a correr: no duplica
--  (si ese mes ya está en ese servicio, lo saltea).
--
--  Pedido de Thomas: "en Servicios fijos, ya dejá preseteados todos los meses
--  de 2027". Una convocatoria por mes para Campo de Polo, Colón Fábrica y
--  Mafalda Inmersivo (36 en total), cada una con todos los días de su mes.
--  Sin publicar, sin disponibilidad abierta y sin puestos: se cargan desde el
--  panel (Convocatorias › Servicios fijos › cada carpeta).
-- ============================================================

with servicios(area, nombre) as (values
  ('campo_polo',        'Campo de Polo'),
  ('colon_fabrica',     'Colón Fábrica'),
  ('mafalda_inmersivo', 'Mafalda Inmersivo')
), meses(n, mes) as (values
  (1, 'Enero'), (2, 'Febrero'), (3, 'Marzo'), (4, 'Abril'), (5, 'Mayo'), (6, 'Junio'),
  (7, 'Julio'), (8, 'Agosto'), (9, 'Septiembre'), (10, 'Octubre'), (11, 'Noviembre'), (12, 'Diciembre')
), armadas as (
  select s.area, s.nombre || ' · ' || m.mes || ' 2027' as nombre, s.nombre as venue,
         array(select to_char(d, 'YYYY-MM-DD')
                 from generate_series(make_date(2027, m.n, 1), (make_date(2027, m.n, 1) + interval '1 month - 1 day')::date, interval '1 day') d) as dias
    from servicios s cross join meses m
)
insert into public.convocatorias (id, nombre, fecha, area, venue, descripcion, turnos, publicada, disp_abierta, centro_control)
select gen_random_uuid(), a.nombre, array_to_string(a.dias, ','), a.area, a.venue,
       'Servicio fijo: el mes completo.',
       (select jsonb_agg(jsonb_build_object('id', gen_random_uuid()::text, 'fecha', f, 'horario', '') order by f) from unnest(a.dias) f),
       false, false, false
  from armadas a
 where not exists (select 1 from public.convocatorias c where c.area = a.area and lower(c.nombre) = lower(a.nombre));

-- ── Cómo quedó: tienen que ser 12 por servicio ──
select area, count(*) as meses_2027
  from public.convocatorias
 where area in ('campo_polo', 'colon_fabrica', 'mafalda_inmersivo') and fecha like '2027-%'
 group by area
 order by area;
