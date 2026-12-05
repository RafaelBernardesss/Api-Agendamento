const S = require('./schedule');
const A = require('./availability');
const log = require('./logger');
const { ADMIN_INBOX } = require('./status');
const { WITH_SERVICES, serviceNames, totalDuration } = require('./appointmentServices');

// Horários fixos: o cliente escolhe um dia da semana + horário e o sistema agenda sozinho
// as próximas semanas (janela deslizante), sem o cliente precisar marcar de novo.
const HORIZON_DAYS = 28;
const EVERY_MS = 60 * 60 * 1000;

function addDaysStr(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}
const weekdayOf = (dateStr) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
const br = (dateStr) => dateStr.split('-').reverse().join('/');

// Datas dos próximos HORIZON_DAYS dias (a partir de hoje) que caem no dia da semana do horário fixo.
function upcomingDates(weekday, today) {
  const out = [];
  for (let i = 0; i < HORIZON_DAYS; i++) {
    const d = addDaysStr(today, i);
    if (weekdayOf(d) === weekday) out.push(d);
  }
  return out;
}

// Gera os agendamentos que ainda faltam de UM horário fixo. Nunca recria uma data que já teve
// agendamento deste horário fixo (inclusive cancelado), para respeitar quem cancelou um dia.
async function generateForSlot({ prisma, sendPush, slot, now = new Date() }) {
  const today = S.nowInSaoPaulo(now).date;
  const ids = String(slot.serviceIds).split(',').map(Number).filter(Number.isInteger);
  const services = await prisma.service.findMany({ where: { id: { in: ids }, active: true } });
  if (services.length === 0) return { created: [], skipped: 0 };
  const duration = totalDuration(services);
  const names = serviceNames({ services: services.map((service) => ({ service })) });

  const existing = await prisma.appointment.findMany({ where: { fixedSlotId: slot.id, date: { gte: today } }, select: { date: true } });
  const have = new Set(existing.map((a) => a.date));
  const created = [];
  let skipped = 0;

  for (const date of upcomingDates(slot.weekday, today)) {
    if (have.has(date)) continue;
    try {
      const appt = await prisma.$transaction(async (tx) => {
        const ctx = await A.loadContext(date, date, tx);
        const state = A.dayState(ctx, date, now, duration);
        if (!state.hours || state.limitReached || !state.free.includes(slot.time)) return null;
        return tx.appointment.create({
          data: {
            clientName: slot.clientName,
            phone: slot.phone,
            date,
            time: slot.time,
            serviceId: services[0].id,
            durationMinutes: duration,
            status: 'CONFIRMED',
            slotKey: `${date} ${slot.time}`,
            fixedSlotId: slot.id,
            services: { create: services.map((s) => ({ serviceId: s.id })) },
          },
          include: WITH_SERVICES,
        });
      });
      if (appt) created.push(appt);
      else skipped += 1;
    } catch (err) {
      skipped += 1; // horário tomado por outra pessoa no mesmo instante etc.
      if (!(err && err.code === 'P2002')) log.warn('agendamento', 'fixo_falhou', { slotId: slot.id, date, reason: String(err.message).slice(0, 120) });
    }
  }

  if (created.length) {
    const lines = created.map((a) => br(a.date)).join(', ');
    await prisma.notification.createMany({
      data: [
        {
          phone: slot.phone,
          title: 'Horário fixo agendado',
          message: `Seu horário fixo de ${names} às ${slot.time} foi agendado para: ${lines}.`,
        },
        {
          phone: ADMIN_INBOX,
          title: 'Horário fixo agendado',
          message: `${slot.clientName} (fixo) · ${names} às ${slot.time}: ${lines}.`,
        },
      ],
    });
    sendPush([slot.phone], { title: 'Horário fixo agendado', body: `${names} às ${slot.time}: ${lines}.`, data: { screen: '/agendamentos' } }).catch(() => {});
    sendPush([ADMIN_INBOX], { title: 'Horário fixo agendado', body: `${slot.clientName} · ${names} às ${slot.time}`, data: { screen: '/admin' } }).catch(() => {});
  }
  return { created, skipped };
}

let warnedMissing = false;

async function generateAll({ prisma, sendPush, now = new Date() }) {
  // Se o banco/Prisma ainda não conhece a tabela nova, avisa uma vez e segue sem atrapalhar o resto.
  let slots;
  try {
    if (!prisma.fixedSlot) throw new Error('modelo FixedSlot ausente');
    slots = await prisma.fixedSlot.findMany({ where: { active: true } });
  } catch (err) {
    if (!warnedMissing) {
      warnedMissing = true;
      log.warn('system', 'horarios_fixos_desativados', { reason: 'rode "npx prisma generate" e "npx prisma db push"', detail: String(err.message).slice(0, 120) });
    }
    return { created: 0 };
  }
  let total = 0;
  for (const slot of slots) {
    try {
      total += (await generateForSlot({ prisma, sendPush, slot, now })).created.length;
    } catch (err) {
      log.warn('agendamento', 'fixo_geracao_falhou', { slotId: slot.id, reason: String(err.message).slice(0, 160) });
    }
  }
  return { created: total };
}

function start() {
  const prisma = require('../db');
  const { sendPush } = require('./push');
  const tick = () => generateAll({ prisma, sendPush }).catch((err) => console.error('Erro nos horários fixos:', err));
  setTimeout(tick, 30 * 1000);
  return setInterval(tick, EVERY_MS);
}

module.exports = { generateForSlot, generateAll, upcomingDates, start, HORIZON_DAYS };
