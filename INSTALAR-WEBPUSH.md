# Notificações do site (Web Push) — como aplicar

Arquivos deste pacote (copie por cima, mantendo as pastas; **não** mexe no .env nem no banco):
- `src/lib/webpush.js` (novo)
- `src/lib/push.js` (envia também para o site)
- `src/routes/public.js` (nova rota `GET /api/web-push/key`)
- `package.json` (adiciona `web-push`)

## Passos
1. Gere as chaves (uma vez só) no seu computador, dentro da pasta do backend:
   `npm install` e depois `node -e "const k=require('web-push').generateVAPIDKeys();console.log('VAPID_PUBLIC_KEY='+k.publicKey+'\nVAPID_PRIVATE_KEY='+k.privateKey)"`
2. No `.env` do backend (ou nas variáveis de ambiente do Node.js na Hostinger) acrescente:
   ```
   VAPID_PUBLIC_KEY=...
   VAPID_PRIVATE_KEY=...
   VAPID_SUBJECT=mailto:seu-email@exemplo.com
   ```
   Não troque essas chaves depois (quem já ativou teria que ativar de novo). Não publique a chave privada.
3. Envie os arquivos para a Hostinger, rode **npm install** (instala o `web-push`) e **reinicie** a aplicação.
4. Teste: abra `https://apiagendamento.monex.net.br/api/web-push/key` — deve mostrar `{"publicKey":"B..."}`.
5. No site, ative as notificações. Como admin, `POST /api/admin/push-test` (com o token do admin) manda um aviso de teste.
6. `CORS_ORIGINS` já não bloqueia (o servidor usa `cors()` aberto), nada a mudar.

O app Android e o envio via Firebase continuam exatamente como antes.
