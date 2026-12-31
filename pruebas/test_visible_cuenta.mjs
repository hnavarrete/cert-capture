// Teléfono compartido (23-dic-2026): qué ve cada cuenta de la base local. Uso: node pruebas/test_visible_cuenta.mjs
import { visibleParaCuenta as v } from '../src/eudr-react/capture/cert-offline-engine.js'
const yo = 'yo@ejemplo.test', otra = 'otra@ejemplo.test'
const casos = [
  ['lo mío sin finca, sin finca elegida', v({ Email_Usuario: yo }, { email: yo }), true],
  ['lo de otra cuenta sin finca, sin finca elegida', v({ Email_Usuario: otra }, { email: yo }), false],
  ['lo de otra cuenta CON finca, sin finca elegida', v({ Email_Usuario: otra, company_id: 'f1' }, { email: yo }), false],
  ['lo de otra cuenta de MI finca elegida (equipo de la finca)', v({ Email_Usuario: otra, company_id: 'f1' }, { email: yo, company_id: 'f1' }), true],
  ['lo de otra cuenta de OTRA finca', v({ Email_Usuario: otra, company_id: 'f2' }, { email: yo, company_id: 'f1' }), false],
  ['lo de otra cuenta sin finca, con finca elegida', v({ Email_Usuario: otra }, { email: yo, company_id: 'f1' }), false],
  ['traído del servidor por mí', v({ desde_servidor: true, traida_por: yo, company_id: 'f1' }, { email: yo }), true],
  ['traído del servidor por otra, sin finca elegida', v({ desde_servidor: true, traida_por: otra, company_id: 'f1' }, { email: yo }), false],
  ['traído por otra, sin autor anotado (viejo)', v({ desde_servidor: true, company_id: 'f1' }, { email: yo }), false],
  ['demostración', v({ Email_Usuario: 'demo@vg.local' }, { email: 'demo@vg.local' }), true],
  ['demostración con la finca de otra cuenta escrita', v({ Email_Usuario: otra, company_id: 'f1' }, { email: 'demo@vg.local', company_id: 'f1' }), false],
  ['sin cuenta: lo de otra cuenta', v({ Email_Usuario: otra }, {}), false],
  ['sin cuenta: lo sin autor', v({}, {}), true],
]
let bien = 0
for (const [n, obt, esp] of casos) { const ok = obt === esp; bien += ok; console.log(ok ? 'OK   ' : 'FALLA', n, ok ? '' : `(dio ${obt})`) }
console.log(`${bien} de ${casos.length} correctas`); process.exit(bien === casos.length ? 0 : 1)
