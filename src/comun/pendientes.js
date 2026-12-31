// COPIA SIN CAMBIOS de @vgsdk/sync-engine 1.2.0, dist/pendientes/pendientes.js (dueña: #11). No se edita aquí.
// Se copia, como prevé el paquete, porque instalarlo suma Firebase entero al package-lock y esta app no lo usa.
// src/pendientes/pendientes.ts
var unir = (l) => l.length < 2 ? l[0] ?? "" : `${l.slice(0, -1).join(", ")} y ${l[l.length - 1]}`;
function enumerar(fuentes, campo) {
  const con = fuentes.filter((f) => f.contada && f[campo] > 0);
  return {
    n: con.reduce((s, f) => s + f[campo], 0),
    frase: unir(con.map((f) => `${f[campo]} ${f[campo] === 1 ? f.nombre.uno : f.nombre.varios}`))
  };
}
function textoPendientes(e) {
  if (!e.leido) return "Contando lo pendiente\u2026";
  if (!e.fuentes.length) return "No se pudo contar lo pendiente";
  const lineas = [];
  const s = enumerar(e.fuentes, "subiendo");
  if (s.n) lineas.push(`Subiendo ${s.frase}`);
  const p = enumerar(e.fuentes, "porSubir");
  if (p.n) lineas.push(`${p.n === 1 ? "Falta" : "Faltan"} ${p.frase} por subir`);
  const x = enumerar(e.fuentes, "conError");
  if (x.n) {
    lineas.push(`${x.frase} ${x.n === 1 ? "no se pudo subir y requiere" : "no se pudieron subir y requieren"} revisi\xF3n`);
  }
  const t = enumerar(e.fuentes, "soloEnTelefono");
  if (t.n) lineas.push(`${t.frase} ${t.n === 1 ? "queda" : "quedan"} solo en este tel\xE9fono`);
  if (e.sinContar.length) lineas.push(`No se pudo contar: ${unir(e.sinContar)}`);
  return lineas.length ? lineas.join(". ") : "Todo subido";
}
function aMs(v) {
  if (v === null || v === void 0) return null;
  const ms = v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}
var menor = (a, b) => a === null ? b : b === null ? a : Math.min(a, b);
function cantidad(v) {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error("conteo inv\xE1lido");
  return v;
}
async function contarUna(f, plazoMs) {
  const base = {
    id: f.id,
    nombre: f.nombre,
    contada: false,
    masAntiguo: null,
    porSubir: 0,
    subiendo: 0,
    conError: 0,
    soloEnTelefono: 0
  };
  let reloj;
  try {
    const crudo = await Promise.race([
      Promise.resolve().then(() => f.contar()),
      new Promise((_, mal) => {
        reloj = setTimeout(() => mal(new Error("plazo vencido")), plazoMs);
      })
    ]);
    const c = typeof crudo === "number" ? { porSubir: crudo } : crudo;
    return {
      ...base,
      contada: true,
      porSubir: cantidad(c.porSubir),
      subiendo: cantidad(c.subiendo ?? 0),
      conError: cantidad(c.conError ?? 0),
      soloEnTelefono: cantidad(c.soloEnTelefono ?? 0),
      ...c.bytes === void 0 ? null : { bytes: c.bytes },
      masAntiguo: aMs(c.masAntiguo)
    };
  } catch {
    return base;
  } finally {
    if (reloj !== void 0) clearTimeout(reloj);
  }
}
function armar(leido, fuentes) {
  const suma = (k) => fuentes.reduce((s, f) => s + f[k], 0);
  const sinContar = fuentes.filter((f) => !f.contada).map((f) => f.nombre.varios);
  const completo = leido && fuentes.length > 0 && sinContar.length === 0;
  const porSubir = suma("porSubir");
  const subiendo = suma("subiendo");
  const conError = suma("conError");
  const soloEnTelefono = suma("soloEnTelefono");
  const conBytes = fuentes.filter((f) => f.bytes !== void 0);
  const e = {
    leido,
    completo,
    fuentes,
    sinContar,
    porSubir,
    subiendo,
    conError,
    soloEnTelefono,
    total: completo ? porSubir + subiendo + conError + soloEnTelefono : null,
    ...conBytes.length ? { bytes: conBytes.reduce((s, f) => s + f.bytes, 0) } : null,
    masAntiguo: fuentes.reduce((m, f) => menor(m, f.masAntiguo), null)
  };
  return { ...e, texto: textoPendientes(e) };
}
function crearPendientes(opciones = {}) {
  const minimo = opciones.minimoEntreLecturasMs ?? 2e3;
  const plazo = opciones.plazoMs ?? 8e3;
  const fuentes = /* @__PURE__ */ new Map();
  const oyentes = /* @__PURE__ */ new Set();
  const bajas = /* @__PURE__ */ new Map();
  let actual = armar(false, []);
  let huella = JSON.stringify(actual);
  let enCurso = null;
  let siguiente = null;
  let espera = null;
  let ultima = -Infinity;
  let soltarGlobales = null;
  async function pasada() {
    ultima = Date.now();
    const nuevo = armar(true, await Promise.all([...fuentes.values()].map((f) => contarUna(f, plazo))));
    const h = JSON.stringify(nuevo);
    if (h !== huella) {
      huella = h;
      actual = nuevo;
      for (const cb of oyentes) {
        try {
          cb(actual);
        } catch {
        }
      }
    }
    return actual;
  }
  function leer() {
    if (espera !== null) {
      clearTimeout(espera);
      espera = null;
    }
    if (!enCurso) {
      enCurso = pasada().finally(() => {
        enCurso = null;
      });
      return enCurso;
    }
    siguiente ??= enCurso.then(() => {
      siguiente = null;
      return leer();
    });
    return siguiente;
  }
  function avisar() {
    if (espera !== null || siguiente) return;
    const falta = ultima + minimo - Date.now();
    if (falta <= 0) {
      void leer();
      return;
    }
    espera = setTimeout(() => {
      espera = null;
      void leer();
    }, falta);
  }
  function enganchar(f) {
    try {
      const baja = f.suscribir?.(avisar);
      if (baja) bajas.set(f.id, baja);
    } catch {
    }
  }
  function soltar(id) {
    try {
      bajas.get(id)?.();
    } catch {
    }
    bajas.delete(id);
  }
  function activar() {
    const g = globalThis;
    const alVolver = () => {
      if (g.document?.visibilityState !== "hidden") avisar();
    };
    g.addEventListener?.("online", avisar);
    g.document?.addEventListener?.("visibilitychange", alVolver);
    soltarGlobales = () => {
      g.removeEventListener?.("online", avisar);
      g.document?.removeEventListener?.("visibilitychange", alVolver);
    };
    for (const f of fuentes.values()) enganchar(f);
  }
  function desactivar() {
    soltarGlobales?.();
    soltarGlobales = null;
    for (const id of [...bajas.keys()]) soltar(id);
    if (espera !== null) {
      clearTimeout(espera);
      espera = null;
    }
  }
  return {
    registrar(fuente) {
      soltar(fuente.id);
      fuentes.set(fuente.id, fuente);
      if (oyentes.size) {
        enganchar(fuente);
        avisar();
      }
      return () => {
        if (fuentes.get(fuente.id) !== fuente) return;
        soltar(fuente.id);
        fuentes.delete(fuente.id);
        if (oyentes.size) avisar();
      };
    },
    estado: () => actual,
    leer,
    avisar,
    suscribir(cb) {
      oyentes.add(cb);
      if (oyentes.size === 1) activar();
      try {
        cb(actual);
      } catch {
      }
      avisar();
      return () => {
        oyentes.delete(cb);
        if (!oyentes.size) desactivar();
      };
    },
    async puedeSalir() {
      const estado = await leer();
      const seguro = estado.completo && estado.total === 0;
      return {
        seguro,
        estado,
        texto: seguro ? "Todo subido: se puede cerrar sesi\xF3n o desinstalar." : `No conviene cerrar sesi\xF3n ni desinstalar todav\xEDa. ${estado.texto}.`
      };
    }
  };
}

export { crearPendientes, textoPendientes };
