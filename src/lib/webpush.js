// Envio de notificações para o SITE / iPhone por Web Push padrão (VAPID), sem Firebase.
// O site registra a assinatura do navegador como um token no formato "wp:<base64url do JSON>",
// nas mesmas rotas /push-token que o app já usa. Credenciais: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
const log = require('./logger');

const PREFIX = 'wp:';
const CONCURRENCY = 10;

let lib; // undefined = ainda não carregada; null = indisponível
function load() {
  if (lib !== undefined) return lib;
  const pub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const priv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  if (!pub || !priv) {
    log.warn('push', 'VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY não configuradas: notificações do site (Web Push) desativadas');
    return (lib = null);
  }
  try {
    // eslint-disable-next-line global-require
    const wp = require('web-push');
    wp.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:contato@beladonzela.com.br', pub, priv);
    lib = wp;
  } catch (err) {
    log.error('push', `Web Push indisponível (rode "npm install"): ${err.message}`);
    lib = null;
  }
  return lib;
}

const isWebPushToken = (token) => typeof token === 'string' && token.startsWith(PREFIX);

function parseToken(token) {
  try {
    const sub = JSON.parse(Buffer.from(token.slice(PREFIX.length), 'base64url').toString('utf8'));
    if (sub && /^https:\/\//.test(sub.endpoint) && sub.keys && sub.keys.p256dh && sub.keys.auth) {
      return { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
    }
  } catch {
    /* token inválido */
  }
  return null;
}

// Nunca lança erro: se falhar, o restante dos envios (app) continua normalmente.
async function sendWebPushStandard(tokens, { title, body, data = {} }) {
  const result = { sent: 0, dead: [] };
  try {
    if (!tokens.length) return result;
    const wp = load();
    if (!wp) return result;
    const payload = JSON.stringify({ title: String(title ?? ''), body: String(body ?? ''), data });
    for (let i = 0; i < tokens.length; i += CONCURRENCY) {
      const batch = tokens.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (token) => {
          const sub = parseToken(token);
          if (!sub) return result.dead.push(token);
          try {
            await wp.sendNotification(sub, payload, { TTL: 60 * 60 * 24, urgency: 'high', timeout: 10000 });
            result.sent += 1;
          } catch (err) {
            if (err.statusCode === 404 || err.statusCode === 410) result.dead.push(token);
            else log.error('push', `Web Push recusou o envio ao site: ${err.statusCode || ''} ${String(err.body || err.message).slice(0, 200)}`.trim());
          }
        })
      );
    }
  } catch (err) {
    log.error('push', `falha ao enviar Web Push: ${err.message}`);
  }
  return result;
}

module.exports = { sendWebPushStandard, isWebPushToken, PREFIX };
