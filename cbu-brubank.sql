-- ============================================================
--  CBU DE BRUBANK: NO SE CARGAN NUEVOS (27-dic-2026)
--  Supabase → SQL Editor → pegar todo → Run. Se puede volver a correr.
--
--  Mercedes (27-dic): «Brubank no debería dejar, que las viene permitiendo: es un banco digital».
--  Brubank es la entidad 143: sus CBU empiezan con 143. El formulario, Mis datos y el panel ya no
--  dejan cargar uno nuevo; esto es para que no pase nunca, aunque alguien se saltee la página.
--
--  CÓMO QUEDA
--    · Es el mismo aviso de cbu-valido.sql (solicitudes_cbu_chequeo, en el trigger
--      solicitudes_cbu_valido), con una regla más: al inscribirse, o al cambiar el CBU desde Mis
--      datos o desde el panel, si el CBU nuevo es de Brubank no se guarda y vuelve el error
--      "CBU BRUBANK". Lo de antes queda igual (los 22 números y los dígitos verificadores).
--    · Los que ya están cargados no se tocan: el aviso mira sólo cuando el CBU cambia, así que
--      cambiar otra cosa de una inscripción con Brubank sigue andando. Si la persona tiene otra
--      inscripción vieja con otro CBU, Mis datos (que guarda en todas) tampoco se traba: un CBU
--      de Brubank pasa si esa misma persona ya lo tenía cargado.
--    · No cambia ningún dato ni ninguna otra función. «Revisar los CBU» no los cuenta como mal
--      y no les sale ningún mail.
--    · Para volver atrás: correr de nuevo cbu-valido.sql.
--
--  Al final, una fila con tres true.
-- ============================================================

create or replace function public.solicitudes_cbu_chequeo()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_cbu text;
begin
  if new.cbu is null or btrim(new.cbu) = '' then return new; end if;
  if tg_op = 'UPDATE' and new.cbu is not distinct from old.cbu then return new; end if;
  if not public.cbu_valido(new.cbu) then
    raise exception 'CBU INVALIDO' using errcode = '22023', hint = 'Revisá los 22 números del CBU.';
  end if;
  -- 27-dic: Brubank (entidad 143), salvo que esa misma persona ya lo tuviera cargado en otra inscripción.
  v_cbu := regexp_replace(new.cbu, '\D', '', 'g');
  if left(v_cbu, 3) = '143' and not exists (
       select 1 from public.solicitudes s
        where s.id is distinct from new.id
          and public.doc_nucleo(s.cuit) = public.doc_nucleo(new.cuit)
          and regexp_replace(coalesce(s.cbu, ''), '\D', '', 'g') = v_cbu) then
    raise exception 'CBU BRUBANK' using errcode = '22023',
      hint = 'Es de Brubank, un banco digital: poné el CBU de una cuenta de un banco tradicional.';
  end if;
  return new;
end;
$$;
revoke execute on function public.solicitudes_cbu_chequeo() from public, anon, authenticated;

drop trigger if exists solicitudes_cbu_valido on public.solicitudes;
create trigger solicitudes_cbu_valido
  before insert or update of cbu on public.solicitudes
  for each row execute function public.solicitudes_cbu_chequeo();

-- ── CÓMO QUEDÓ ── (los tres, true)
select
  (select count(*) from pg_trigger where tgname = 'solicitudes_cbu_valido' and not tgisinternal) = 1                 as aviso_puesto,
  position('CBU BRUBANK' in pg_get_functiondef('public.solicitudes_cbu_chequeo()'::regprocedure)) > 0                as frena_brubank,
  position('CBU INVALIDO' in pg_get_functiondef('public.solicitudes_cbu_chequeo()'::regprocedure)) > 0               as sigue_frenando_los_invalidos;
