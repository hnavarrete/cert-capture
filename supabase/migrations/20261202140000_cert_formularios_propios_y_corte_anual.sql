-- VG Certificaciones · 2-dic-2026 · #05 · encargo de #15 (reunión con Cargill del 2-dic, min. 44-45):
--   «ver si podemos agregar nuestra certificación interna» y «el EUDR nos pide tener la información cinco años:
--   sería interesante tener esa fotografía de los cambios».
--
-- Lo que se midió antes (2-dic, 13:10, base viva):
--   · compliance.cert_form_defs ya tiene es_custom y programa_owner, y 4 formularios propios de clientes
--     (dos de un exportador de cacao, uno de otro y uno de un programa de cooperación). Pero la tabla NO guarda
--     el formulario (solo su ficha) y la app solo muestra el paquete público: un formulario propio no llega nunca
--     a la cuenta de su dueño. Tampoco debe ir en el paquete público (anonimización de #02).
--   · compliance.cert_responses: 0 filas. Cada cambio ya es una fila nueva sellada en cadena (no se reescribe:
--     trg_cert_inmutable), así que la historia no se pierde. Lo que no existe es el CORTE: una foto fechada y
--     sellada, por finca y por año, que se pueda entregar a un auditor y que diga hasta cuándo se conserva.
--
-- Este archivo hace dos cosas, las dos ADITIVAS (no cambia nada de lo que ya existe):
--   1 · Formularios propios: la columna schema_json y la RPC public.cert_formularios_propios(), que devuelve
--       SOLO los formularios cuyo dueño es una finca/empresa a la que el usuario tiene acceso eudr vigente.
--   2 · Corte anual: la tabla compliance.cert_cortes_anuales (inmutable, con RLS) y las RPC
--       public.cert_corte_anual(slug, año) y public.cert_mis_cortes(slug).
-- Reversión: drop de las tres funciones, de la tabla y de la columna (no hay datos que dependan de ellas).

-- ─────────────────────────────────────────────────────────────────────────────
-- 1 · Formularios propios del cliente
-- ─────────────────────────────────────────────────────────────────────────────
alter table compliance.cert_form_defs add column if not exists schema_json jsonb;
comment on column compliance.cert_form_defs.schema_json is
  'Formulario completo (mismo formato que src/schemas.bundle.json) de un formulario PROPIO de un cliente '
  '(es_custom). Los oficiales viven en el paquete público de la app y aquí quedan en null.';

create or replace function public.cert_formularios_propios()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(d.schema_json || jsonb_build_object('programa_owner', d.programa_owner)
                            order by d.programa_owner, d.form_key), '[]'::jsonb)
  from compliance.cert_form_defs d
  where d.es_custom
    and d.schema_json is not null
    and auth.uid() is not null
    and public.fn_user_has_product_access(auth.uid(), d.programa_owner, 'eudr')
$$;
comment on function public.cert_formularios_propios() is
  'Formularios propios (es_custom) que puede ver el usuario: solo los de las empresas a las que tiene acceso eudr vigente.';
revoke all on function public.cert_formularios_propios() from public, anon;
grant execute on function public.cert_formularios_propios() to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2 · Corte anual: la foto fechada y sellada por finca y por año (EUDR, art. 9(1) y 12(3): cinco años)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists compliance.cert_cortes_anuales (
  id              uuid primary key default gen_random_uuid(),
  client_slug     text not null,
  anio            integer not null check (anio between 2020 and 2100),
  finca_id        text not null,                 -- '' cuando las respuestas no traen finca
  fecha_corte     timestamptz not null,          -- 31-dic 23:59:59 hora de Ecuador (solo años cerrados)
  geom            public.geometry,           -- el polígono vigente a esa fecha (null si no hay)
  respuestas      jsonb not null,                -- [{id, form_key, producer_id, timestamp_creacion, content_hash, sello}]
  evidencias      jsonb not null,                -- [{path, sha256}] sin repetir
  n_respuestas    integer not null,
  n_evidencias    integer not null,
  huella          text not null,                 -- sha256 del corte completo
  conservar_hasta date not null,                 -- fecha_corte + 5 años
  creado_por      uuid,
  created_at      timestamptz not null default now(),
  unique (client_slug, anio, finca_id)
);
comment on table compliance.cert_cortes_anuales is
  'Foto fechada y sellada por finca y por año de lo capturado en Certificaciones (formularios, polígono y huellas de '
  'las evidencias). No se reescribe ni se borra antes de conservar_hasta. Pedido de un cliente de cacao, 2-dic-2026.';

alter table compliance.cert_cortes_anuales enable row level security;
drop policy if exists cert_cortes_lectura on compliance.cert_cortes_anuales;
create policy cert_cortes_lectura on compliance.cert_cortes_anuales for select to authenticated
  using (public.fn_user_has_product_access((select auth.uid()), client_slug, 'eudr'));
-- Sin políticas de escritura: solo la RPC (security definer) inserta.

create or replace function compliance.fn_cert_corte_inmutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and old.conservar_hasta < current_date then
    return old;  -- vencido el plazo de conservación, se puede borrar
  end if;
  raise exception 'corte anual sellado: no se modifica ni se borra antes del %', old.conservar_hasta;
end;
$$;
drop trigger if exists trg_cert_corte_inmutable on compliance.cert_cortes_anuales;
create trigger trg_cert_corte_inmutable before update or delete on compliance.cert_cortes_anuales
  for each row execute function compliance.fn_cert_corte_inmutable();

create or replace function public.cert_corte_anual(p_client_slug text, p_anio integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_hasta timestamptz;
  v_n     integer := 0;
  r       record;
  v_geom  public.geometry;
  v_resp  jsonb;
  v_evid  jsonb;
  v_huella text;
begin
  -- Un corte queda fijo cinco años: lo toma solo quien puede ESCRIBIR en la empresa (mismo criterio que
  -- cert_upsert_response: un lector no), nunca cualquiera con acceso.
  if v_uid is null or not (
    public.is_admin(v_uid)
    or (public.fn_user_has_product_access(v_uid, p_client_slug, 'eudr')
        and exists (select 1 from public.user_products up
                     where up.user_id = v_uid and up.product = 'eudr'
                       and p_client_slug = any(up.client_slugs)
                       and coalesce(up.role, 'tecnico') <> 'lector'
                       and (up.expires_at is null or up.expires_at > now())))
  ) then
    raise exception 'sin permiso de escritura en %', p_client_slug using errcode = '42501';
  end if;
  -- Solo AÑOS CERRADOS (hora de Ecuador). Cortar el año en curso dejaría fija cinco años una foto a medias
  -- (hallazgo de la revisión de seguridad del 2-dic).
  if p_anio is null or p_anio < 2020
     or p_anio >= extract(year from (now() at time zone 'America/Guayaquil'))::int then
    raise exception 'solo se corta un año ya cerrado: %', p_anio using errcode = '22023';
  end if;
  v_hasta := make_timestamptz(p_anio, 12, 31, 23, 59, 59, 'America/Guayaquil');

  for r in
    select coalesce(c.finca_id, '') as finca
    from compliance.cert_responses c
    where c.client_slug = p_client_slug and c.audit_sealed and c.deleted_at is null
      and c.timestamp_creacion <= v_hasta
    group by 1
  loop
    -- Un corte ya hecho no se rehace: se respeta la primera foto.
    if exists (select 1 from compliance.cert_cortes_anuales k
               where k.client_slug = p_client_slug and k.anio = p_anio and k.finca_id = r.finca) then
      continue;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id, 'form_key', c.form_key, 'producer_id', c.producer_id,
             'timestamp_creacion', c.timestamp_creacion, 'content_hash', c.content_hash,
             'sello', c.audit_timestamp_seal) order by c.form_key, c.timestamp_creacion, c.id), '[]'::jsonb)
      into v_resp
    from compliance.cert_responses c
    where c.client_slug = p_client_slug and coalesce(c.finca_id, '') = r.finca
      and c.audit_sealed and c.deleted_at is null and c.timestamp_creacion <= v_hasta;

    select coalesce(jsonb_agg(e order by e->>'path'), '[]'::jsonb) into v_evid
    from (
      select distinct jsonb_build_object('path', f->>'path', 'sha256', f->>'sha256') as e
      from compliance.cert_responses c, jsonb_array_elements(coalesce(c.fotos, '[]'::jsonb)) f
      where c.client_slug = p_client_slug and coalesce(c.finca_id, '') = r.finca
        and c.audit_sealed and c.deleted_at is null and c.timestamp_creacion <= v_hasta
        and f ? 'path'
    ) x;

    select c.geom into v_geom
    from compliance.cert_responses c
    where c.client_slug = p_client_slug and coalesce(c.finca_id, '') = r.finca
      and c.audit_sealed and c.deleted_at is null and c.timestamp_creacion <= v_hasta and c.geom is not null
    order by c.timestamp_creacion desc, c.id desc limit 1;

    v_huella := encode(extensions.digest(jsonb_build_object(
      'client_slug', p_client_slug, 'anio', p_anio, 'finca_id', r.finca, 'fecha_corte', v_hasta,
      'geom', case when v_geom is null then null else public.st_asgeojson(v_geom)::jsonb end,
      'respuestas', v_resp, 'evidencias', v_evid)::text, 'sha256'), 'hex');

    insert into compliance.cert_cortes_anuales
      (client_slug, anio, finca_id, fecha_corte, geom, respuestas, evidencias, n_respuestas, n_evidencias,
       huella, conservar_hasta, creado_por)
    values
      (p_client_slug, p_anio, r.finca, v_hasta, v_geom, v_resp, v_evid, jsonb_array_length(v_resp),
       jsonb_array_length(v_evid), v_huella, (v_hasta + interval '5 years')::date, v_uid);
    v_n := v_n + 1;
  end loop;

  return jsonb_build_object('client_slug', p_client_slug, 'anio', p_anio, 'fecha_corte', v_hasta, 'cortes_nuevos', v_n);
end;
$$;
comment on function public.cert_corte_anual(text, integer) is
  'Toma la foto anual sellada de cada finca de una empresa (respuestas, polígono y huellas de evidencias). Idempotente.';
revoke all on function public.cert_corte_anual(text, integer) from public, anon;
grant execute on function public.cert_corte_anual(text, integer) to authenticated;

create or replace function public.cert_mis_cortes(p_client_slug text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', k.id, 'anio', k.anio, 'finca_id', k.finca_id, 'fecha_corte', k.fecha_corte,
           'n_respuestas', k.n_respuestas, 'n_evidencias', k.n_evidencias, 'huella', k.huella,
           'conservar_hasta', k.conservar_hasta,
           'geom', case when k.geom is null then null else public.st_asgeojson(k.geom)::jsonb end,
           'respuestas', k.respuestas, 'evidencias', k.evidencias)
         order by k.anio desc, k.finca_id), '[]'::jsonb)
  from compliance.cert_cortes_anuales k
  where k.client_slug = p_client_slug
    and auth.uid() is not null
    and public.fn_user_has_product_access(auth.uid(), p_client_slug, 'eudr')
$$;
comment on function public.cert_mis_cortes(text) is 'Cortes anuales de una empresa, para verlos o entregarlos a un auditor.';
revoke all on function public.cert_mis_cortes(text) from public, anon;
grant execute on function public.cert_mis_cortes(text) to authenticated;
