/**
 * @file secure-channel.ts
 * @description Canal autenticado e cifrado entre o app e o `monblockd` (B2, ADR-0019).
 *
 * Motivo: no Windows um usuário comum consegue criar outra instância servidora de `\\.\pipe\monblockd`
 * e o app pode conectar nela. Provar a identidade com uma assinatura avulsa não basta: um impostor-relay
 * repassa o desafio ao daemon real. Aqui a assinatura Ed25519 cobre o transcript do X25519 efêmero, e todo
 * frame depois vai em AES-256-GCM com contador. Um relay vira um cano cego: não lê nem altera nada.
 *
 * Só `node:crypto`. Chave privada e chaves de sessão nunca vão para log.
 */

import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LABEL = 'monblockd-v1';
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const NONCE_BYTES = 32;

export interface ClientHello {
  hello: { v: 1; eph: string; nonce: string };
}

export interface ServerAck {
  helloAck: { eph: string; nonce: string; sig: string };
}

export interface PendingHandshake {
  ephPrivate: KeyObject;
  eph: Buffer;
  nonce: Buffer;
}

const rawX25519 = (pub: KeyObject): Buffer => pub.export({ type: 'spki', format: 'der' }).subarray(X25519_SPKI_PREFIX.length);
const x25519FromRaw = (raw: Buffer): KeyObject =>
  crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });

const transcript = (appEph: Buffer, nonceA: Buffer, daemonEph: Buffer, nonceD: Buffer): Buffer =>
  Buffer.concat([Buffer.from(LABEL), appEph, nonceA, daemonEph, nonceD]);

const decode = (b64: unknown, len: number): Buffer | null => {
  if (typeof b64 !== 'string') return null;
  const buf = Buffer.from(b64, 'base64');
  return buf.length === len ? buf : null;
};

/**
 * Frames de uma direção: AES-256-GCM, IV = contador de 64 bits (12 bytes), AAD = rótulo + direção.
 * Contador fora de ordem, repetido ou tag inválida lança (a conexão é derrubada por quem chamou).
 */
export class ChannelCipher {
  private sendCounter = 0n;
  private recvCounter = 0n;

  constructor(
    private readonly sendKey: Buffer,
    private readonly recvKey: Buffer,
    private readonly sendAad: Buffer,
    private readonly recvAad: Buffer
  ) {}

  private static iv(counter: bigint): Buffer {
    const iv = Buffer.alloc(12);
    iv.writeBigUInt64BE(counter, 4);
    return iv;
  }

  /** Cifra uma linha de protocolo; devolve `{"c":"<base64>"}`. */
  seal(plaintext: string): string {
    const iv = ChannelCipher.iv(this.sendCounter);
    this.sendCounter += 1n;
    const cipher = crypto.createCipheriv('aes-256-gcm', this.sendKey, iv);
    cipher.setAAD(this.sendAad);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    return JSON.stringify({ c: ct.toString('base64') });
  }

  /** Decifra `{"c":"..."}`; lança se o frame foi alterado, repetido ou chegou fora de ordem. */
  open(line: string): string {
    const parsed = JSON.parse(line) as { c?: unknown };
    if (typeof parsed.c !== 'string') throw new Error('frame sem payload cifrado');
    const raw = Buffer.from(parsed.c, 'base64');
    if (raw.length < 16) throw new Error('frame curto');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.recvKey, ChannelCipher.iv(this.recvCounter));
    decipher.setAAD(this.recvAad);
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const pt = Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]);
    this.recvCounter += 1n;
    return pt.toString('utf8');
  }
}

const sessionKeys = (shared: Buffer, nonceA: Buffer, nonceD: Buffer): { c2s: Buffer; s2c: Buffer } => {
  const okm = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.concat([nonceA, nonceD]), LABEL, 64));
  return { c2s: okm.subarray(0, 32), s2c: okm.subarray(32, 64) };
};

const C2S = Buffer.from(`${LABEL}|c2s`);
const S2C = Buffer.from(`${LABEL}|s2c`);

/** Cliente: primeira linha da conexão. */
export function createClientHello(): { hello: ClientHello; pending: PendingHandshake } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
  const eph = rawX25519(publicKey);
  const nonce = crypto.randomBytes(NONCE_BYTES);
  return {
    hello: { hello: { v: 1, eph: eph.toString('base64'), nonce: nonce.toString('base64') } },
    pending: { ephPrivate: privateKey, eph, nonce },
  };
}

/** Daemon: valida o hello, responde com a efêmera dele e a assinatura do transcript. `null` = recusa. */
export function serverAccept(msg: ClientHello, identityPrivate: KeyObject): { ack: ServerAck; channel: ChannelCipher } | null {
  try {
    const h = msg?.hello;
    if (!h || h.v !== 1) return null;
    const appEph = decode(h.eph, 32);
    const nonceA = decode(h.nonce, NONCE_BYTES);
    if (!appEph || !nonceA) return null;
    const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
    const daemonEph = rawX25519(publicKey);
    const nonceD = crypto.randomBytes(NONCE_BYTES);
    const sig = crypto.sign(null, transcript(appEph, nonceA, daemonEph, nonceD), identityPrivate);
    const shared = crypto.diffieHellman({ privateKey, publicKey: x25519FromRaw(appEph) });
    const { c2s, s2c } = sessionKeys(shared, nonceA, nonceD);
    return {
      ack: { helloAck: { eph: daemonEph.toString('base64'), nonce: nonceD.toString('base64'), sig: sig.toString('base64') } },
      channel: new ChannelCipher(s2c, c2s, S2C, C2S),
    };
  } catch {
    return null;
  }
}

/** Cliente: confere a assinatura com a pública do daemon e deriva o canal. `null` = não é o daemon. */
export function clientFinish(pending: PendingHandshake, msg: ServerAck, daemonPublic: KeyObject): ChannelCipher | null {
  try {
    const a = msg?.helloAck;
    const daemonEph = decode(a?.eph, 32);
    const nonceD = decode(a?.nonce, NONCE_BYTES);
    if (!daemonEph || !nonceD || typeof a?.sig !== 'string') return null;
    const ok = crypto.verify(null, transcript(pending.eph, pending.nonce, daemonEph, nonceD), daemonPublic, Buffer.from(a.sig, 'base64'));
    if (!ok) return null;
    const shared = crypto.diffieHellman({ privateKey: pending.ephPrivate, publicKey: x25519FromRaw(daemonEph) });
    const { c2s, s2c } = sessionKeys(shared, pending.nonce, nonceD);
    return new ChannelCipher(c2s, s2c, C2S, S2C);
  } catch {
    return null;
  }
}

/**
 * Identidade de longo prazo do daemon. A privada fica no DATA_DIR (só SYSTEM/Administradores); a pública
 * em `pubPath` (pasta do programa, que só admin grava), regravada a partir da privada se sumir.
 */
export function loadOrCreateDaemonIdentity(privPath: string, pubPath: string): { privateKey: KeyObject; publicKey: KeyObject } {
  let privateKey: KeyObject;
  if (fs.existsSync(privPath)) {
    privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, 'utf8'));
  } else {
    privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
    fs.mkdirSync(path.dirname(privPath), { recursive: true });
    fs.writeFileSync(privPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
  const current = fs.existsSync(pubPath) ? fs.readFileSync(pubPath, 'utf8') : null;
  if (current !== pubPem) {
    fs.mkdirSync(path.dirname(pubPath), { recursive: true });
    fs.writeFileSync(pubPath, pubPem, { mode: 0o644 });
  }
  return { privateKey, publicKey };
}

/** Lê a pública do daemon (PEM). `null` se não existir ou for inválida. */
export function readDaemonPublicKey(pubPath: string): KeyObject | null {
  try {
    return crypto.createPublicKey(fs.readFileSync(pubPath, 'utf8'));
  } catch {
    return null;
  }
}

// MARK: - Snapshot de regras assinado (boot do app com o daemon fora)

export interface SignedSnapshot {
  payload: string;
  sig: string;
}

const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 3600_000;

/** Daemon: assina `{rules, issuedAtMs}` (sem grants nem segredos). */
export function signSnapshot(rules: unknown, identityPrivate: KeyObject, nowMs: number): SignedSnapshot {
  const payload = Buffer.from(JSON.stringify({ rules, issuedAtMs: nowMs }));
  return { payload: payload.toString('base64'), sig: crypto.sign(null, Buffer.concat([Buffer.from(`${LABEL}|snapshot`), payload]), identityPrivate).toString('base64') };
}

/** App: devolve as regras se a assinatura confere e o snapshot tem menos de 7 dias; senão `null`. */
export function verifySnapshot<T = unknown>(snap: SignedSnapshot | null | undefined, daemonPublic: KeyObject, nowMs: number): T | null {
  try {
    if (!snap || typeof snap.payload !== 'string' || typeof snap.sig !== 'string') return null;
    const payload = Buffer.from(snap.payload, 'base64');
    const ok = crypto.verify(null, Buffer.concat([Buffer.from(`${LABEL}|snapshot`), payload]), daemonPublic, Buffer.from(snap.sig, 'base64'));
    if (!ok) return null;
    const parsed = JSON.parse(payload.toString('utf8')) as { rules?: T; issuedAtMs?: number };
    if (typeof parsed.issuedAtMs !== 'number' || nowMs - parsed.issuedAtMs > SNAPSHOT_MAX_AGE_MS || parsed.issuedAtMs - nowMs > 3600_000) return null;
    return parsed.rules ?? null;
  } catch {
    return null;
  }
}
