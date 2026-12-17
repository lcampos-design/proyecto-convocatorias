-- ============================================================
--  SERVICIOS FIJOS: CUENTAN COMO EXTERNOS, NO COMO ARENA (17-dic-2026)
--  Supabase → SQL Editor → consulta nueva → pegar → Run. Se puede volver a correr.
--
--  area_norm() dice de qué área es un evento, para saber quién es «nuevo» en la app de supervisores. Todo lo que no era
--  Externos ni España caía en Movistar Arena, y ahí entraban también Campo de Polo, Colón Fábrica, Mafalda Inmersivo,
--  Teatro Colón y los que se agreguen («fijo_…»): un día en el Colón contaba como un show del Arena.
--  No cambia ningún dato guardado: sólo la cuenta. El panel ya lo hace igual (areaDeShow).
-- ============================================================
create or replace function public.area_norm(p text)
returns text language sql immutable as $$
  select case
    when lower(coalesce(p, '')) like 'ext%' then 'externos'
    when lower(coalesce(p, '')) in ('campo_polo', 'colon_fabrica', 'mafalda_inmersivo')
      or left(lower(coalesce(p, '')), 5) = 'fijo_' then 'externos'
    when lower(coalesce(p, '')) like 'esp%' or lower(coalesce(p, '')) in ('es', 'madrid') then 'espana'
    when lower(coalesce(p, '')) in ('ambas', 'ambas areas', 'todas') then 'ambas'
    else 'movistar_arena' end;
$$;

-- Cómo queda cada área: los servicios fijos tienen que decir «externos».
select area, public.area_norm(area) as cuenta_como, count(*) as convocatorias
  from public.convocatorias
 group by area
 order by 2, 1;
