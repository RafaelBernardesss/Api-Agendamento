const prisma = require('../db');
const log = require('./logger');

const EXPO_SEND = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS = 'https://exp.host/--/api/v2/push/getReceipts';
const CHUNK = 100;
const RECEIPT_DELAY_MS = 20 * 1000;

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

    let sent = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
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
    log.info('push', `push enviado ao Expo (${sent}/${rows.length})`);
    return { sent, tokens: rows.length };
  } catch (err) {
    log.error('push', `falha ao enviar push: ${err.message}`);
    return { sent: 0, tokens: 0, error: err.message };
  }
}

module.exports = { sendPush };
