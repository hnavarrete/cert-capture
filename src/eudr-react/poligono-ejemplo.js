// Polígono de la DEMOSTRACIÓN. Hasta la v45 se entregaba también a las cuentas reales, rotulado «dibujado en campo»:
// un expediente podía llevar un lindero inventado. Desde la v46 solo sale en la demo, y si aparece en una captura
// guardada antes, el formulario lo señala y permite quitarlo.
export const POLIGONO_EJEMPLO = {
  type: 'Polygon',
  coordinates: [[[-79.46, -1.47], [-79.455, -1.47], [-79.455, -1.465], [-79.46, -1.465], [-79.46, -1.47]]]
}
const HUELLA = JSON.stringify(POLIGONO_EJEMPLO.coordinates)

/** ¿Este valor (texto u objeto GeoJSON) es el polígono de la demostración? */
export function esPoligonoEjemplo(valor) {
  if (!valor) return false
  const t = typeof valor === 'string' ? valor : JSON.stringify(valor)
  return t.replace(/\s/g, '').includes(HUELLA)
}
