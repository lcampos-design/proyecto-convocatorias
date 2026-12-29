-- ════════════════════════════════════════════════════════════════════════════
-- La disponibilidad importada de un Google Forms (29-dic)
-- ════════════════════════════════════════════════════════════════════════════
-- En el Arena, Tomi manda la disponibilidad del mes por Google Forms. Desde el panel
-- (Convocatorias › Movistar Arena › Disponibilidades › «Importar del Forms») esas
-- respuestas pasan a la disponibilidad del mes. Esta columna guarda lo que trae cada
-- respuesta además de los días: el grupo del Forms (VIP; supervisores y coordinadores),
-- el apellido y el nombre por separado, el celular, la alimentación y el mail.
-- Sin ella se importan igual los días, y el equipo sale sólo del historial.
-- La página pública no la usa: sigue guardando sólo los días.
-- No borra ni cambia nada de lo que ya está. Se puede correr más de una vez.

alter table public.disponibilidad add column if not exists datos jsonb;

notify pgrst, 'reload schema';

-- Debe dar una fila: datos | jsonb
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'disponibilidad' and column_name = 'datos';
