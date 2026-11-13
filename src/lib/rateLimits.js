const rateLimit = require('express-rate-limit');
const S = require('./schedule');

// Atrás do proxy da Hostinger, req.ip pode ser o IP do próprio proxy (igual para TODOS os
// clientes). Por isso o IP real é lido do cabeçalho X-Forwarded-For antes de qualquer outra coisa.
function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const first = String(xff).split(',')[0].trim();
    if (first) return first;
  }
  const real = req.headers['x-real-ip'];
  if (real) return String(real).trim();
  return req.ip || (req.socket && req.socket.remoteAddress) || 'desconhecido';
}

// Cada cliente é contado pelo próprio telefone (quando informado). Assim, muita gente na mesma
// rede (Wi-Fi, 4G com IP compartilhado, proxy) não esgota o limite uma da outra.
function phoneOrIpKey(req) {
  const raw = req.body && typeof req.body === 'object' ? req.body.phone : undefined;
  const phone = raw ? S.normalizePhone(String(raw)) : null;
  return phone ? `tel:${phone}` : `ip:${clientIp(req)}`;
}

function tokenOrIpKey(req) {
  const token = req.body && typeof req.body === 'object' ? req.body.token : undefined;
  return typeof token === 'string' && token ? `tok:${token.slice(0, 120)}` : `ip:${clientIp(req)}`;
}

function make({ windowMs, limit, message, keyGenerator, skipFailedRequests = false }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    skipFailedRequests,
    validate: false,
    message: { error: message },
  });
}

const MIN15 = 15 * 60 * 1000;

// Entrar no app (nome + telefone).
const authLimiter = make({
  windowMs: MIN15,
  limit: 40,
  keyGenerator: phoneOrIpKey,
  message: 'Muitas tentativas de entrada. Aguarde alguns minutos e tente novamente.',
});

// Criar agendamento. Só conta os pedidos aceitos: erro de validação ou horário ocupado não gasta o limite.
const bookingLimiter = make({
  windowMs: MIN15,
  limit: 20,
  keyGenerator: phoneOrIpKey,
  skipFailedRequests: true,
  message: 'Você fez muitos agendamentos seguidos. Aguarde alguns minutos e tente novamente.',
});

// Cancelar, limpar histórico e responder confirmação de presença.
const actionLimiter = make({
  windowMs: MIN15,
  limit: 60,
  keyGenerator: phoneOrIpKey,
  message: 'Muitas ações seguidas. Aguarde alguns minutos e tente novamente.',
});

// Registro do aparelho para notificações. O app registra a cada vez que é aberto, então tem
// limite próprio e NÃO divide o contador com o agendamento.
const pushLimiter = make({
  windowMs: MIN15,
  limit: 120,
  keyGenerator: tokenOrIpKey,
  skipFailedRequests: true,
  message: 'Muitas tentativas de registro. Aguarde alguns minutos.',
});

module.exports = { clientIp, authLimiter, bookingLimiter, actionLimiter, pushLimiter };
