/**
 * @file secure-channel.test.ts
 * @description B2 (plano 2026-11-29-correcoes-review-max, fase 3): canal autenticado e cifrado app ↔ daemon.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clientFinish,
  createClientHello,
  loadOrCreateDaemonIdentity,
  serverAccept,
  signSnapshot,
  verifySnapshot,
} from '../../src/daemon/secure-channel.js';

const identity = () => crypto.generateKeyPairSync('ed25519');

describe('Handshake (X25519 efêmero assinado por Ed25519)', () => {
  it('cliente e daemon chegam às mesmas chaves e trocam frames cifrados nos dois sentidos', () => {
    // Arrange
    const id = identity();
    const { hello, pending } = createClientHello();

    // Act
    const server = serverAccept(hello, id.privateKey);
    const client = clientFinish(pending, server!.ack, id.publicKey);

    // Assert
    expect(server).not.toBeNull();
    expect(client).not.toBeNull();
    const c2s = client!.seal('{"id":1,"cmd":{"type":"GET_STATE"}}');
    expect(c2s).not.toContain('GET_STATE');
    expect(server!.channel.open(c2s)).toBe('{"id":1,"cmd":{"type":"GET_STATE"}}');
    const s2c = server!.channel.seal('{"id":1,"response":{"status":200}}');
    expect(client!.open(s2c)).toBe('{"id":1,"response":{"status":200}}');
  });

  it('assinatura de outra chave (impostor sem a privada do daemon): o cliente recusa', () => {
    const real = identity();
    const impostor = identity();
    const { hello, pending } = createClientHello();
    const server = serverAccept(hello, impostor.privateKey);
    expect(clientFinish(pending, server!.ack, real.publicKey)).toBeNull();
  });

  it('relay que troca a chave efêmera do daemon pela sua (MITM): a assinatura do transcript não confere', () => {
    const id = identity();
    const { hello, pending } = createClientHello();
    const server = serverAccept(hello, id.privateKey)!;
    const relayEph = crypto.generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');
    const tampered = { helloAck: { ...server.ack.helloAck, eph: relayEph } };
    expect(clientFinish(pending, tampered, id.publicKey)).toBeNull();
  });

  it('relay cego (repassa bytes sem alterar): não consegue ler os frames, e frame alterado é recusado', () => {
    const id = identity();
    const { hello, pending } = createClientHello();
    const server = serverAccept(hello, id.privateKey)!;
    const client = clientFinish(pending, server.ack, id.publicKey)!;
    const frame = client.seal(JSON.stringify({ id: 7, cmd: { type: 'UNINSTALL_AUTHORIZED', password: 'segredo-do-ajudante' } }));

    // O relay vê só isto:
    expect(frame).not.toContain('segredo');
    expect(frame).not.toContain('UNINSTALL');

    const raw = Buffer.from(JSON.parse(frame).c, 'base64');
    raw[5] ^= 0xff;
    expect(() => server.channel.open(JSON.stringify({ c: raw.toString('base64') }))).toThrow();
  });

  it('frame repetido ou fora de ordem é recusado (contador)', () => {
    const id = identity();
    const { hello, pending } = createClientHello();
    const server = serverAccept(hello, id.privateKey)!;
    const client = clientFinish(pending, server.ack, id.publicKey)!;
    const f1 = client.seal('a');
    const f2 = client.seal('b');
    expect(() => server.channel.open(f2)).toThrow(); // fora de ordem
    expect(server.channel.open(f1)).toBe('a');
    expect(() => server.channel.open(f1)).toThrow(); // repetido
  });

  it('hello malformado: o daemon recusa sem lançar', () => {
    const id = identity();
    expect(serverAccept({ hello: { v: 2, eph: 'x', nonce: 'y' } } as never, id.privateKey)).toBeNull();
    expect(serverAccept({} as never, id.privateKey)).toBeNull();
  });
});

describe('Identidade do daemon', () => {
  it('gera o par uma vez, regrava a pública a partir da privada se ela sumir, e mantém a mesma chave', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-id-'));
    const priv = path.join(dir, 'daemon-ed25519.pem');
    const pub = path.join(dir, 'daemon.pub');

    const first = loadOrCreateDaemonIdentity(priv, pub);
    const pubText = fs.readFileSync(pub, 'utf8');
    fs.rmSync(pub);
    const second = loadOrCreateDaemonIdentity(priv, pub);

    expect(fs.readFileSync(pub, 'utf8')).toBe(pubText);
    expect(second.publicKey.export({ type: 'spki', format: 'pem' })).toBe(first.publicKey.export({ type: 'spki', format: 'pem' }));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('Snapshot de regras assinado (boot do app com o daemon fora)', () => {
  const rules = { enabledCategories: ['adult'], blockedDomains: ['x.com'], allowlistDomains: [], keywords: [], lockIncognito: true };

  it('assinado pelo daemon e recente: vale', () => {
    const id = identity();
    const snap = signSnapshot(rules, id.privateKey, 1_000);
    expect(verifySnapshot(snap, id.publicKey, 1_000 + 3600_000)).toEqual(rules);
  });

  it('alterado pela pessoa (ex.: tirou a categoria), de outra chave ou com mais de 7 dias: não vale', () => {
    const id = identity();
    const snap = signSnapshot(rules, id.privateKey, 1_000);
    const forged = { ...snap, payload: Buffer.from(JSON.stringify({ rules: { ...rules, enabledCategories: [] }, issuedAtMs: 1_000 })).toString('base64') };
    expect(verifySnapshot(forged, id.publicKey, 2_000)).toBeNull();
    expect(verifySnapshot(snap, identity().publicKey, 2_000)).toBeNull();
    expect(verifySnapshot(snap, id.publicKey, 1_000 + 8 * 24 * 3600_000)).toBeNull();
  });
});
