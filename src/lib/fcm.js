// Envio de notificações para o SITE / iPhone (Firebase Cloud Messaging, API HTTP v1).
// Usa só recursos do próprio Node (crypto + fetch): não precisa instalar nenhum pacote.
// Credencial: variável de ambiente FIREBASE_SERVICE_ACCOUNT (JSON da conta de serviço, em uma linha, ou esse JSON em base64).
const crypto = require('crypto');
const log = require('./logger');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const CONCURRENCY = 10;

let account; // undefined = ainda não lida; null = ausente ou inválida
let cached = null; // { token, exp }

function loadAccount() {
  if (account !== undefined) return account;
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) return (account = null);
  try {
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const parsed = JSON.parse(json);
    if (!parsed.client_email || !parsed.private_key || !parsed.project_id) {
      throw new Error('faltam client_email, private_key ou project_id');
    }
    parsed.private_key = String(parsed.private_key).replace(/\\n/g, '\n');
    account = parsed;
  } catch (err) {
    log.error('push', `FIREBASE_SERVICE_ACCOUNT inválida: ${err.message}`);
    account = null;
  }
  return account;
}

const b64url = (value) => Buffer.from(value).toString('base64url');

async function getAccessToken(acc) {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp - 60 > now) return cached.token;
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
    JSON.stringify({ iss: acc.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })
  )}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(acc.private_key).toString('base64url');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || !json.access_token) {
    throw new Error(`login no Google falhou (HTTP ${res.status}): ${JSON.stringify(json).slice(0, 200)}`);
  }
  cached = { token: json.access_token, exp: now + (Number(json.expires_in) || 3600) };
  return cached.token;
}

// O service worker do site monta o aviso a partir de "data" (title, body, screen); todos os valores precisam ser texto.
function buildData(title, body, data) {
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  out.title = String(title ?? '');
  out.body = String(body ?? '');
  return out;
}

async function sendOne(accessToken, projectId, token, payload) {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token, data: payload, webpush: { headers: { Urgency: 'high', TTL: '86400' } } } }),
    signal: AbortSignal.timeout(10000),
  });
  if (res.ok) return { ok: true };
  const json = await res.json().catch(() => null);
  const err = (json && json.error) || {};
  return {
    ok: false,
    httpStatus: res.status,
    status: err.status,
    message: String(err.message || '').slice(0, 300),
    codes: Array.isArray(err.details) ? err.details.map((d) => d && d.errorCode).filter(Boolean) : [],
  };
}

// Aparelho que não existe mais (site desinstalado, permissão revogada): o token deve ser apagado.
function isDeadToken(o) {
  if (o.codes && o.codes.includes('UNREGISTERED')) return true;
  if (o.status === 'NOT_FOUND') return true;
  return o.status === 'INVALID_ARGUMENT' && /registration token/i.test(o.message || '');
}

// Nunca lança erro: se falhar, o restante dos envios (app) continua normalmente.
async function sendWebPush(tokens, { title, body, data = {} }) {
  const result = { sent: 0, dead: [] };
  try {
    if (!tokens.length) return result;
    const acc = loadAccount();
    if (!acc) {
      log.warn('push', 'FIREBASE_SERVICE_ACCOUNT não configurada: as notificações do site/iPhone não serão enviadas');
      return result;
    }
    const accessToken = await getAccessToken(acc);
    const payload = buildData(title, body, data);
    for (let i = 0; i < tokens.length; i += CONCURRENCY) {
      const batch = tokens.slice(i, i + CONCURRENCY);
      const outcomes = await Promise.all(
        batch.map((t) => sendOne(accessToken, acc.project_id, t, payload).catch((err) => ({ ok: false, message: err.message })))
      );
      outcomes.forEach((o, idx) => {
        if (o.ok) {
          result.sent += 1;
        } else if (isDeadToken(o)) {
          result.dead.push(batch[idx]);
        } else {
          if (o.httpStatus === 401) cached = null;
          log.error('push', `Firebase recusou o envio ao site: ${o.status || o.httpStatus || 'erro'} ${o.message || ''}`.trim(), {
            code: o.status || o.httpStatus,
          });
        }
      });
    }
  } catch (err) {
    log.error('push', `falha ao enviar push para o site: ${err.message}`);
  }
  return result;
}

module.exports = { sendWebPush };
