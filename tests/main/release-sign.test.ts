import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { signRelease } from '../../scripts/release-sign.mjs';
import { verifyReleaseManifest } from '../../src/main/updater.js';
import { RELEASE_PUBLIC_KEY_PEM } from '../../src/main/release-key.js';

describe('release-sign.mjs ↔ updater (ADR-0020)', () => {
  it('o manifesto assinado pelo script é aceito pelo updater, com o hash real do arquivo', () => {
    // Arrange
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monblock-sign-'));
    const file = path.join(dir, 'monBlock-Setup-0.13.0.exe');
    fs.writeFileSync(file, 'instalador');
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');

    // Act
    const { manifest, signature } = signRelease('0.13.0', [file], privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const parsed = verifyReleaseManifest(manifest, signature, publicKey.export({ type: 'spki', format: 'pem' }).toString(), '0.13.0');

    // Assert
    expect(parsed.files).toEqual([
      { name: 'monBlock-Setup-0.13.0.exe', sha256: crypto.createHash('sha256').update('instalador').digest('hex') },
    ]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a chave pública embutida no app é Ed25519 válida (release sem ela recusaria toda atualização)', () => {
    expect(crypto.createPublicKey(RELEASE_PUBLIC_KEY_PEM).asymmetricKeyType).toBe('ed25519');
  });
});
