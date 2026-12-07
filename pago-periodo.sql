-- ============================================================
--  PAGO POR EL TOTAL DEL PERÍODO (7-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede correr más de una vez.
-- ============================================================
--  Mercedes: «agregar la opción de cargar el valor por el período COMPLETO además de por jornada». Desde el panel,
--  un puesto (o una fila de la grilla de turnos) se paga «por el total del período»: sale UN contrato por el total, del
--  primero al último día, con la primera P. Ese contrato queda con la fecha de su primer día (fecha_show) y con
--  turno_id 'periodo:…'.
--
--  Esto sólo le enseña a la app (Contratos y Pasar lista de Eventos externos) que ese contrato vale para todos sus
--  días: sin esto, en los días que no son el primero diría «Sin contrato todavía». No cambia datos.
--  Es la misma función de contratos-supervisores.sql (13-nov) con dos datos más por persona: periodo (si es por el
--  total del período) y fin (el último día, como lo dice el contrato: «18 DE DICIEMBRE»).

create or replace function public.sup_contratos_show(p_conv_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  with permiso as (
    select coalesce(public.es_admin(), false)
        or exists (select 1 from public.supervisor_convocatorias sc
                    where sc.conv_id = p_conv_id and sc.supervisor_id = auth.uid()) as ok
  ), c as (
    select k.* from public.contratos k, permiso
     where permiso.ok is true and k.conv_id = p_conv_id and k.estado is distinct from 'anulado'
  ), f as (
    select fecha_show, count(*) as total, count(*) filter (where estado = 'firmado') as firmados,
           jsonb_agg(jsonb_build_object('nombre', nombre, 'puesto', puesto, 'sector', sector, 'estado', estado,
                                        'visto', fecha_visto, 'vence', vence_el, 'firmado', fecha_firma,
                                        'periodo', coalesce(turno_id, '') like 'periodo:%', 'fin', fecha_fin)
                     order by sector nulls last, nombre) as personas
      from c group by fecha_show
  )
  select case when not coalesce((select ok from permiso), false)
    then jsonb_build_object('ok', false, 'error', 'No tenés este show asignado')
    else jsonb_build_object('ok', true, 'fechas', coalesce((
      select jsonb_agg(jsonb_build_object('fecha', fecha_show, 'total', total, 'firmados', firmados, 'personas', personas)
                       order by fecha_show desc nulls last) from f), '[]'::jsonb))
  end;
$$;
revoke execute on function public.sup_contratos_show(uuid) from public, anon;
grant  execute on function public.sup_contratos_show(uuid) to authenticated;

-- ── CÓMO QUEDÓ ──
select has_function_privilege('authenticated', 'public.sup_contratos_show(uuid)', 'execute') as la_app_la_puede_usar,
       not has_function_privilege('anon', 'public.sup_contratos_show(uuid)', 'execute') as sin_usuario_no,
       position('periodo' in pg_get_functiondef('public.sup_contratos_show(uuid)'::regprocedure)) > 0 as ve_el_periodo;
