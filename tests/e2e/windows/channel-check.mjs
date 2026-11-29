// E2E (B2, ADR-0019): conecta ao monblockd exigindo o canal autenticado e cifrado, com a pública instalada.
// Uso: node channel-check.mjs <dist-url> <daemon.pub> <segundos>  -> imprime {"online":bool,"status":n|null}
const [, , distUrl, pubPath, secs = '15'] = process.argv;
const { DaemonClient } = await import(`${distUrl}/main/daemon-client.js`);
const { readDaemonPublicKey } = await import(`${distUrl}/daemon/secure-channel.js`);
const client = new DaemonClient({
  socketPath: '\\\\.\\pipe\\monblockd',
  requireChannel: true,
  daemonPublicKey: () => readDaemonPublicKey(pubPath),
  minBackoffMs: 200,
  maxBackoffMs: 1000,
});
const end = Date.now() + Number(secs) * 1000;
while (client.status !== 'online' && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
let status = null;
if (client.status === 'online') {
  try {
    status = (await client.call({ type: 'GET_STATE' })).status;
  } catch {
    status = null;
  }
}
console.log(JSON.stringify({ online: client.status === 'online', status }));
client.close();
process.exit(0);
