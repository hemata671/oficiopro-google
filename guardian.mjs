// Guardián de Google (repositorio aparte, SIN la app de Claude). Docs: README.md y docs/GUARDIAN_GOOGLE.md del
// repositorio principal. Sin dependencias: solo Node y fetch.
//
// Único sitio con los secretos de Google. No ejecuta código del repositorio principal: solo LEE datos (una solicitud JSON y el
// plan del lote) con un token de grano fino limitado a ese repositorio, y ESCRIBE una respuesta JSON en la rama google/resultados.
// Todo lo que hace con Google sale de una lista cerrada que construye él mismo:
//   comprobar · lote fase token (token META) · lote fase alta (verificar, alta y sitemap en Search Console)
// con sitios *.pages.dev, como mucho 50 webs, y la fase alta solo si la web responde 200.
// v2:
//  - APROBACIONES: solo valen las de la carpeta aprobaciones/ de ESTE repositorio (solo el propietario puede escribir aquí):
//    lote, hash completo del plan, caducidad (≤ 7 días) y la lista de sitios aprobados. Nada del repositorio principal aprueba.
//  - REGISTRO: la huella sha-256 de cada respuesta se anota en registro/<id> de ESTE repositorio (trabajo «registrar», sin
//    secretos). El repositorio principal solo acepta respuestas cuya huella esté aquí: una respuesta falsa no vale.
//  - No se fía del diario del repositorio principal: repite siempre todas las operaciones de la fase (son idempotentes), así
//    que un diario o una respuesta falsos no pueden hacer que se salte ninguna.
//  - El registro público de Actions solo muestra el id y un resumen sin nombres; los errores no propios salen genéricos.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, appendFileSync } from 'node:fs';

export const CONFIG = { ramaSolicitudes: 'main-jxwj6k', ramaRespuestas: 'google/resultados', maxWebs: 50, maxBytes: 300_000, diasAprobacion: 7, version: '2' };
export const SITIO = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pages\.dev\/$/;
const ID = /^[0-9]{8}T[0-9]{6}Z-[a-z0-9]{4,16}$/;
const LOTE = /^[a-z0-9-]{3,40}$/;
export const FASES = { token: ['google.verificacion.token'], alta: ['google.verificacion.insertar', 'searchconsole.alta', 'searchconsole.sitemap'] };
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const HASH = /^[0-9a-f]{64}$/;

/** Errores propios: su texto no contiene datos y puede salir en el registro público. Los demás salen genéricos. */
export const fallo = (m) => Object.assign(new Error(m), { propio: true });
export const mensajePublico = (e) => (e && e.propio ? String(e.message).slice(0, 200) : `error interno (${e && e.name ? String(e.name).replace(/[^A-Za-z]/g, '').slice(0, 30) : 'desconocido'})`);
/** JSON.parse incluye en su error un trozo del texto: aquí el error es siempre genérico. */
export function parsear(t, que) { try { return JSON.parse(t); } catch { throw fallo(`${que} ilegible`); } }

/** Solicitud del repositorio principal: {"id","accion":"comprobar"} o {"id","accion":"lote","lote","fase":"token"|"alta"}. Nada más. */
export function validarSolicitud(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw fallo('solicitud no es un objeto');
  const claves = Object.keys(j).sort().join(',');
  if (typeof j.id !== 'string' || !ID.test(j.id)) throw fallo('id no válido');
  if (j.accion === 'comprobar' && claves === 'accion,id') return { id: j.id, accion: 'comprobar' };
  if (j.accion === 'lote' && claves === 'accion,fase,id,lote' && typeof j.lote === 'string' && LOTE.test(j.lote) && (j.fase === 'token' || j.fase === 'alta')) return { id: j.id, accion: 'lote', lote: j.lote, fase: j.fase };
  throw fallo('solicitud no permitida');
}

// Mismo hash que core/lotes/lote.ts del repositorio principal (hashPlan): la aprobación solo vale para el plan exacto.
const estable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
export const hashPlan = (p) => createHash('sha256').update(estable({ lote: p.lote, commit: p.commit, webs: p.webs, huellas: p.huellas, operaciones: p.operaciones })).digest('hex');

/**
 * Aprobaciones del propietario: archivos aprobaciones/*.txt de ESTE repositorio. Bloques separados por una línea en blanco;
 * «#» comenta. Cada bloque: «lote <lote>», «plan <hash de 64>», «caduca AAAA-MM-DD» y una línea por sitio aprobado.
 */
export function leerAprobaciones(textos) {
  const bloques = [];
  for (const t of textos) for (const trozo of String(t).replace(/\r/g, '').split(/\n\s*\n/)) {
    const lineas = trozo.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (!lineas.length) continue;
    const b = { lote: null, plan: null, caduca: null, sitios: [], malas: 0 };
    for (const l of lineas) {
      const m = l.match(/^(lote|plan|caduca)\s+(\S+)$/);
      if (m && b[m[1]] === null) b[m[1]] = m[2];
      else if (SITIO.test(l)) b.sitios.push(l);
      else b.malas++;
    }
    bloques.push(b);
  }
  return bloques;
}

/** Fallos de la aprobación del propietario para este plan y estos sitios ([] = aprobado). */
export function validarAprobacion(plan, bloques, sitios, ahora = Date.now()) {
  const candidatos = bloques.filter((b) => b.lote === plan.lote);
  if (!candidatos.length) return ['sin aprobación del propietario en el guardián'];
  let f = [];
  for (const b of candidatos) {
    f = [];
    if (b.malas) f.push('aprobación con líneas no válidas');
    if (!b.plan || !HASH.test(b.plan) || b.plan !== plan.hash || hashPlan(plan) !== plan.hash) f.push('el plan cambió después de aprobarse');
    const fin = /^\d{4}-\d{2}-\d{2}$/.test(b.caduca ?? '') ? Date.parse(`${b.caduca}T23:59:59Z`) : NaN;
    if (!(fin > ahora)) f.push('aprobación caducada o sin fecha válida');
    else if (fin - ahora > (CONFIG.diasAprobacion + 1) * 864e5) f.push(`aprobación de más de ${CONFIG.diasAprobacion} días`);
    const faltan = [...new Set(sitios)].filter((x) => !b.sitios.includes(x));
    if (faltan.length) f.push(`${faltan.length} sitio(s) del plan sin aprobar`);
    if (!f.length) return [];
  }
  return f;
}

/** Textos de aprobaciones/*.txt de este repositorio (la copia que ha sacado el workflow). */
export function aprobacionesLocales(dir = 'aprobaciones') {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => /^[A-Za-z0-9._-]+\.txt$/.test(n)).sort().map((n) => readFileSync(`${dir}/${n}`, 'utf8').slice(0, CONFIG.maxBytes));
}
const ID_OK = (id) => typeof id === 'string' && ID.test(id);
/** ¿Esta respuesta ya la escribió y registró el guardián? (registro/<id> de este repositorio). */
export const registradaLocal = (id, dir = 'registro') => ID_OK(id) && existsSync(`${dir}/${id}`);
export const huella = (texto) => createHash('sha256').update(texto).digest('hex');
export const textoRespuesta = (obj) => JSON.stringify(obj, null, 2) + '\n';

/** Operaciones de Google de la fase, con el sitio de cada web comprobado (el guardián no usa URLs del plan: las rehace). */
export function operacionesDeFase(plan, fase) {
  const sitios = new Map();
  for (const o of plan.operaciones ?? []) {
    const id = o?.peticion?.cuerpo?.site?.identifier;
    if (typeof id === 'string' && (o.tipo === 'google.verificacion.token' || o.tipo === 'google.verificacion.insertar')) {
      if (sitios.has(o.web) && sitios.get(o.web) !== id) throw fallo('una web tiene sitios distintos');
      sitios.set(o.web, id);
    }
  }
  const ops = (plan.operaciones ?? []).filter((o) => FASES[fase].includes(o.tipo)).map((o) => {
    const sitio = sitios.get(o.web);
    if (!sitio || !SITIO.test(sitio)) throw fallo('sitio no permitido (solo https://<proyecto>.pages.dev/)');
    if (o.id !== `${o.web}:${o.tipo}`) throw fallo('id de operación no válido');
    return { id: o.id, web: o.web, tipo: o.tipo, sitio };
  });
  if (new Set(ops.map((o) => o.web)).size > CONFIG.maxWebs) throw fallo(`más de ${CONFIG.maxWebs} webs en una solicitud`);
  return ops;
}

const enc = encodeURIComponent;
export function peticionGoogle(tipo, sitio) {
  if (!SITIO.test(sitio)) throw fallo('sitio no permitido');
  switch (tipo) {
    case 'google.verificacion.token': return { metodo: 'POST', url: 'https://www.googleapis.com/siteVerification/v1/token', cuerpo: { site: { type: 'SITE', identifier: sitio }, verificationMethod: 'META' } };
    case 'google.verificacion.insertar': return { metodo: 'POST', url: 'https://www.googleapis.com/siteVerification/v1/webResource?verificationMethod=META', cuerpo: { site: { type: 'SITE', identifier: sitio } } };
    case 'searchconsole.alta': return { metodo: 'PUT', url: `https://searchconsole.googleapis.com/webmasters/v3/sites/${enc(sitio)}` };
    case 'searchconsole.sitemap': return { metodo: 'PUT', url: `https://searchconsole.googleapis.com/webmasters/v3/sites/${enc(sitio)}/sitemaps/${enc(`${sitio}sitemap.xml`)}` };
    default: throw fallo('operación no permitida');
  }
}

export function metaToken(t) {
  if (typeof t !== 'string') return undefined;
  const m = t.match(/content="([^"]+)"/);
  const v = m ? m[1] : t;
  return /^[A-Za-z0-9_-]{10,100}$/.test(v) ? v : undefined;
}

/** Cliente de Google: renueva el acceso y llama. El token nunca sale de aquí. */
export function clienteGoogle(env, fetchFn = fetch) {
  const c = { id: env.GOOGLE_OAUTH_CLIENT_ID, secreto: env.GOOGLE_OAUTH_CLIENT_SECRET, refresh: env.GOOGLE_OAUTH_REFRESH_TOKEN };
  if (!c.id || !c.secreto || !c.refresh) throw fallo('faltan los secretos GOOGLE_OAUTH_* del guardián');
  let token = null;
  const acceso = async () => {
    if (token) return token;
    const r = await fetchFn(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.id, client_secret: c.secreto, refresh_token: c.refresh }).toString() });
    const j = await r.json().catch(() => ({}));
    if (j.error === 'invalid_grant') throw Object.assign(fallo('refresh token revocado o caducado: reautorizar'), { reautorizar: true });
    if (r.status !== 200 || !j.access_token) throw fallo(`renovación rechazada (HTTP ${r.status}${j.error ? `, ${j.error}` : ''})`);
    token = j.access_token;
    return token;
  };
  const llamar = async (p) => {
    const r = await fetchFn(p.url, { method: p.metodo, headers: { authorization: `Bearer ${await acceso()}`, 'content-type': 'application/json' }, body: p.cuerpo === undefined ? undefined : JSON.stringify(p.cuerpo) });
    return { estado: r.status, cuerpo: await r.json().catch(() => null) };
  };
  return {
    async comprobar() {
      const out = { renovacion: 'error', searchconsole: null, propiedades: null, sitiosPagesDev: null, adsense: null, cuentas: null, operativo: false };
      try { await acceso(); out.renovacion = 'ok'; } catch (e) { out.renovacion = e.reautorizar ? 'reautorizar' : 'error'; return out; }
      const sc = await llamar({ metodo: 'GET', url: 'https://searchconsole.googleapis.com/webmasters/v3/sites' });
      out.searchconsole = sc.estado;
      if (sc.estado === 200) { const e = sc.cuerpo?.siteEntry ?? []; out.propiedades = e.length; out.sitiosPagesDev = e.map((x) => x.siteUrl).filter((u) => SITIO.test(u)).sort(); }
      const ad = await llamar({ metodo: 'GET', url: 'https://adsense.googleapis.com/v2/accounts' });
      out.adsense = ad.estado; if (ad.estado === 200) out.cuentas = (ad.cuerpo?.accounts ?? []).length;
      out.operativo = out.renovacion === 'ok' && out.searchconsole === 200;
      return out;
    },
    llamar,
  };
}

/**
 * Fase de lote. Devuelve entradas con el formato del diario del repositorio principal. Para al primer error.
 * Sin diario: repite siempre todas las operaciones de la fase (idempotentes), para que nada pueda hacer que se salte una.
 */
export async function ejecutarFase(ops, google, sitioVivo, ahora) {
  const entradas = [];
  const anota = (e) => { entradas.push({ ...e, fecha: ahora() }); return e; };
  const comprobadas = new Set();
  for (const o of ops) {
    if (o.tipo !== 'google.verificacion.token' && !comprobadas.has(o.web)) {
      const v = await sitioVivo(o.sitio).catch(() => 0);
      if (v !== 200) { anota({ op: o.id, estado: 'error', detalle: `la web no responde 200 (${v}): no se verifica ni se da de alta` }); break; }
      comprobadas.add(o.web);
    }
    let r;
    try { r = await google.llamar(peticionGoogle(o.tipo, o.sitio)); } catch (e) { anota({ op: o.id, estado: 'error', detalle: mensajePublico(e).slice(0, 160) }); break; }
    if (r.estado === 401 || r.estado === 403) { anota({ op: o.id, estado: 'error', detalle: `HTTP ${r.estado}: permiso revocado, caducado o insuficiente` }); break; }
    if (r.estado < 200 || r.estado >= 300) { anota({ op: o.id, estado: 'error', detalle: `HTTP ${r.estado}` }); break; }
    if (o.tipo === 'google.verificacion.token') {
      const salida = metaToken(r.cuerpo?.token);
      if (!salida) { anota({ op: o.id, estado: 'error', detalle: 'respuesta sin token META' }); break; }
      anota({ op: o.id, estado: 'hecho', salida });
    } else anota({ op: o.id, estado: 'hecho' });
  }
  return entradas;
}

/**
 * Atiende la solicitud pendiente (como mucho una por ejecución). Dependencias inyectadas para las pruebas.
 * Devuelve { resumen (sin datos: va al registro público), respuesta, id, sha256 } — id y sha256 solo si escribió una respuesta.
 */
export async function atender({ leer, shaRespuesta, escribirRespuesta, registrada, aprobaciones, google, sitioVivo, ahora = () => new Date().toISOString(), forzarComprobar = null }) {
  let sol;
  const escribir = async (id, obj) => { const t = textoRespuesta(obj); await escribirRespuesta(id, t, await shaRespuesta(id)); return { id, sha256: huella(t) }; };
  if (forzarComprobar) sol = { id: forzarComprobar, accion: 'comprobar' };
  else {
    const t = await leer('estado/google-solicitud.json');
    if (t === null) return { resumen: 'sin solicitud' };
    let j; try { j = JSON.parse(t); } catch { return { resumen: 'solicitud ilegible (ignorada)' }; }
    try { sol = validarSolicitud(j); } catch (e) {
      if (ID_OK(j?.id) && !registrada(j.id)) { const r = { id: j.id, rechazada: mensajePublico(e), fecha: ahora(), guardian: CONFIG.version }; return { resumen: `${j.id} rechazada (motivo en la respuesta)`, respuesta: r, ...(await escribir(j.id, r)) }; }
      return { resumen: 'solicitud no válida (ignorada)' };
    }
  }
  // Solo cuenta lo registrado aquí: una respuesta que otro haya dejado en el repositorio principal se sobrescribe.
  if (registrada(sol.id)) return { resumen: `ya atendida ${sol.id}` };
  const base = { id: sol.id, accion: sol.accion, fecha: ahora(), guardian: CONFIG.version };
  let resp;
  if (sol.accion === 'comprobar') resp = { ...base, comprobacion: await google.comprobar() };
  else {
    const rechazo = (m) => ({ ...base, lote: sol.lote, fase: sol.fase, rechazada: m });
    try {
      const planT = await leer(`lotes/${sol.lote}/plan.json`);
      if (planT === null) throw fallo('no existe el plan');
      const plan = parsear(planT, 'plan');
      if (!plan || typeof plan !== 'object' || plan.lote !== sol.lote) throw fallo('el plan es de otro lote');
      const ops = operacionesDeFase(plan, sol.fase);
      const f = validarAprobacion(plan, leerAprobaciones(aprobaciones()), ops.map((o) => o.sitio), Date.parse(ahora()));
      if (f.length) throw fallo(f.join('; '));
      resp = { ...base, lote: sol.lote, fase: sol.fase, plan: plan.hash, entradas: await ejecutarFase(ops, google, sitioVivo, ahora) };
    } catch (e) { resp = rechazo(mensajePublico(e)); }
  }
  const escrita = await escribir(sol.id, resp);
  const r = resp.comprobacion ? `comprobación: GOOGLE_OPERATIVO=${resp.comprobacion.operativo ? 'si' : 'no'}` : resp.rechazada ? 'rechazada (motivo en la respuesta)' : `${resp.entradas.length} operación(es), ${resp.entradas.filter((e) => e.estado === 'error').length} error(es)`;
  return { resumen: `${sol.id} ${r}`, respuesta: resp, ...escrita };
}

const cabeceras = (token) => ({ authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'guardian' });

/**
 * El repositorio principal no se escribe en este repositorio público: es el ÚNICO al que da acceso de escritura el token de
 * grano fino (o el secreto opcional OFICIOPRO_REPO). Si hay cero o varios, se para.
 */
export async function descubrirRepo(token, propio, fetchFn = fetch) {
  const r = await fetchFn('https://api.github.com/user/repos?per_page=100', { headers: cabeceras(token) });
  if (r.status !== 200) throw fallo(`GitHub: HTTP ${r.status} al listar los repositorios del token`);
  const lista = (await r.json().catch(() => { throw fallo('GitHub: lista de repositorios ilegible'); })).filter((x) => x?.permissions?.push && x.full_name !== propio).map((x) => x.full_name);
  if (lista.length !== 1) throw fallo(`el token debe dar acceso a un solo repositorio (da ${lista.length}); o define el secreto OFICIOPRO_REPO`);
  return lista[0];
}

/** Acceso al repositorio principal con el token de grano fino (solo contenidos de ese repositorio). */
export function github(token, repo, fetchFn = fetch) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw fallo('repositorio no válido');
  const api = (ruta, init = {}) => fetchFn(`https://api.github.com/repos/${repo}/${ruta}`, { ...init, headers: { ...cabeceras(token), ...(init.headers ?? {}) } });
  const ruta = (p) => p.split('/').map(enc).join('/');
  return {
    async leer(p) {
      const r = await api(`contents/${ruta(p)}?ref=${enc(CONFIG.ramaSolicitudes)}`, { headers: { accept: 'application/vnd.github.raw+json' } });
      if (r.status === 404) return null;
      if (r.status !== 200) throw fallo(`GitHub: HTTP ${r.status} al leer un archivo del repositorio principal`);
      const t = await r.text();
      if (t.length > CONFIG.maxBytes) throw fallo('archivo demasiado grande');
      return t;
    },
    /** sha de git de respuestas/<id>.json si ya existe (para sobrescribirla), o null. */
    async shaRespuesta(id) {
      const r = await api(`contents/respuestas/${enc(id)}.json?ref=${enc(CONFIG.ramaRespuestas)}`);
      if (r.status === 404) return null;
      if (r.status !== 200) throw fallo(`GitHub: HTTP ${r.status} al buscar la respuesta`);
      const sha = (await r.json().catch(() => ({})))?.sha;
      if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw fallo('GitHub: respuesta existente ilegible');
      return sha;
    },
    async escribirRespuesta(id, texto, sha) {
      const r = await api(`contents/respuestas/${enc(id)}.json`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: `Guardián: respuesta ${id}`, branch: CONFIG.ramaRespuestas, content: Buffer.from(texto).toString('base64'), ...(sha ? { sha } : {}) }) });
      if (r.status !== 201 && r.status !== 200) throw fallo(`GitHub: HTTP ${r.status} al escribir la respuesta`);
    },
  };
}

export const idManual = (d = new Date()) => `${d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-manual`;

if (process.argv[1]?.endsWith('guardian.mjs')) {
  try {
    if (!process.env.OFICIOPRO_TOKEN && !process.env.GOOGLE_OAUTH_REFRESH_TOKEN) { console.log('Guardián: sin configurar (faltan los secretos); no se hace nada.'); process.exit(0); }
    if (!process.env.OFICIOPRO_TOKEN) throw fallo('falta el secreto OFICIOPRO_TOKEN del guardián');
    const repo = process.env.OFICIOPRO_REPO || await descubrirRepo(process.env.OFICIOPRO_TOKEN, process.env.GITHUB_REPOSITORY);
    const gh = github(process.env.OFICIOPRO_TOKEN, repo);
    const google = clienteGoogle(process.env);
    const sitioVivo = async (u) => (await fetch(u, { redirect: 'manual' })).status;
    const r = await atender({ ...gh, registrada: (id) => registradaLocal(id), aprobaciones: () => aprobacionesLocales(), google, sitioVivo, forzarComprobar: process.env.FORZAR_COMPROBAR === 'si' ? idManual() : null });
    // Para el trabajo «registrar» (sin secretos): solo el id y la huella, validados.
    if (r.id && ID_OK(r.id) && HASH.test(r.sha256 ?? '') && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `id=${r.id}\nsha256=${r.sha256}\n`);
    console.log(`Guardián: ${r.resumen}`);
  } catch (e) { console.log(`Guardián: error: ${mensajePublico(e)}`); process.exit(1); }
}
