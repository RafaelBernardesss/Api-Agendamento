const prisma = require('../db');
const log = require('./logger');
const { sendWebPush } = require('./fcm');
const { sendWebPushStandard, isWebPushToken } = require('./webpush');

const EXPO_SEND = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS = 'https://exp.host/--/api/v2/push/getReceipts';
const CHUNK = 100;
const RECEIPT_DELAY_MS = 20 * 1000;

// Dois tipos de aparelho: o aplicativo (token do Expo) e o site/iPhone (token do Firebase).
const EXPO_TOKEN = /^(Exponent|Expo)PushToken\[[^\]\s]+\]$/;
const WEB_TOKEN = /^[A-Za-z0-9_:.-]{100,4096}$/;
function isValidPushToken(token) {
  return EXPO_TOKEN.test(token) || WEB_TOKEN.test(token);
}

function headers() {
  const h = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (process.env.EXPO_ACCESS_TOKEN) h.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  return h;
}

async function removeTokens(tokens) {
  if (tokens.length) await prisma.pushToken.deleteMany({ where: { token: { in: tokens } } });
}

// Depois de alguns segundos, pergunta ao Expo se o Google (FCM) realmente aceitou a mensagem.
// É aqui que aparecem erros como InvalidCredentials / MismatchSenderId (FCM mal configurado).
function checkReceipts(entries) {
  const t = setTimeout(async () => {
    try {
      const ids = entries.map((e) => e.id);
      const res = await fetch(EXPO_RECEIPTS, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ ids }),
        signal: AbortSignal.timeout(10000),
      });
      const json = await res.json().catch(() => null);
      const data = (json && json.data) || {};
      const dead = [];
      for (const e of entries) {
        const r = data[e.id];
        if (!r) continue;
        if (r.status === 'error') {
          const code = r.details && r.details.error;
          log.error('push', `recibo com erro: ${code || r.message}`, { code, detail: String(r.message || '').slice(0, 300) });
          if (code === 'DeviceNotRegistered') dead.push(e.token);
        }
      }
      await removeTokens(dead);
    } catch (err) {
      log.warn('push', `falha ao consultar recibos: ${err.message}`);
    }
  }, RECEIPT_DELAY_MS);
  t.unref();
}

async function sendPush(owners, { title, body, data = {} }) {
  try {
    const list = [...new Set(owners)];
    if (!list.length) return { sent: 0, tokens: 0 };
    const rows = await prisma.pushToken.findMany({ where: { owner: { in: list } } });
    if (!rows.length) {
      log.warn('push', 'nenhum aparelho registrado para este destinatário (o app não conseguiu gerar/enviar o token)');
      return { sent: 0, tokens: 0 };
    }

    const expoRows = rows.filter((r) => EXPO_TOKEN.test(r.token));
    const wpRows = rows.filter((r) => isWebPushToken(r.token)); // site/iPhone — Web Push padrão (VAPID)
    const webRows = rows.filter((r) => !EXPO_TOKEN.test(r.token) && !isWebPushToken(r.token)); // site — Firebase

    let sent = 0;

    // Site / iPhone (Web Push padrão). Também nunca lança erro.
    if (wpRows.length) {
      const wp = await sendWebPushStandard(wpRows.map((r) => r.token), { title, body, data });
      sent += wp.sent;
      await removeTokens(wp.dead);
    }

    // Site / iPhone (Firebase). Não lança erro: se falhar, o envio ao aplicativo continua.
    if (webRows.length) {
      const web = await sendWebPush(webRows.map((r) => r.token), { title, body, data });
      sent += web.sent;
      await removeTokens(web.dead);
    }

    // Aplicativo (Expo) — lógica original, sem alterações.
    for (let i = 0; i < expoRows.length; i += CHUNK) {
      const chunk = expoRows.slice(i, i + CHUNK);
      const messages = chunk.map((r) => ({
        to: r.token,
        title,
        body,
        data,
        sound: 'default',
        channelId: 'default',
        priority: 'high',
        ttl: 60 * 60 * 24,
      }));
      const res = await fetch(EXPO_SEND, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(messages),
        signal: AbortSignal.timeout(10000),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json) {
        log.error('push', `Expo respondeu HTTP ${res.status}`, { detail: JSON.stringify(json).slice(0, 300) });
        continue;
      }
      const tickets = Array.isArray(json.data) ? json.data : [];
      const dead = [];
      const pending = [];
      tickets.forEach((t, idx) => {
        if (!t || !chunk[idx]) return;
        if (t.status === 'ok' && t.id) {
          sent += 1;
          pending.push({ id: t.id, token: chunk[idx].token });
        } else if (t.status === 'error') {
          const code = t.details && t.details.error;
          log.error('push', `ticket com erro: ${code || t.message}`, { code, detail: String(t.message || '').slice(0, 300) });
          if (code === 'DeviceNotRegistered') dead.push(chunk[idx].token);
        }
      });
      await removeTokens(dead);
      if (pending.length) checkReceipts(pending);
    }
    log.info('push', `push enviado (${sent}/${rows.length}; app ${expoRows.length}, site ${wpRows.length + webRows.length})`);
    return { sent, tokens: rows.length };
  } catch (err) {
    log.error('push', `falha ao enviar push: ${err.message}`);
    return { sent: 0, tokens: 0, error: err.message };
  }
}

module.exports = { sendPush, isValidPushToken };
