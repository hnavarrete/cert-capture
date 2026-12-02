// Forma de un formulario dentro de src/schemas.bundle.json. La usan update-bundle.mjs (paquete público) y
// sql-formularios-propios.mjs (formularios propios de una empresa, que van al servidor y nunca al paquete).

// ── Transformar un schema fuente al shape del bundle ───────────────────────
export function aShapeBundle(s) {
  const nCampos = (s.secciones || []).reduce((a, sec) => a + (sec.campos?.length || 0), 0)
  const nCP = (s.secciones || []).reduce((a, sec) => a + (sec.campos || []).filter(c => c.tipo === 'control_point').length, 0)
  return {
    form_key: s.form_key,
    certificacion: s.certificacion,
    cultivo: s.cultivo ?? null,
    titulo: s.titulo,
    descripcion: s.descripcion,
    schema_version: s.schema_version ?? 1,
    es_compartido: !!s.es_compartido,
    es_custom: !!s.es_custom,
    programa_owner: s.programa_owner ?? null,
    legacy: !!s.legacy,
    superseded_by: s.superseded_by ?? null,
    icono: s.icono ?? null,
    validation_status: s._meta?.validation_status ?? null,
    fuente_normativa: s._meta?.fuente_normativa ?? null,
    disclaimer: s._meta?.disclaimer ?? null,
    reglas_validacion: s._meta?.reglas_validacion ?? undefined,
    formato_coordenadas: s._meta?.formato_coordenadas ?? undefined,
    interoperabilidad: s._meta?.interoperabilidad ?? undefined,
    flujo: s._meta?.flujo ?? undefined,
    secciones: (s.secciones || []).map(sec => {
      const o = { key: sec.key, titulo: sec.titulo }
      if (sec.descripcion) o.descripcion = sec.descripcion
      o.repetible = !!sec.repetible
      o.campos = sec.campos || []
      return o
    }),
    n_campos: nCampos,
    n_control_points: nCP
  }
}
