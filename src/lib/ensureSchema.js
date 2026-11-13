const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const log = require('./logger');

const ROOT = path.join(__dirname, '..', '..');

function prismaCli() {
  const candidates = [
    path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js'),
    path.join(ROOT, '..', 'node_modules', 'prisma', 'build', 'index.js'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function pushSchema() {
  return new Promise((resolve, reject) => {
    const cli = prismaCli();
    if (!cli) return reject(new Error('Prisma CLI não encontrado. Rode "npm install" na pasta da aplicação.'));
    execFile(
      process.execPath,
      [cli, 'db', 'push', '--skip-generate'],
      { cwd: ROOT, env: process.env, timeout: 120000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(String(stderr || stdout || err.message).slice(0, 500)));
        resolve(String(stdout).slice(-300));
      }
    );
  });
}

const isMissingTable = (err) =>
  !!err && (err.code === 'P2021' || err.code === 'P2022' || /does not exist|no such table|no such column/i.test(String(err.message || '')));

// Se o arquivo do banco foi trocado/apagado (ex.: deploy pelo GitHub) e as tabelas não existem,
// cria as tabelas sozinho. Nunca apaga dados: "db push" recusa mudanças destrutivas.
async function ensureSchema() {
  const prisma = require('../db');
  try {
    await prisma.user.count();
    await prisma.admin.count();
    await prisma.service.count();
    return { ok: true, fixed: false };
  } catch (err) {
    if (!isMissingTable(err)) throw err;
    log.warn('system', 'tabelas_ausentes_criando_banco', { reason: String(err.message).split('\n').filter(Boolean).pop() });
    await pushSchema();
    log.info('system', 'banco_criado_automaticamente');
    return { ok: true, fixed: true };
  }
}

module.exports = { ensureSchema };
