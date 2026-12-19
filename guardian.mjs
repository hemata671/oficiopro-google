// Guardián de Google (repositorio aparte, SIN la app de Claude). Docs: README.md y docs/GUARDIAN_GOOGLE.md del
// repositorio principal. Sin dependencias: solo Node y fetch.
//
// Único sitio con los secretos de Google. No ejecuta código del repositorio principal: solo LEE datos (una solicitud JSON, el plan, la
// aprobación y el diario del lote) con un token de grano fino limitado a ese repositorio, y ESCRIBE una respuesta JSON en la rama
// google/resultados. Todo lo que hace con Google sale de una lista cerrada que construye él mismo:
//   comprobar · lote fase token (token META) · lote fase alta (verificar, alta y sitemap en Search Console)
// con sitios *.pages.dev, como mucho 10 webs, solo con aprobación del propietario vigente para ESE plan (hash recalculado),
// y la fase alta solo si la web responde 200. Nunca escribe tokens ni secretos en la respuesta ni en el registro.
import { createHash } from 'node:crypto';

export const CONFIG = { ramaSolicitudes: 'main-jxwj6k', ramaRespuestas: 'google/resultados', maxWebs: 10, maxBytes: 300_000, version: '1' };
export const SITIO = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pages\.dev\/$/;
const ID = /^[0-9]{8}T[0-9]{6}Z-[a-z0-9]{4,16}$/;
const LOTE = /^[a-z0-9-]{3,40}$/;
export const FASES = { token: ['google.verificacion.token'], alta: ['google.verificacion.insertar', 'searchconsole.alta', 'searchconsole.sitemap'] };
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Solicitud del repositorio principal: {"id","accion":"comprobar"} o {"id","accion":"lote","lote","fase":"token"|"alta"}. Nada más. */
export function validarSolicitud(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('solicitud no es un objeto');
  const claves = Object.keys(j).sort().join(',');
  if (typeof j.id !== 'string' || !ID.test(j.id)) throw new Error('id no válido');
  if (j.accion === 'comprobar' && claves === 'accion,id') return { id: j.id, accion: 'comprobar' };
  if (j.accion === 'lote' && claves === 'accion,fase,id,lote' && typeof j.lote === 'string' && LOTE.test(j.lote) && (j.fase === 'token' || j.fase === 'alta')) return { id: j.id, accion: 'lote', lote: j.lote, fase: j.fase };
  throw new Error('solicitud no permitida');
}

// Mismo hash que core/lotes/lote.ts del repositorio principal (hashPlan): la aprobación solo vale para el plan exacto.
const estable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
export const hashPlan = (p) => createHash('sha256').update(estable({ lote: p.lote, commit: p.commit, webs: p.webs, huellas: p.huellas, operaciones: p.operaciones })).digest('hex');

export function validarAprobacion(plan, a, ahora = Date.now()) {
  const f = [];
  if (!a) return ['sin aprobación del propietario'];
  if (a.aprobadoPor !== 'propietario') f.push('la aprobación no es del propietario');
  if (a.lote !== plan.lote) f.push('la aprobación es de otro lote');
  if (!(Date.parse(a.caduca) > ahora)) f.push('aprobación caducada');
  if (!(Date.parse(a.caduca) - Date.parse(a.fecha) <= 7 * 864e5)) f.push('aprobación de más de 7 días');
  if (a.hash !== plan.hash || hashPlan(plan) !== plan.hash) f.push('el plan cambió después de aprobarse');
  return f;
}

/** Operaciones de Google de la fase, con el sitio de cada web comprobado (el guardián no usa URLs del plan: las rehace). */
export function operacionesDeFase(plan, fase) {
  const sitios = new Map();
  for (const o of plan.operaciones ?? []) {
    const id = o?.peticion?.cuerpo?.site?.identifier;
    if (typeof id === 'string' && (o.tipo === 'google.verificacion.token' || o.tipo === 'google.verificacion.insertar')) {
      if (sitios.has(o.web) && sitios.get(o.web) !== id) throw new Error(`sitios distintos para ${o.web}`);
      sitios.set(o.web, id);
    }
  }
  const ops = (plan.operaciones ?? []).filter((o) => FASES[fase].includes(o.tipo)).map((o) => {
    const sitio = sitios.get(o.web);
    if (!sitio || !SITIO.test(sitio)) throw new Error(`sitio no permitido para ${o.web} (solo https://<proyecto>.pages.dev/)`);
    if (o.id !== `${o.web}:${o.tipo}`) throw new Error(`id de operación no válido: ${o.id}`);
    return { id: o.id, web: o.web, tipo: o.tipo, sitio };
  });
  if (new Set(ops.map((o) => o.web)).size > CONFIG.maxWebs) throw new Error(`más de ${CONFIG.maxWebs} webs en una solicitud`);
  return ops;
}

const enc = encodeURIComponent;
export function peticionGoogle(tipo, sitio) {
  if (!SITIO.test(sitio)) throw new Error('sitio no permitido');
  switch (tipo) {
    case 'google.verificacion.token': return { metodo: 'POST', url: 'https://www.googleapis.com/siteVerification/v1/token', cuerpo: { site: { type: 'SITE', identifier: sitio }, verificationMethod: 'META' } };
    case 'google.verificacion.insertar': return { metodo: 'POST', url: 'https://www.googleapis.com/siteVerification/v1/webResource?verificationMethod=META', cuerpo: { site: { type: 'SITE', identifier: sitio } } };
    case 'searchconsole.alta': return { metodo: 'PUT', url: `https://searchconsole.googleapis.com/webmasters/v3/sites/${enc(sitio)}` };
    case 'searchconsole.sitemap': return { metodo: 'PUT', url: `https://searchconsole.googleapis.com/webmasters/v3/sites/${enc(sitio)}/sitemaps/${enc(`${sitio}sitemap.xml`)}` };
    default: throw new Error(`operación no permitida: ${tipo}`);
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
  if (!c.id || !c.secreto || !c.refresh) throw new Error('faltan los secretos GOOGLE_OAUTH_* del guardián');
  let token = null;
  const acceso = async () => {
    if (token) return token;
    const r = await fetchFn(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.id, client_secret: c.secreto, refresh_token: c.refresh }).toString() });
    const j = await r.json().catch(() => ({}));
    if (j.error === 'invalid_grant') throw Object.assign(new Error('refresh token revocado o caducado: reautorizar'), { reautorizar: true });
    if (r.status !== 200 || !j.access_token) throw new Error(`renovación rechazada (HTTP ${r.status}${j.error ? `, ${j.error}` : ''})`);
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

const terminada = (diario, id) => diario.some((e) => e.op === id && ['hecho', 'ya-existe', 'saltada'].includes(e.estado));

/** Fase de lote. Devuelve entradas con el formato del diario del repositorio principal. Para al primer error. */
export async function ejecutarFase(ops, diario, google, sitioVivo, ahora) {
  const entradas = [];
  const anota = (e) => { entradas.push({ ...e, fecha: ahora() }); return e; };
  const comprobadas = new Set();
  for (const o of ops) {
    if (terminada(diario, o.id)) continue;
    if (o.tipo !== 'google.verificacion.token' && !comprobadas.has(o.web)) {
      const v = await sitioVivo(o.sitio).catch(() => 0);
      if (v !== 200) { anota({ op: o.id, estado: 'error', detalle: `la web no responde 200 (${v}): no se verifica ni se da de alta` }); break; }
      comprobadas.add(o.web);
    }
    let r;
    try { r = await google.llamar(peticionGoogle(o.tipo, o.sitio)); } catch (e) { anota({ op: o.id, estado: 'error', detalle: String(e.message).slice(0, 160) }); break; }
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

/** Atiende la solicitud pendiente (como mucho una por ejecución). Dependencias inyectadas para las pruebas. */
export async function atender({ leer, existeRespuesta, escribirRespuesta, google, sitioVivo, ahora = () => new Date().toISOString(), forzarComprobar = null }) {
  let sol;
  if (forzarComprobar) sol = { id: forzarComprobar, accion: 'comprobar' };
  else {
    const t = await leer('estado/google-solicitud.json');
    if (t === null) return { resumen: 'sin solicitud' };
    let j; try { j = JSON.parse(t); } catch { return { resumen: 'solicitud ilegible (ignorada)' }; }
    try { sol = validarSolicitud(j); } catch (e) {
      if (typeof j?.id === 'string' && ID.test(j.id) && !(await existeRespuesta(j.id))) { const r = { id: j.id, rechazada: String(e.message), fecha: ahora(), guardian: CONFIG.version }; await escribirRespuesta(j.id, r); return { resumen: `rechazada: ${e.message}`, respuesta: r }; }
      return { resumen: `solicitud no válida (ignorada): ${e.message}` };
    }
  }
  if (await existeRespuesta(sol.id)) return { resumen: `ya atendida ${sol.id}` };
  const base = { id: sol.id, accion: sol.accion, fecha: ahora(), guardian: CONFIG.version };
  let resp;
  if (sol.accion === 'comprobar') resp = { ...base, comprobacion: await google.comprobar() };
  else {
    const rechazo = (m) => ({ ...base, lote: sol.lote, fase: sol.fase, rechazada: m });
    const planT = await leer(`lotes/${sol.lote}/plan.json`);
    if (planT === null) resp = rechazo('no existe el plan');
    else {
      const plan = JSON.parse(planT);
      const aT = await leer(`lotes/${sol.lote}/aprobacion.json`);
      const f = plan.lote === sol.lote ? validarAprobacion(plan, aT === null ? null : JSON.parse(aT)) : ['el plan es de otro lote'];
      let ops = [];
      if (!f.length) { try { ops = operacionesDeFase(plan, sol.fase); } catch (e) { f.push(String(e.message)); } }
      if (f.length) resp = rechazo(f.join('; '));
      else {
        const dT = await leer(`lotes/${sol.lote}/diario.jsonl`);
        const diario = (dT ?? '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
        resp = { ...base, lote: sol.lote, fase: sol.fase, plan: plan.hash, entradas: await ejecutarFase(ops, diario, google, sitioVivo, ahora) };
      }
    }
  }
  await escribirRespuesta(sol.id, resp);
  const r = resp.comprobacion ? `comprobación: GOOGLE_OPERATIVO=${resp.comprobacion.operativo ? 'si' : 'no'}` : resp.rechazada ? `rechazada: ${resp.rechazada}` : `${resp.entradas.length} operación(es), ${resp.entradas.filter((e) => e.estado === 'error').length} error(es)`;
  return { resumen: `${sol.id} ${r}`, respuesta: resp };
}

const cabeceras = (token) => ({ authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'guardian' });

/**
 * El repositorio principal no se escribe en este repositorio público: es el ÚNICO al que da acceso de escritura el token de
 * grano fino (o el secreto opcional OFICIOPRO_REPO). Si hay cero o varios, se para.
 */
export async function descubrirRepo(token, propio, fetchFn = fetch) {
  const r = await fetchFn('https://api.github.com/user/repos?per_page=100', { headers: cabeceras(token) });
  if (r.status !== 200) throw new Error(`GitHub: HTTP ${r.status} al listar los repositorios del token`);
  const lista = (await r.json()).filter((x) => x?.permissions?.push && x.full_name !== propio).map((x) => x.full_name);
  if (lista.length !== 1) throw new Error(`el token debe dar acceso a un solo repositorio (da ${lista.length}); o define el secreto OFICIOPRO_REPO`);
  return lista[0];
}

/** Acceso al repositorio principal con el token de grano fino (solo contenidos de ese repositorio). */
export function github(token, repo, fetchFn = fetch) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error('repositorio no válido');
  const api = (ruta, init = {}) => fetchFn(`https://api.github.com/repos/${repo}/${ruta}`, { ...init, headers: { ...cabeceras(token), ...(init.headers ?? {}) } });
  const ruta = (p) => p.split('/').map(enc).join('/');
  return {
    async leer(p) {
      const r = await api(`contents/${ruta(p)}?ref=${enc(CONFIG.ramaSolicitudes)}`, { headers: { accept: 'application/vnd.github.raw+json' } });
      if (r.status === 404) return null;
      if (r.status !== 200) throw new Error(`GitHub: HTTP ${r.status} al leer un archivo del repositorio principal`);
      const t = await r.text();
      if (t.length > CONFIG.maxBytes) throw new Error('archivo demasiado grande');
      return t;
    },
    async existeRespuesta(id) {
      const r = await api(`contents/respuestas/${enc(id)}.json?ref=${enc(CONFIG.ramaRespuestas)}`);
      if (r.status === 200) return true;
      if (r.status === 404) return false;
      throw new Error(`GitHub: HTTP ${r.status} al buscar la respuesta`);
    },
    async escribirRespuesta(id, obj) {
      const r = await api(`contents/respuestas/${enc(id)}.json`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: `Guardián: respuesta ${id}`, branch: CONFIG.ramaRespuestas, content: Buffer.from(JSON.stringify(obj, null, 2) + '\n').toString('base64') }) });
      if (r.status !== 201 && r.status !== 200) throw new Error(`GitHub: HTTP ${r.status} al escribir la respuesta`);
    },
  };
}

export const idManual = (d = new Date()) => `${d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-manual`;

if (process.argv[1]?.endsWith('guardian.mjs')) {
  try {
    if (!process.env.OFICIOPRO_TOKEN && !process.env.GOOGLE_OAUTH_REFRESH_TOKEN) { console.log('Guardián: sin configurar (faltan los secretos); no se hace nada.'); process.exit(0); }
    if (!process.env.OFICIOPRO_TOKEN) throw new Error('falta el secreto OFICIOPRO_TOKEN del guardián');
    const repo = process.env.OFICIOPRO_REPO || await descubrirRepo(process.env.OFICIOPRO_TOKEN, process.env.GITHUB_REPOSITORY);
    const gh = github(process.env.OFICIOPRO_TOKEN, repo);
    const google = clienteGoogle(process.env);
    const sitioVivo = async (u) => (await fetch(u, { redirect: 'manual' })).status;
    const r = await atender({ ...gh, google, sitioVivo, forzarComprobar: process.env.FORZAR_COMPROBAR === 'si' ? idManual() : null });
    console.log(`Guardián: ${r.resumen}`);
  } catch (e) { console.log(`Guardián: error: ${String(e.message).slice(0, 200)}`); process.exit(1); }
}
