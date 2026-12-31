// El respaldo, A LA VISTA (6-oct-2026). Una clienta cargó semanas y nada llegó al servidor: el fallo solo se
// escribía en la consola. Este aviso va fijo debajo de la barra superior, sin abrir nada: cuántas versiones están
// respaldadas en el servidor, cuántas esperan en el equipo y, si algo falla, la causa en lenguaje llano y qué hacer.
// Y el registro encadenado del formulario, verificado contra el servidor (cert_verificar_cadena).
import React, { useEffect, useRef, useState } from 'react'
import { Icono } from './eudr-react/CertForm.jsx'
import { verificarCadena } from './engine.js'
import { deLaCola } from './porSubir.js'

const WHATSAPP_VG = '593967216547'
const vers = n => (n === 1 ? 'versión' : 'versiones')

/**
 * Qué decir del respaldo. Función pura: la usan la barra y «Mi bóveda».
 * @param {object} p - { status (del motor), conSesion, demo, slug, email }
 * @returns {{ nivel:'ok'|'info'|'warn'|'err', icono, titulo, detalle, accion:null|'login'|'flush'|'finca', whatsapp?:string }}
 */
export function estadoRespaldo({ status = {}, conSesion, demo, slug, email, sinFincas = false, sinLeer = false, auditorias = 0 }) {
  if (sinLeer) {
    return {
      nivel: 'err', icono: 'report_problem', accion: null,
      titulo: 'No se pudo leer lo guardado en este equipo',
      detalle: 'No se sabe si falta algo por respaldar. Cierra las otras pestañas de la app y vuelve a abrirla. No borres los datos del navegador.'
    }
  }
  const pend = (status.pending || 0) + (status.failed || 0)
  const ok = status.synced || 0
  const e = status.lastError || null
  const enEquipo = pend ? `${pend} ${vers(pend)} solo en este equipo.` : ''
  if (!conSesion) {
    return {
      nivel: 'warn', icono: 'lock', accion: 'login',
      titulo: demo ? 'Modo demo: lo que guardes queda solo en este equipo' : 'Inicia sesión para respaldar en el servidor',
      detalle: (demo ? 'Inicia sesión para respaldar en el servidor. ' : '') + (enEquipo || 'Nada se envía al servidor sin una cuenta.')
    }
  }
  if (status.offline || (e && e.tipo === 'sin_red')) {
    return {
      nivel: pend ? 'warn' : 'info', icono: 'hourglass_top', accion: status.offline ? null : 'flush',
      titulo: 'Sin conexión: se respaldará al volver',
      detalle: pend ? `${pend} ${vers(pend)} ${pend === 1 ? 'espera' : 'esperan'} en este equipo; no se ${pend === 1 ? 'pierde' : 'pierden'}.` : 'Lo que guardes se respaldará al volver la señal.'
    }
  }
  /* 🔴 21-dic-2026: la cuenta existe pero no tiene ninguna finca. «Elige tu finca» no servía: no hay cuál elegir. */
  if (sinFincas) {
    const msg = `Hola, soy ${email || 'un usuario de Certificaciones'}. Mi cuenta no tiene una finca asignada y no puedo respaldar en el servidor.`
    return {
      nivel: 'warn', icono: 'report_problem', accion: null,
      titulo: 'Tu cuenta aún no tiene una finca: lo que guardes queda solo en este equipo',
      detalle: 'Crea tu finca en el visor con esta misma cuenta, o pide que te la asignen. ' + enEquipo,
      visor: 'https://visor.visiongeografica.com',
      whatsapp: `https://wa.me/${WHATSAPP_VG}?text=${encodeURIComponent(msg)}`
    }
  }
  if (!slug || (e && e.tipo === 'sin_finca')) {
    return {
      nivel: 'warn', icono: 'report_problem', accion: 'finca',
      titulo: 'Elige tu finca para respaldar',
      detalle: 'Arriba, en «Contexto del levantamiento». ' + (enEquipo || 'Sin finca no hay a dónde respaldar.')
    }
  }
  if (e && e.tipo === 'sin_permiso') {
    const msg = `Hola, soy ${email || 'un usuario de Certificaciones'}. Mi cuenta no tiene permiso de escritura en la finca ${slug}: no puedo respaldar en el servidor.`
    return {
      nivel: 'err', icono: 'report_problem', accion: 'flush',
      titulo: 'Tu cuenta no tiene permiso de escritura en esta finca: avisa a Visión Geográfica',
      detalle: (enEquipo || '') + ' Lo guardado no se pierde mientras tanto.',
      whatsapp: `https://wa.me/${WHATSAPP_VG}?text=${encodeURIComponent(msg)}`
    }
  }
  if (e && e.tipo === 'sin_sesion') {
    return {
      nivel: 'err', icono: 'lock', accion: 'login',
      titulo: 'Tu sesión venció: vuelve a iniciar sesión para respaldar',
      detalle: enEquipo || 'Lo guardado sigue en este equipo.'
    }
  }
  if (e && pend) {
    return {
      nivel: 'err', icono: 'report_problem', accion: 'flush',
      titulo: 'No se pudo respaldar en el servidor',
      detalle: `Motivo: ${e.mensaje || 'sin detalle'}. ${enEquipo} Se vuelve a intentar sola; también puedes tocar «Respaldar ahora».`
    }
  }
  if (pend) {
    return {
      nivel: 'info', icono: 'hourglass_top', accion: 'flush',
      titulo: `${pend} ${vers(pend)} por respaldar`,
      detalle: 'Se suben solas al servidor, con sus evidencias.'
    }
  }
  if (auditorias) {
    return {
      nivel: 'info', icono: 'hourglass_top', accion: null,
      titulo: `${auditorias} ${auditorias === 1 ? 'auditoría firmada' : 'auditorías firmadas'} por enviar`,
      detalle: 'Se envía al abrir «Mis auditorías» con señal. Lo demás está respaldado.'
    }
  }
  return {
    nivel: 'ok', icono: 'cloud_done', accion: null,
    titulo: ok ? 'Todo respaldado en el servidor' : 'Listo para respaldar',
    detalle: ok ? 'Lo que guardes se sube solo al servidor, con sus evidencias.' : 'Cada guardado se sube solo al servidor, con sus evidencias.'
  }
}

/** La barra de respaldo, fija debajo de la barra superior. */
export function RespaldoAviso({ status = {}, conSesion, demo, slug, email, sinFincas, porPasar = 0, cola, onPasar, onFlush, onLogin, onElegirFinca }) {
  const sinLeer = !!cola?.sinLeer, auditorias = cola ? deLaCola(cola, 'auditorias') : 0
  const caja = useRef(null)
  const [respaldando, setRespaldando] = useState(false)
  const base = estadoRespaldo({ status, conSesion, demo, slug, email, sinFincas, sinLeer, auditorias })
  // el rechazo no es por el permiso de esta finca: es que lo guardado lleva la marca de otra (21-dic-2026)
  const s = !sinLeer && porPasar && slug && (base.nivel === 'err' || base.accion === 'finca') && !status.offline
    ? { nivel: 'warn', icono: 'report_problem', accion: null,
        titulo: `${porPasar} ${vers(porPasar)} ${porPasar === 1 ? 'se guardó' : 'se guardaron'} con otra finca o sin finca`,
        detalle: `Si ${porPasar === 1 ? 'es' : 'son'} de «${slug}», ${porPasar === 1 ? 'pásala' : 'pásalas'} a esta finca y se ${porPasar === 1 ? 'respalda' : 'respaldan'} en el servidor.` }
    : base
  const pend = (status.pending || 0) + (status.failed || 0)
  const ok = status.synced || 0
  const respaldar = async () => {
    if (!onFlush) return
    setRespaldando(true)
    try { await onFlush() } catch {} finally { setRespaldando(false) }
  }
  return (<>
    {conSesion ? <PorSubirFijo cola={cola} caja={caja} /> : null}
    <div ref={caja} className={'respaldo ' + s.nivel} role={s.nivel === 'err' || s.nivel === 'warn' ? 'alert' : 'status'} aria-live="polite" data-respaldo={s.nivel}>
      <Icono n={s.icono} className="respaldo-ic" />
      <div className="respaldo-txt">
        <strong>{s.titulo}</strong>
        <span>{s.detalle}</span>
      </div>
      <div className="respaldo-cifras" aria-label="Estado del respaldo">
        <span className="cifra ok" title="Versiones respaldadas en el servidor">{sinLeer ? '—' : ok} {ok === 1 && !sinLeer ? 'respaldada' : 'respaldadas'}</span>
        <span className={'cifra ' + (pend || sinLeer ? 'pend' : 'cero')} title="Versiones que esperan en este equipo">{sinLeer ? 'sin contar' : `${pend} ${pend === 1 ? 'pendiente' : 'pendientes'}`}</span>
        {auditorias ? <span className="cifra pend" title="Auditorías internas firmadas que esperan señal">{auditorias} por enviar</span> : null}
      </div>
      <div className="respaldo-acc">
        {s.accion === 'login' ? <button type="button" className="respaldo-btn" onClick={onLogin}>Iniciar sesión</button> : null}
        {s.accion === 'finca' && onElegirFinca ? <button type="button" className="respaldo-btn" onClick={onElegirFinca}>Elegir finca</button> : null}
        {porPasar && slug && onPasar ? (
          <button type="button" className="respaldo-btn" onClick={onPasar}>
            Pasar {porPasar} {vers(porPasar)} a {slug}
          </button>
        ) : null}
        {s.visor ? <a className="respaldo-btn" href={s.visor} target="_blank" rel="noopener noreferrer">Crear mi finca</a> : null}
        {s.whatsapp ? <a className="respaldo-btn sec" href={s.whatsapp} target="_blank" rel="noopener noreferrer">Avisar por WhatsApp</a> : null}
        {s.accion === 'flush' ? (
          <button type="button" className="respaldo-btn" onClick={respaldar} disabled={respaldando}>
            {respaldando ? 'Respaldando…' : 'Respaldar ahora'}
          </button>
        ) : null}
      </div>
    </div>
  </>)
}

/** Lo que falta por subir, siempre a la vista: aparece cuando la barra queda fuera de la pantalla al bajar por el formulario. */
function PorSubirFijo({ cola, caja }) {
  const [barraVisible, setBarraVisible] = useState(true)
  useEffect(() => {
    if (!caja.current || typeof IntersectionObserver === 'undefined') return
    const o = new IntersectionObserver(([e]) => setBarraVisible(e.isIntersecting))
    o.observe(caja.current)
    return () => o.disconnect()
  }, [caja])
  if (barraVisible || !cola || !(cola.sinLeer || cola.total)) return null
  return (
    <button type="button" className={'por-subir-fijo' + (cola.sinLeer ? ' err' : '')} onClick={() => caja.current?.scrollIntoView({ block: 'center' })}
      aria-label={(cola.sinLeer ? 'No se pudo leer lo guardado' : `${cola.total} por subir`) + ': ver el respaldo'}>
      <Icono n={cola.sinLeer ? 'report_problem' : 'cloud_upload'} />{cola.sinLeer ? 'Sin leer' : `${cola.total} por subir`}
    </button>
  )
}

/**
 * Integridad del registro encadenado de un formulario, verificada en el servidor.
 * 🔴 Frase permitida: «registro encadenado propio, verificable contra sí mismo». Nunca «inalterable», «a prueba de
 * fraude» ni «certificado»: la cadena prueba que lo guardado no cambió después, no que sea verdad.
 */
export function IntegridadCadena({ formKey, refrescar }) {
  const [r, setR] = useState(null)
  useEffect(() => {
    let on = true
    if (!formKey) return
    verificarCadena(formKey).then(x => { if (on) setR(x) }).catch(() => { if (on) setR(null) })
    return () => { on = false }
  }, [formKey, refrescar])
  if (!r || r.motivo || r.error) return null
  if (!r.total) {
    return (
      <div className="cadena vacia" data-cadena="vacia">
        <Icono n="link" />
        <span>Registro encadenado: este formulario aún no tiene versiones en el servidor.</span>
      </div>
    )
  }
  if (r.ok) {
    return (
      <div className="cadena ok" data-cadena="ok">
        <Icono n="verified" />
        <span><strong>Registro encadenado: íntegro ({r.total} {vers(r.total)})</strong>
          <small>Registro encadenado propio, verificable contra sí mismo.</small></span>
      </div>
    )
  }
  return (
    <div className="cadena roto" role="alert" data-cadena="roto">
      <Icono n="report_problem" />
      <span><strong>Registro encadenado: no cuadra a partir de una versión ({String(r.broken_at || '').slice(0, 8)}) de {r.total}</strong>
        <small>Registro encadenado propio, verificable contra sí mismo: una versión guardada no coincide con su sello. Avisa a Visión Geográfica.</small></span>
    </div>
  )
}
