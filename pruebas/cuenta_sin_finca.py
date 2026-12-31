"""Cuenta sin finca, rescate de lo marcado con otra finca y copia del equipo (21-dic-2026).
Misma base que respaldo_servidor.py: todo Supabase se intercepta, nada sale a la red real.
Uso: npx vite build && python pruebas/cuenta_sin_finca.py"""
import base64, json, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright
import respaldo_servidor as R
from respaldo_servidor import Servidor, abrir, abrir_formulario, guardar_con_evidencia, barra, esperar_barra, captura, caso, FINCA, MUESTRA_PDF

INVENTADA = 'mi finca escrita a mano'
RECHAZO = (403, {'code': '42501', 'details': None, 'hint': None, 'message': f'sin grant eudr de escritura para el client_slug {INVENTADA}'})


class ConFincas(Servidor):
    """my_products contesta con las fincas de `self.fincas`; el servidor solo acepta esas, como la base real."""
    def __init__(self, fincas):
        super().__init__(upsert=lambda p, n: (200, '"11111111-1111-4111-8111-%012d"' % n) if p.get('client_slug') == FINCA else RECHAZO)
        self.fincas = fincas

    def atender(self, route):
        if '/rest/v1/rpc/my_products' in route.request.url:
            return route.fulfill(status=200, content_type='application/json',
                                 body=json.dumps([{'product': 'eudr', 'client_slugs': self.fincas, 'role': 'producer_admin', 'module_flags': []}]))
        return super().atender(route)


def sin_finca(pw):
    s = ConFincas([])
    nav, p = abrir(pw, s, slug=INVENTADA)
    try:
        esperar_barra(p, 'aún no tiene una finca')
        apagado = p.locator('#campo-finca').is_disabled()
        abrir_formulario(p); guardar_con_evidencia(p)
        esperar_barra(p, '1 pendiente')
        p.wait_for_timeout(1500)
        nivel, txt = barra(p)
        captura(p, 'h-cuenta-sin-finca.png')
        caso('(h1) cuenta sin finca: se dice y no se intenta', nivel == 'warn' and apagado and not s.payloads and not s.subidas,
             f'barra «{txt}» · campo apagado={apagado} · intentos={len(s.payloads) + len(s.subidas)}')
        # 23-dic-2026: una captura de OTRA cuenta en el mismo teléfono no sale en la copia de esta cuenta
        p.evaluate("""() => new Promise((ok, mal) => { const q = indexedDB.open('vg-cert-capture-00000000-0000-4000-8000-000000000001'); q.onerror = mal;
            q.onsuccess = () => { const t = q.result.transaction('cert_responses', 'readwrite');
              t.objectStore('cert_responses').add({ local_id: 'ajena-1', form_key: 'x', sync_status: 'pending', created_at: new Date().toISOString(),
                Email_Usuario: 'otra.persona@ejemplo.test', data: {} });
              t.objectStore('cert_responses').add({ local_id: 'traida-por-otra', form_key: 'x', sync_status: 'synced', created_at: new Date().toISOString(),
                Email_Usuario: null, desde_servidor: true, traida_por: 'otra.persona@ejemplo.test', company_id: 'finca-ajena', data: {} });
              t.oncomplete = () => ok(); t.onerror = mal } })""")
        p.get_by_role('button', name='Mi bóveda').first.click()
        with p.expect_download() as d:
            p.get_by_role('button', name='Descargar copia de este equipo').click()
        c = json.load(open(d.value.path(), encoding='utf-8'))
        original = open(MUESTRA_PDF, 'rb').read()
        igual = len(c['evidencias']) == 1 and base64.b64decode(c['evidencias'][0]['archivo'].split(',', 1)[1]) == original
        p.wait_for_timeout(300)
        p.screenshot(path=R.os.path.join(R.CAPTURAS, 'h-boveda-copia.png'))
        ajenas = [v for v in c['versiones'] if v.get('Email_Usuario') == 'otra.persona@ejemplo.test' or v.get('traida_por') == 'otra.persona@ejemplo.test']
        caso('(h2b) la copia no se lleva lo de otra cuenta del mismo teléfono', not ajenas, f'ajenas en la copia={len(ajenas)}')
        caso('(h2) copia del equipo completa', len(c['versiones']) == 1 and igual and 'sec_3.fv_smart_03_02.estado' in c['versiones'][0]['data'],
             f'{d.value.suggested_filename} · versiones={len(c["versiones"])} · evidencia idéntica byte a byte={igual}')
        # las dos filas inyectadas se quitan: la de «traída del servidor» cuenta como respaldada y adelantaría la espera de (h3)
        p.evaluate("""() => new Promise((ok, mal) => { const q = indexedDB.open('vg-cert-capture-00000000-0000-4000-8000-000000000001'); q.onerror = mal;
            q.onsuccess = () => { const t = q.result.transaction('cert_responses', 'readwrite'), st = t.objectStore('cert_responses');
              st.openCursor().onsuccess = e => { const c = e.target.result; if (!c) return;
                if (['ajena-1', 'traida-por-otra'].includes(c.value.local_id)) c.delete(); c.continue() };
              t.oncomplete = () => ok(); t.onerror = mal } })""")
        s.fincas = [FINCA]
        p.reload()
        p.locator('select#campo-finca').select_option(FINCA)
        esperar_barra(p, '1 respaldada')
        caso('(h3) al asignarle finca, lo guardado sube solo', len(s.payloads) == 1 and s.payloads[0]['client_slug'] == FINCA and len(s.subidas) == 1,
             f'client_slug={s.payloads[0]["client_slug"]} · evidencias subidas={len(s.subidas)}')
    finally:
        nav.close()


def marcada_con_otra(pw, ajena=False):
    s = ConFincas([INVENTADA])   # así quedó lo guardado con la versión anterior: marcado con lo escrito a mano
    nav, p = abrir(pw, s, slug=INVENTADA)
    try:
        abrir_formulario(p); guardar_con_evidencia(p)
        esperar_barra(p, 'no tiene permiso')
        hash1 = s.payloads[-1]['audit_hash']
        if ajena:
            p.evaluate("""() => new Promise((ok, mal) => { const a = indexedDB.open('vg-cert-capture-00000000-0000-4000-8000-000000000001'); a.onerror = mal; a.onsuccess = () => {
              const t = a.result.transaction('cert_responses', 'readwrite'), o = t.objectStore('cert_responses'), q = o.getAll()
              q.onsuccess = () => { for (const r of q.result) { r.Email_Usuario = 'otra@persona.test'; o.put(r) } }; t.oncomplete = () => ok() } })""")
        s.fincas = [FINCA]; s.payloads.clear(); s.subidas.clear()
        p.reload()
        p.locator('select#campo-finca').select_option(FINCA)
        p.wait_for_timeout(2500)
        boton = p.locator('.respaldo .respaldo-btn', has_text='Pasar 1')
        if ajena:
            caso('(i2) lo de otra persona no se ofrece pasar', boton.count() == 0, f'botones={boton.count()}')
            return
        solo_dar_finca = all(x['client_slug'] != FINCA for x in s.payloads)
        captura(p, 'i-pasar-a-mi-finca.png')
        s.payloads.clear(); s.subidas.clear()
        p.once('dialog', lambda d: d.accept())
        boton.click()
        esperar_barra(p, '1 respaldada')
        x = s.payloads[-1]
        caso('(i1) lo marcado con otra finca se pasa y sube', solo_dar_finca and x['client_slug'] == FINCA and x['audit_hash'] == hash1
             and x['fotos'][0]['path'].startswith(FINCA + '/') and len(s.subidas) == 1,
             f'dar la finca sin pasar no bastaba={solo_dar_finca} · client_slug={x["client_slug"]} · misma huella={x["audit_hash"] == hash1}')
    finally:
        nav.close()


def demo_sin_finca(pw):
    # 31-dic-2026 (QA): demostración sin elegir finca, luego se entra con una cuenta y se elige la finca
    s = ConFincas([FINCA])
    nav, p = abrir(pw, s, sesion=False, slug='', demo=True)
    try:
        abrir_formulario(p); guardar_con_evidencia(p); p.wait_for_timeout(1000)
        p.evaluate(f"s => localStorage.setItem('{R.CLAVE_SESION}', s)", json.dumps(R.sesion_de_prueba()))
        p.goto(R.APP)
        p.locator('select#campo-finca').select_option(FINCA)
        boton = p.locator('.respaldo .respaldo-btn', has_text='Pasar 1'); boton.wait_for(timeout=15000)
        nivel, txt = barra(p); antes = len(s.payloads)
        captura(p, 'j-demo-sin-finca.png')
        p.once('dialog', lambda d: d.accept()); boton.click()
        esperar_barra(p, '1 respaldada')
        caso('(j1) lo de la demostración sin finca se pasa y sube', 'sin finca' in txt and antes == 0 and s.payloads[-1]['client_slug'] == FINCA and len(s.subidas) == 1,
             f'barra «{txt[:90]}» · antes de aceptar={antes} · evidencias={len(s.subidas)}')
    finally:
        nav.close()


def senal_de_privacidad(pw):
    nav = pw.chromium.launch(); quien = {}
    for gpc in (False, True):
        ctx = nav.new_context(service_workers='block'); vistas = []
        ctx.route('**/*', lambda r: (vistas.append(r.request.url), r.abort())[1] if 'localhost' not in r.request.url else r.continue_())
        if gpc: ctx.add_init_script("Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true })")
        p = ctx.new_page(); p.goto(R.APP); p.wait_for_timeout(1500)
        quien[gpc] = sum('googletagmanager.com' in u or 'google-analytics.com' in u for u in vistas)
    nav.close()
    caso('(k1) con Global Privacy Control no se pide Google Analytics', quien[True] == 0 and quien[False] > 0, f'sin la señal={quien[False]} · con la señal={quien[True]}')


prev = subprocess.Popen(f'npx vite preview --port {R.PUERTO} --strictPort', cwd=R.AQUI, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(60):
        try:
            urllib.request.urlopen(R.APP, timeout=1); break
        except Exception:
            time.sleep(0.5)
    with sync_playwright() as pw:
        for n, f in (('h', sin_finca), ('i1', marcada_con_otra), ('i2', lambda q: marcada_con_otra(q, True)), ('j', demo_sin_finca), ('k', senal_de_privacidad)):
            try:
                f(pw)
            except Exception as e:
                caso(n, False, f'excepción: {str(e)[:400]}')
finally:
    subprocess.run(f'taskkill /T /F /PID {prev.pid}', shell=True, capture_output=True)
malas = [r for r in R.RESULTADOS if not r[1]]
print(f'\n{len(R.RESULTADOS) - len(malas)} de {len(R.RESULTADOS)} correctas')
sys.exit(1 if malas else 0)
