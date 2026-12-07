-- ============================================================
--  LA LISTA DE INSCRIPCIONES DE UNA SOLA VEZ (7-dic-2026)
--  Supabase → SQL Editor → pegar → Run. Se puede volver a correr.
--
--  El diagnóstico del disco (diagnostico-disco.sql) mostró que lo que más leía era la lista de inscripciones
--  del panel: se pedía de a tandas de 1.000 y cada tanda ordenaba la tabla entera (12 lecturas por cada vez que
--  se abre el panel). Esta función la devuelve de una vez, con las mismas columnas livianas (sin el CV ni los
--  textos largos), en el mismo orden. Sólo para el panel (es_admin). Sin ella, el panel sigue de a tandas.
-- ============================================================

create or replace function public.solicitudes_lista()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when coalesce(public.es_admin(), false) is not true then '[]'::jsonb else coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', s.id, 'nombre', s.nombre, 'area', s.area, 'email', s.email, 'tel', s.tel, 'localidad', s.localidad,
             'cuit', s.cuit, 'puesto_interes', s.puesto_interes, 'estado', s.estado, 'conv_id', s.conv_id,
             'puesto_id', s.puesto_id, 'puesto_nombre', s.puesto_nombre, 'created_at', s.created_at,
             'antecedentes', s.antecedentes, 'beneficio_social', s.beneficio_social, 'fecha_nacimiento', s.fecha_nacimiento,
             'estudios', s.estudios, 'idiomas', s.idiomas, 'alimentacion', s.alimentacion, 'cv_nombre', s.cv_nombre)
           order by s.created_at desc, s.id)
      from public.solicitudes s), '[]'::jsonb) end
$$;
revoke execute on function public.solicitudes_lista() from public, anon;
grant  execute on function public.solicitudes_lista() to authenticated;

-- ── CÓMO QUEDÓ ── true, true y la cantidad de inscripciones (sólo cuenta, no muestra datos).
select has_function_privilege('authenticated', 'public.solicitudes_lista()', 'execute') as el_panel_puede,
       not has_function_privilege('anon', 'public.solicitudes_lista()', 'execute') as sin_usuario_no,
       (select count(*) from public.solicitudes) as inscripciones;
