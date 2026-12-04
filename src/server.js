require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
  console.error('Defina JWT_SECRET (16+ caracteres) no arquivo .env antes de iniciar.');
  process.exit(1);
}

if (!process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY.length < 32) {
  console.error('Defina ENCRYPTION_KEY (32+ caracteres) no arquivo .env antes de iniciar. Veja o .env.example.');
  process.exit(1);
}

const { errorHandler } = require('./lib/http');
const log = require('./lib/logger');
const { ensureBaseData } = require('./lib/bootstrap');
const publicRoutes = require('./routes/public');
const adminRoutes = require('./routes/admin');

const app = express();
// Hostinger coloca um ou mais proxies na frente do Node. 'true' confia na cadeia inteira de X-Forwarded-For.
app.set('trust proxy', process.env.TRUST_PROXY === 'false' ? false : true);

const origins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(helmet());
app.use(log.requestLogger);
// CORS liberado para qualquer origem (a API é protegida por login/JWT, não por origem).
app.use(cors());
app.use(express.json({ limit: '50kb' }));

app.use('/api/admin', adminRoutes);
app.use('/api', publicRoutes);

app.use((_req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));
app.use(errorHandler);

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`API Bela Donzela rodando na porta ${port}`);
  log.info('system', 'servidor_iniciado', { port });
  require('./lib/ensureSchema')
    .ensureSchema()
    .catch((err) => {
      console.error('Não foi possível preparar o banco de dados:', err.message);
      log.error('system', 'banco_falhou', { reason: String(err.message).slice(0, 400) });
    })
    .then(() =>
      ensureBaseData().catch((err) => {
        console.error('Não foi possível preparar os dados iniciais:', err.message);
        log.error('system', 'dados_iniciais_falharam', { reason: err.message });
      })
    )
    .then(() =>
      require('./lib/upgrade')
        .upgradeAppointments()
        .catch((err) => console.error('Não foi possível ajustar os agendamentos antigos:', err.message))
    );
  require('./lib/reminders').start();
  require('./lib/fixedSlots').start();
});