/**
 * @file ipc-server.ts
 * @description Servidor IPC do `monblockd` (RN-DAEMON-04 / ADR-0007).
 *
 * Socket Unix, uma requisição por linha (`{ id, cmd }`) e uma resposta por linha
 * (`{ id, response }`). O controle de acesso é a permissão do diretório/socket
 * (`root:monblock 0750` / `0660`, spike S4); a autorização real é a credencial do
 * Ajudante verificada pelo daemon. A UI não é confiável.
 */

import type { KeyObject } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { serverAccept, type ChannelCipher, type ClientHello } from './secure-channel.js';
import {
  DAEMON_COMMAND_TYPES,
  buildProblem,
  type DaemonCommand,
  type DaemonResponse,
} from './monblockd.js';

export interface IpcServerOptions {
  socketPath: string;
  handle: (cmd: DaemonCommand) => Promise<DaemonResponse>;
  maxLineBytes?: number;
  idleMs?: number;
  maxConnections?: number;
  socketMode?: number;
  /**
   * Windows (W4): aplica a DACL explícita no pipe já criado. `false`/exceção → o pipe segue no DACL
   * padrão (fail-closed) e `aclStatus()` vira `failed`. Sem o gancho (macOS/Linux): `not-applicable`.
   */
  secureListen?: (socketPath: string) => Promise<boolean>;
  /**
   * B2 (ADR-0019): chave privada Ed25519 do daemon. Com ela, uma conexão que abre com `{"hello":…}`
   * vira canal cifrado (todo frame em AES-256-GCM). Conexões sem hello seguem em texto (app antigo).
   */
  identity?: KeyObject;
}

export type IpcAclStatus = 'ok' | 'failed' | 'not-applicable';

export interface IpcServer {
  close(): Promise<void>;
  connections(): number;
  aclStatus(): IpcAclStatus;
}

const KNOWN_TYPES: ReadonlySet<string> = new Set(DAEMON_COMMAND_TYPES);
const INSTANCE = '/ipc/monblockd';

// ponytail: valida só envelope e `type`; os campos de cada comando já são validados no daemon.
function parseRequest(line: string): { id: unknown; cmd?: DaemonCommand; problem?: DaemonResponse } {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return { id: null, problem: buildProblem(400, 'Payload JSON inválido', 'A linha não é JSON válido.', INSTANCE) };
  }
  const obj = (msg && typeof msg === 'object' ? msg : {}) as { id?: unknown; cmd?: unknown };
  const id = typeof obj.id === 'number' || typeof obj.id === 'string' ? obj.id : null;
  const cmd = obj.cmd as { type?: unknown } | undefined;
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd) || typeof cmd.type !== 'string' || !KNOWN_TYPES.has(cmd.type)) {
    return { id, problem: buildProblem(400, 'Comando inválido', 'Campo `cmd.type` ausente ou desconhecido.', INSTANCE) };
  }
  return { id, cmd: cmd as DaemonCommand };
}

/** Identifica se o caminho do socket é um Named Pipe do Windows. */
export function isWindowsNamedPipe(socketPath: string): boolean {
  return socketPath.startsWith('\\\\.\\pipe\\');
}

/** Remove um socket velho (de um daemon que morreu) sem apagar outro tipo de arquivo por engano. */
function removeStaleSocket(socketPath: string): void {
  try {
    const st = fs.lstatSync(socketPath);
    if (st.isSocket() || (st.isFile() && st.size === 0)) fs.unlinkSync(socketPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

export async function createIpcServer(options: IpcServerOptions): Promise<IpcServer> {
  const maxLineBytes = options.maxLineBytes ?? 64 * 1024;
  const idleMs = options.idleMs ?? 5_000;
  const sockets = new Set<net.Socket>();
  const isNamedPipe = isWindowsNamedPipe(options.socketPath);

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(idleMs, () => socket.destroy());

    let buf = '';
    /** 'new' até a 1ª linha; 'secure' depois de um hello aceito; 'plain' para cliente sem hello. */
    let mode: 'new' | 'plain' | 'secure' = 'new';
    let channel: ChannelCipher | null = null;
    const reply = (id: unknown, response: DaemonResponse) => {
      if (socket.destroyed) return;
      const line = JSON.stringify({ id, response });
      socket.write(`${channel ? channel.seal(line) : line}\n`);
    };

    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (Buffer.byteLength(line) > maxLineBytes) return socket.destroy();
        if (!line.trim()) continue;
        if (mode === 'new') {
          let first: unknown = null;
          try {
            first = JSON.parse(line);
          } catch {
            // não é JSON: segue como texto e o parseRequest responde 400
          }
          if (first && typeof first === 'object' && 'hello' in (first as object)) {
            const accepted = options.identity ? serverAccept(first as ClientHello, options.identity) : null;
            if (!accepted) return socket.destroy();
            socket.write(`${JSON.stringify(accepted.ack)}\n`);
            channel = accepted.channel;
            mode = 'secure';
            continue;
          }
          mode = 'plain';
        }
        if (mode === 'secure') {
          try {
            line = channel!.open(line);
          } catch {
            return socket.destroy(); // frame alterado, repetido ou fora de ordem
          }
        }
        const { id, cmd, problem } = parseRequest(line);
        if (problem || !cmd) {
          reply(id, problem!);
          continue;
        }
        options
          .handle(cmd)
          .then((res) => reply(id, res))
          .catch((err: unknown) => {
            console.error(JSON.stringify({ level: 'error', event: 'ipc.command_failed', type: cmd.type, err: (err as Error)?.message ?? String(err) }));
            reply(id, buildProblem(500, 'Erro interno do daemon', 'Falha ao processar o comando.', INSTANCE));
          });
      }
      if (Buffer.byteLength(buf) > maxLineBytes) socket.destroy();
    });
  });
  server.maxConnections = options.maxConnections ?? 8;

  if (!isNamedPipe) {
    removeStaleSocket(options.socketPath);
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.socketPath, () => {
      server.off('error', reject);
      resolve();
    });
  });
  if (!isNamedPipe) {
    fs.chmodSync(options.socketPath, options.socketMode ?? 0o660);
  }

  let acl: IpcAclStatus = 'not-applicable';
  if (options.secureListen) {
    try {
      acl = (await options.secureListen(options.socketPath)) ? 'ok' : 'failed';
    } catch {
      acl = 'failed';
    }
    if (acl === 'failed') console.error('[monblockd] DACL do pipe não aplicada: usuário comum só lê (fail-closed).');
  }

  return {
    aclStatus: () => acl,
    connections: () => sockets.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
