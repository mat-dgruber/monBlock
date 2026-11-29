/**
 * @file secure-channel-ipc.test.ts
 * @description B2 ponta a ponta: servidor IPC real + DaemonClient real, com impostor e com relay no meio.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createIpcServer, type IpcServer } from '../../src/daemon/ipc-server.js';
import type { DaemonCommand, DaemonResponse } from '../../src/daemon/monblockd.js';
import { DaemonClient } from '../../src/main/daemon-client.js';

const uniq = () => crypto.randomBytes(6).toString('hex');
const socketPath = () =>
  process.platform === 'win32' ? `\\\\.\\pipe\\mb-sc-test-${uniq()}` : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mb-sc-')), 's.sock');

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return cond();
};

describe('Canal autenticado ponta a ponta (B2)', () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0)) await c();
  });

  const startDaemon = async (identity: crypto.KeyObject) => {
    const p = socketPath();
    const seen: DaemonCommand[] = [];
    const server: IpcServer = await createIpcServer({
      socketPath: p,
      identity,
      handle: async (cmd) => {
        seen.push(cmd);
        return { status: 200, ok: true } as unknown as DaemonResponse;
      },
    });
    cleanups.push(() => server.close());
    return { path: p, seen };
  };

  const client = (p: string, pub: crypto.KeyObject | null) => {
    const c = new DaemonClient({ socketPath: p, requireChannel: true, daemonPublicKey: () => pub, minBackoffMs: 50, maxBackoffMs: 100, handshakeTimeoutMs: 500 });
    cleanups.push(() => c.close());
    return c;
  };

  it('com o daemon verdadeiro: fica online e o comando chega', async () => {
    const id = crypto.generateKeyPairSync('ed25519');
    const daemon = await startDaemon(id.privateKey);
    const c = client(daemon.path, id.publicKey);

    expect(await waitFor(() => c.status === 'online')).toBe(true);
    const res = await c.call({ type: 'GET_STATE' });
    expect(res.status).toBe(200);
    expect(daemon.seen.map((x) => x.type)).toEqual(['GET_STATE']);
  });

  it('impostor que responde sozinho (daemon parado): o app nunca fica online e nada é enviado', async () => {
    const p = socketPath();
    const received: string[] = [];
    const impostor = net.createServer((s) => {
      s.on('error', () => {}); // o app derruba a conexão: escrever depois dá EPIPE
      s.on('data', (d) => {
        received.push(d.toString());
        s.write('{"helloAck":{"eph":"AAAA","nonce":"AAAA","sig":"AAAA"}}\n');
        s.write('{"id":1,"response":{"status":200,"state":{"temporaryGrants":[{"target":"*"}]}}}\n');
      });
    });
    await new Promise<void>((r) => impostor.listen(p, r));
    cleanups.push(() => new Promise<void>((r) => impostor.close(() => r())));
    const c = client(p, crypto.generateKeyPairSync('ed25519').publicKey);

    await new Promise((r) => setTimeout(r, 600));
    expect(c.status).toBe('offline');
    await expect(c.call({ type: 'GET_STATE' })).rejects.toThrow(/offline/);
    expect(received.join('')).not.toContain('GET_STATE');
  });

  it('impostor que é outro daemon (outra chave): recusado', async () => {
    const other = crypto.generateKeyPairSync('ed25519');
    const daemon = await startDaemon(other.privateKey);
    const c = client(daemon.path, crypto.generateKeyPairSync('ed25519').publicKey);
    await new Promise((r) => setTimeout(r, 600));
    expect(c.status).toBe('offline');
    expect(daemon.seen).toEqual([]);
  });

  it('relay no meio (repassa bytes ao daemon real): funciona, mas o relay só vê texto cifrado', async () => {
    // Arrange: daemon real em S; relay em R conecta-se a S e repassa tudo, gravando o que passa.
    const id = crypto.generateKeyPairSync('ed25519');
    const daemon = await startDaemon(id.privateKey);
    const r = socketPath();
    const captured: Buffer[] = [];
    const relay = net.createServer((fromApp) => {
      const toDaemon = net.connect(daemon.path);
      fromApp.on('error', () => toDaemon.destroy());
      toDaemon.on('error', () => fromApp.destroy());
      fromApp.on('data', (d) => {
        captured.push(d);
        toDaemon.write(d);
      });
      toDaemon.on('data', (d) => {
        captured.push(d);
        fromApp.write(d);
      });
      fromApp.on('close', () => toDaemon.destroy());
      toDaemon.on('close', () => fromApp.destroy());
    });
    await new Promise<void>((res) => relay.listen(r, res));
    cleanups.push(() => new Promise<void>((res) => relay.close(() => res())));
    const c = client(r, id.publicKey);

    // Act
    expect(await waitFor(() => c.status === 'online')).toBe(true);
    await c.call({ type: 'UNINSTALL_AUTHORIZED', password: 'senha-do-ajudante-123' } as unknown as DaemonCommand);

    // Assert
    const all = Buffer.concat(captured).toString('utf8');
    expect(daemon.seen.map((x) => x.type)).toEqual(['UNINSTALL_AUTHORIZED']);
    expect(all).not.toContain('senha-do-ajudante');
    expect(all).not.toContain('UNINSTALL_AUTHORIZED');
    expect(all).not.toContain('"status"');
  });

  it('sem a pública do daemon (arquivo ausente): offline', async () => {
    const id = crypto.generateKeyPairSync('ed25519');
    const daemon = await startDaemon(id.privateKey);
    const c = client(daemon.path, null);
    await new Promise((r) => setTimeout(r, 600));
    expect(c.status).toBe('offline');
  });

  it('cliente antigo (sem hello) ainda é atendido em texto: compatibilidade por um release', async () => {
    const id = crypto.generateKeyPairSync('ed25519');
    const daemon = await startDaemon(id.privateKey);
    const c = new DaemonClient({ socketPath: daemon.path });
    cleanups.push(() => c.close());
    expect(await waitFor(() => c.status === 'online')).toBe(true);
    expect((await c.call({ type: 'GET_STATE' })).status).toBe(200);
  });
});
