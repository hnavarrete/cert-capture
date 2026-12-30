"""El polígono de ejemplo es SOLO de la demostración (29-dic-2026).

Hasta la v45, «Conectar polígono del visor» entregaba a cualquier cuenta el mismo rectángulo de ejemplo, rotulado
«dibujado en campo». Mismo arnés que respaldo_servidor.py: sin cuentas reales y sin escribir en producción.

Casos: (m1) demo: frase sin «piloto» y polígono rotulado de ejemplo · (m2) cuenta real: sin botón ni polígono, con
el aviso, y se guarda y respalda igual · (m3) cuenta real con el ejemplo guardado antes: se señala y se puede quitar.
Uso:  npx vite build  y luego  python pruebas/poligono_ejemplo.py
"""
import json, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright
import respaldo_servidor as rs
from respaldo_servidor import Servidor, caso, abrir, esperar_barra

FRASE = 'En esta demostración, el polígono de la finca es de ejemplo.'
EJEMPLO = {'type': 'Polygon', 'coordinates': [[[-79.46, -1.47], [-79.455, -1.47], [-79.455, -1.465], [-79.46, -1.465], [-79.46, -1.47]]]}


def al_poligono(p):
    p.get_by_role('button', name='EU Deforestation Regulation').first.click()
    p.locator('button:has-text("Polígono GPS del predio")').first.click()
    p.wait_for_selector('.vg-certform-head', timeout=15000)
    p.get_by_text('Geometría del predio').first.click()
    sel = p.get_by_label('Tipo de geometría').first
    if not sel.input_value():
        sel.select_option('polygon')
    p.locator('.vg-poly').first.wait_for(timeout=8000)
    return p.locator('.vg-poly').first


def valor(caja):
    return caja.locator('input[type=hidden]').first.input_value()


def m1(pw):
    nav, p = abrir(pw, Servidor(), sesion=False, demo=True)
    try:
        p.locator('header.topbar').wait_for(timeout=15000)
        p.get_by_text(FRASE).wait_for(timeout=8000)
        sin_piloto = 'piloto' not in p.locator('body').inner_text().lower()
        rs.captura(p, 'm1-contexto-demo.png')
        c = al_poligono(p)
        c.get_by_role('button', name='Conectar polígono del visor').click()
        c.get_by_text('Polígono de ejemplo conectado').wait_for(timeout=8000)
        caso('(m1) demo: frase nueva y polígono de ejemplo', sin_piloto and '-79.455' in valor(c), f'sin «piloto»={sin_piloto} · «{c.locator("small").inner_text()}»')
    finally:
        nav.close()


def m2(pw, demo=False):
    s = Servidor()
    nav, p = abrir(pw, s, demo=demo)   # con ?demo=1 y sesión, manda la cuenta
    try:
        p.locator('header.topbar').wait_for(timeout=15000)
        frase = p.get_by_text(FRASE).count()
        c = al_poligono(p)
        botones, texto = c.locator('button').count(), c.locator('small').inner_text()
        c.screenshot(path=rs.os.path.join(rs.CAPTURAS, 'm2-cuenta-real.png'))
        p.get_by_role('button', name='Guardar (offline)').click()
        esperar_barra(p, '1 respaldada')
        d = json.dumps(s.payloads[-1])
        caso(f'(m2) cuenta real{" por ?demo=1" if demo else ""}: sin ejemplo y se guarda igual', not frase and not botones and not valor(c) and '-79.455' not in d,
             f'botones={botones} · «{texto}» · respaldos={len(s.payloads)}')
    finally:
        nav.close()


def m3(pw):
    s = Servidor()
    nav, p = abrir(pw, s, sesion=False, demo=True)
    try:
        # 1) queda guardado en el equipo desde la demo; 2) la misma persona entra con su cuenta
        c = al_poligono(p)
        c.get_by_role('button', name='Conectar polígono del visor').click()
        c.get_by_text('Polígono de ejemplo conectado').wait_for(timeout=8000)
        p.get_by_role('button', name='Guardar (offline)').click()
        p.wait_for_timeout(1500)
        p.evaluate('([k, v]) => localStorage.setItem(k, v)', [rs.CLAVE_SESION, json.dumps(rs.sesion_de_prueba())])
        p.goto(rs.APP)
        p.locator('header.topbar').wait_for(timeout=15000)
        c = al_poligono(p)
        c.get_by_text('Este polígono es de ejemplo').wait_for(timeout=8000)
        antes = '-79.455' in valor(c)
        c.screenshot(path=rs.os.path.join(rs.CAPTURAS, 'm3-ejemplo-viejo.png'))
        c.get_by_role('button', name='Quitar el polígono de ejemplo').click()
        p.wait_for_timeout(300)
        limpio = valor(c) == '' and c.locator('input[type=hidden]').nth(1).input_value() == ''
        p.get_by_role('button', name='Guardar (offline)').click()
        p.wait_for_timeout(2500)
        caso('(m3) ejemplo guardado antes: se señala y se quita', antes and limpio and s.payloads and '-79.455' not in json.dumps(s.payloads[-1]),
             f'avisado={antes} · quitado={limpio} · última versión enviada sin ejemplo; envíos={len(s.payloads)}')
    finally:
        nav.close()


def main():
    rs.os.makedirs(rs.CAPTURAS, exist_ok=True)
    preview = subprocess.Popen(f'npx vite preview --port {rs.PUERTO} --strictPort', cwd=rs.AQUI, shell=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(rs.APP, timeout=1); break
            except Exception:
                time.sleep(0.5)
        with sync_playwright() as pw:
            for prueba in (m1, m2, lambda x: m2(x, demo=True), m3):
                try:
                    prueba(pw)
                except Exception as e:
                    caso(getattr(prueba, '__name__', 'prueba'), False, f'excepción: {str(e)[:400]}')
    finally:
        subprocess.run(f'taskkill /T /F /PID {preview.pid}', shell=True, capture_output=True)
    fallas = [r for r in rs.RESULTADOS if not r[1]]
    print(f'\n{len(rs.RESULTADOS) - len(fallas)} de {len(rs.RESULTADOS)} correctas')
    sys.exit(1 if fallas else 0)


if __name__ == '__main__':
    main()
