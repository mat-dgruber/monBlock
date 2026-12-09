#!/usr/bin/env node
// Assinatura das releases do monBlock (ADR-0020). Só node:crypto.
//
//   node scripts/release-sign.mjs keygen
//     Imprime a chave PRIVADA (PEM) no stdout e a pública no stderr. Mande o stdout direto para o 1Password:
//       node scripts/release-sign.mjs keygen | op document create - --title "monBlock release key" --file-name release-key.pem
//     e cole a pública em src/main/release-key.ts.
//
//   MONBLOCK_RELEASE_KEY=<PEM> node scripts/release-sign.mjs sign <versão> <arquivo>...
//     Com 1Password: MONBLOCK_RELEASE_KEY="$(op document get 'monBlock release key')" node scripts/release-sign.mjs sign 0.13.0 build/windows-setup/monBlock-Setup-0.13.0.exe
//     Gera monBlock-<versão>.manifest.json e .sig ao lado do primeiro arquivo. Anexe os dois à release.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export function signRelease(version, files, privateKeyPem) {
  const manifest = Buffer.from(
    JSON.stringify(
      {
        schema: 1,
        version,
        files: files.map((f) => ({ name: path.basename(f), sha256: crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') })),
      },
      null,
      2
    ) + '\n'
  );
  const signature = crypto.sign(null, manifest, crypto.createPrivateKey(privateKeyPem)).toString('base64');
  return { manifest, signature };
}

const [cmd, version, ...files] = process.argv.slice(2);
if (import.meta.url === `file://${process.argv[1]}`) {
  if (cmd === 'keygen') {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    process.stdout.write(privateKey.export({ type: 'pkcs8', format: 'pem' }));
    process.stderr.write(publicKey.export({ type: 'spki', format: 'pem' }));
  } else if (cmd === 'sign' && /^\d+\.\d+\.\d+$/.test(version ?? '') && files.length) {
    const key = process.env.MONBLOCK_RELEASE_KEY;
    if (!key) throw new Error('MONBLOCK_RELEASE_KEY ausente (use op run).');
    const { manifest, signature } = signRelease(version, files, key);
    const out = path.join(path.dirname(files[0]), `monBlock-${version}.manifest.json`);
    fs.writeFileSync(out, manifest);
    fs.writeFileSync(`${out}.sig`, signature + '\n');
    console.error(`ok: ${out} (+ .sig), ${files.length} arquivo(s)`);
  } else {
    console.error('uso: release-sign.mjs keygen | sign <x.y.z> <arquivo>...');
    process.exit(2);
  }
}
