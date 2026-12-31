// Lo que falta por subir desde este equipo, en un solo número (31-dic-2026). Usa el contador común de VG (src/comun):
// si una de las colas no se pudo leer, el total queda sin número. Antes un fallo de lectura se veía como «0 pendientes».
import { useEffect, useSyncExternalStore } from 'react'
import { crearPendientes } from './comun/pendientes.js'
import { engine, sinRespaldar } from './engine.js'
import { contarPorEnviar } from './qms-auditoria.js'

export const porSubir = crearPendientes()
porSubir.registrar({
  id: 'respuestas', nombre: { uno: 'versión', varios: 'versiones' },
  contar: sinRespaldar, suscribir: avisar => engine.onStatus(avisar)
})

/** Cantidad que espera en una cola (0 si no hay o no se pudo contar: eso lo dice `total === null`). */
export const deLaCola = (estado, id) => estado.fuentes.find(f => f.id === id)?.porSubir || 0

/** «2 versiones y 1 auditoría firmada» */
export const enPalabras = estado => estado.fuentes.filter(f => f.porSubir)
  .map(f => `${f.porSubir} ${f.porSubir === 1 ? f.nombre.uno : f.nombre.varios}`).join(' y ')

/** @param {string|undefined} cuenta id de la cuenta abierta; las auditorías firmadas viven en la base de cada cuenta. */
export function usePorSubir(cuenta) {
  const estado = useSyncExternalStore(porSubir.suscribir, porSubir.estado)
  useEffect(() => {
    if (!cuenta) return
    return porSubir.registrar({
      id: 'auditorias', nombre: { uno: 'auditoría firmada', varios: 'auditorías firmadas' }, contar: () => contarPorEnviar(cuenta)
    })
  }, [cuenta])
  const sinLeer = estado.leido && estado.total === null
  useEffect(() => {   // no se pudo leer: se vuelve a intentar sola
    if (!sinLeer) return
    const t = setInterval(() => porSubir.avisar(), 5000)
    return () => clearInterval(t)
  }, [sinLeer])
  return { ...estado, sinLeer }
}
