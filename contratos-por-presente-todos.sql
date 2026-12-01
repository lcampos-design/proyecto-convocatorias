-- ============================================================
--  TODOS LOS CONTRATOS POR PRESENTE (1-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr.
--
--  Thomas, 1-dic: "todos los contratos sí o sí van a partir del presente, TODOS".
--  Se saca el tilde "Contrato al confirmar" (22-nov) de todos los puestos, y los contratos que habían
--  quedado armados esperando el ✓ CONFIRMO del mail (origen 'al_confirmar', pendientes, sin salir)
--  se anulan: a esa persona el contrato le sale con la P de la planilla o del turno, como a todos.
--  Los que ya salieron o se firmaron así siguen valiendo (y quien lo tiene no lleva otro por día).
-- ============================================================

-- 1) Ningún puesto con el tilde.
update public.puestos set contrato_al_confirmar = false where contrato_al_confirmar;

-- 2) Los armados que nunca salieron, anulados (con su evento, como cuando anula el sistema).
with anulados as (
  update public.contratos
     set estado = 'anulado', vence_el = now(), anulado_at = now(),
         anulado_motivo = 'Todos los contratos por presente (1-dic): sale con la P'
   where origen = 'al_confirmar' and estado = 'pendiente'
  returning id
)
insert into public.contrato_eventos (contrato_id, tipo, meta)
select id, 'anulado', jsonb_build_object('origen', 'al_confirmar', 'motivo', 'Todos los contratos por presente (1-dic)')
  from anulados;

-- ── CÓMO QUEDÓ ── tiene que dar 0, 0 y la cantidad de los viejos que ya habían salido (esos quedan).
select (select count(*) from public.puestos where contrato_al_confirmar) as puestos_con_tilde,
       (select count(*) from public.contratos where origen = 'al_confirmar' and estado = 'pendiente') as armados_sin_salir,
       (select count(*) from public.contratos where origen = 'al_confirmar' and estado in ('enviado', 'visto', 'firmado')) as viejos_que_ya_salieron;
