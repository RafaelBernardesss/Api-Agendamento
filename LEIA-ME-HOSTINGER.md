# Publicar na Hostinger (Node.js)

1. No hPanel > Node.js, envie o conteúdo desta pasta (ou o .zip) para a aplicação.
2. NÃO existe `prisma/dev.db` neste pacote de propósito: o banco que já está na Hostinger fica como está
   (agendamentos e clientes são mantidos). Se for a primeira instalação, o `npm start` cria o banco sozinho.
3. Comando de instalação: `npm install`. Comando de início: `npm start`. Arquivo de entrada: `src/server.js`. Node 20+.
4. Reinicie a aplicação.
5. Teste: abra `https://apiagendamento.monex.net.br/api/health` (deve responder `{"ok":true}`).
6. Variável opcional no .env: `EXPO_ACCESS_TOKEN` (token do Expo) deixa o envio de notificações mais seguro.

Se trocar o JWT_SECRET, o admin só precisa entrar de novo. NÃO troque o ENCRYPTION_KEY.
