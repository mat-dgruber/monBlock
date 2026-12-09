# Especificação de Design: Assinatura das releases e updater autenticado

**Data:** 2026-12-09  
**Status:** Aprovada pelo usuário em 2026-12-09 (Windows: Authenticode adiado; macOS: na release pública, sem Developer ID por enquanto)  
**Origem:** bloqueadores 2 e 3 de `docs/ai/reports/2026-12-09-prontidao-publicacao.md`  
**ADR previsto:** ADR-0020 (chave de assinatura de releases e verificação no updater)

---

## 1. Contexto

1. **Updater sem autenticidade.** `src/main/updater.ts` obtém o SHA-256 do asset `*.sha256` ou das notas da **mesma release** e só então baixa o instalador para `os.tmpdir()` e o abre (`src/main/main.ts:565-572`). Quem controla a release (conta GitHub ou token de CI comprometido) troca instalador e hash juntos, e o app instala o binário dele com UAC/administrador. É o maior vetor de comprometimento em massa do produto.
2. **Binários sem assinatura de plataforma.**
   - Windows: `monBlock-Setup-*.exe`, `monBlock.exe` e `monblockd.exe` (SEA, que tem a assinatura do `node.exe` removida em `scripts/build-daemon-sea.ps1`) não têm Authenticode → aviso do SmartScreen e alto risco de falso positivo de antivírus (serviço SYSTEM que edita hosts e políticas).
   - macOS: `build-app.sh` e `build-daemon-sea.sh` já aceitam `MONBLOCK_CODESIGN_ID`/`MONBLOCK_INSTALLER_ID`, mas sem Developer ID nem notarização o Gatekeeper recusa.
3. **Fato lateral:** o updater consulta `/releases/latest`, que ignora pre-releases. Hoje (v0.11/v0.12 pre-release) ninguém recebe atualização pelo app.

## 2. Objetivos

- O app só baixa e abre um instalador cujo hash veio de um **manifesto assinado por uma chave do autor que o GitHub não tem**.
- Pipeline pronto para assinar com Authenticode (Windows) e Developer ID + notarização (macOS) assim que os certificados existirem, sem mudar código depois.
- Zero dependência nova: Ed25519 do `node:crypto` (o mesmo usado no ADR-0019).

### Restrições técnicas

- Só `node:crypto` (Ed25519 nativo do Node/Electron 45); nenhuma dependência nova.
- O updater roda no processo principal do Electron, sem privilégio; a verificação tem que acontecer **antes** de gravar o arquivo e de `shell.openPath`.
- O instalador é aberto pela pessoa e eleva por UAC/senha de admin: a assinatura é a última barreira antes de código com privilégio máximo.
- O hash do Inno Setup e do Electron já é fixado no CI; a assinatura de plataforma não pode exigir segredo no runner do PR (CI precisa continuar verde sem secrets).

## 3. Não objetivos

- Comprar certificados ou criar contas (decisão e ação do usuário — ver seção 9).
- Auto-instalação silenciosa; o fluxo continua "baixar → pessoa abre → UAC".
- Release automatizada por CI com a chave de assinatura (a chave fica **fora** do GitHub; ver R1).
- Rotação multi-chave. `ponytail:` uma chave; rotação = release assinada pela chave antiga que embute a nova.

## 4. Requisitos

### R1 — Chave de assinatura de releases

- Par Ed25519 gerado uma vez por `scripts/release-sign.mjs keygen`.
- **Privada:** só no 1Password do autor; usada via `op run -- node scripts/release-sign.mjs sign <dir>`. Nunca em secret do GitHub, nunca em disco fora do processo.
- **Pública:** constante PEM em `src/main/release-key.ts`, versionada e revisável.

### R2 — Manifesto assinado por release

`release-sign.mjs sign <dir>` gera, para os instaladores em `<dir>`:

- `monBlock-<versão>.manifest.json`: `{ "schema": 1, "version": "<semver>", "files": [{ "name": "...", "sha256": "<hex>" }] }`;
- `monBlock-<versão>.manifest.json.sig`: assinatura Ed25519 (base64) sobre os **bytes exatos** do JSON.

Os dois são anexados à release junto com os instaladores. O `.sha256` atual continua (verificação manual do README), mas o updater **não confia mais** nele nem nas notas.

### R3 — Verificação no updater (fail-closed)

Em `checkForAppUpdates`/`downloadAppUpdate`:

1. Baixar manifesto e `.sig` (tamanho máximo 64 KB cada, timeout existente).
2. Verificar a assinatura com a chave embutida **antes** de fazer parse do JSON.
3. Exigir `manifest.version === tag sem "v"` e `> versão atual` (impede servir manifesto antigo válido = downgrade).
4. Pegar o SHA-256 do instalador **pelo nome** no manifesto; nome ausente → recusa.
5. Baixar, comparar hash (já existe), só então gravar e devolver o caminho.

Qualquer falha → `hasUpdate: false` com motivo legível ("atualização sem assinatura válida"), sem baixar nada. Remover a extração de hash das notas e o `allowUnverified` (não usado em produção).

### R4 — Assinatura de plataforma no pipeline (Windows)

- `scripts/build-windows-setup.ps1` (e `build-daemon-sea.ps1`/`build-app-win.ps1`): se `MONBLOCK_SIGN_CMD` estiver definida, assinar `monblockd.exe` (depois da injeção SEA), `monBlock.exe` e o Setup (diretiva `SignTool` do Inno, que também assina o desinstalador). Sem a variável: comportamento atual + aviso no log.
- `MONBLOCK_SIGN_CMD` é o comando completo do provedor escolhido (signtool + certificado em token/HSM, ou Azure Artifact Signing), com timestamp RFC 3161. O script não conhece o provedor.
- Verificação pós-build: `Get-AuthenticodeSignature` = `Valid` quando assinado.

### R5 — Assinatura de plataforma (macOS)

- Releases macOS só com `MONBLOCK_CODESIGN_ID` (Developer ID Application), `--options runtime --timestamp` (hoje `--timestamp=none` no daemon) e `MONBLOCK_INSTALLER_ID` no `.pkg`.
- Novo passo `xcrun notarytool submit --wait` + `xcrun stapler staple` no `.pkg` e no `.app` quando `MONBLOCK_NOTARY_PROFILE` existir.
- Só se o macOS entrar na release pública (decisão Q3).

### R6 — Canal de atualização

`/releases/latest` continua (estável apenas). Publicar a primeira release **estável** assinada é o que liga o updater para todos; documentar no README que pre-releases não chegam pelo app.

## 5. Casos de borda

| Caso | Comportamento |
|---|---|
| Release sem manifesto/sig (todas as antigas) | Sem atualização pelo app; download manual continua |
| Assinatura inválida ou chave diferente | Recusa, mensagem "sem assinatura válida", nada é baixado |
| Manifesto de versão antiga reapresentado | Recusa por `version` ≠ tag ou ≤ atual |
| JSON gigante/malformado | Limite 64 KB antes de verificar; parse só depois da assinatura |
| Instalador trocado no CDN após assinatura | Hash diverge → recusa (já existe) |
| Chave privada perdida | Usuários ficam sem update automático até uma release manual com nova chave; README instrui download manual |
| Chave privada vazada | Release de emergência com nova chave pública assinada pela antiga **e** aviso público; ceiling aceito (sem revogação online) |
| `MONBLOCK_SIGN_CMD` ausente | Build igual a hoje, com aviso; CI continua verde |

## 6. Alternativas

| Opção | Prós | Contras | Decisão |
|---|---|---|---|
| A — Só Authenticode e checar a assinatura do .exe no updater | Uma coisa só | Depende de certificado pago já existir; não cobre macOS; PowerShell para verificar | Complementar, não substitui |
| B — Manifesto Ed25519 com chave offline (esta spec) | Zero dependência; independe de certificado; mesmo padrão do ADR-0019 | Gestão de mais uma chave | **Escolhida** |
| C — electron-updater / Squirrel | Pronto | Dependência grande, muda formato de instalador e fluxo do Inno | Rejeitada (YAGNI) |
| D — Sigstore/cosign | Sem chave longa | Dependência + verificação online complexa no app | Rejeitada |

## 7. Testes (AAA, Vitest)

- `tests/main/updater.test.ts` com par de chaves de teste injetado (parâmetro `publicKey` com default na chave real):
  - manifesto válido → hash do manifesto é usado; `.sha256` e notas ignorados;
  - assinatura adulterada (1 byte) → recusa sem chamar o download;
  - chave errada → recusa;
  - `version` ≠ tag e `version` ≤ atual → recusa;
  - instalador fora do manifesto → recusa;
  - manifesto > 64 KB → recusa.
- `tests/scripts/release-sign.test.ts`: `sign` seguido de verificação com a função do updater (ida e volta).
- CI: passo que roda `sign` com chave efêmera gerada no job e verifica com o updater (prova o formato, nunca a chave real).

## 8. Rollback

- Código: reverter o commit volta ao SHA-256 das notas (nenhum estado persistido muda).
- Releases: os assets novos (manifesto, sig) são aditivos; versões antigas do app os ignoram.
- Assinatura de plataforma: sem `MONBLOCK_SIGN_CMD`/`MONBLOCK_CODESIGN_ID` o build volta a ser o de hoje.

## 9. Decisões do usuário (bloqueiam só R4/R5, não R1–R3)

1. **Certificado Windows:** Azure Artifact Signing (≈US$10/mês; verificar se aceita pessoa física no Brasil), certificado OV de CA com token/HSM em nuvem (≈US$200–500/ano), ou adiar e publicar com aviso do SmartScreen.
2. **macOS na release pública?** Se sim, Apple Developer Program (US$99/ano).
3. Aceitar a chave privada de releases no 1Password (R1).

Observação honesta: desde 2024 nem OV nem EV dão reputação instantânea no SmartScreen; o aviso diminui conforme downloads acumulam. A assinatura elimina "Editor desconhecido" e reduz falso positivo de antivírus.

## 10. Critérios de aceite

- [ ] Updater recusa qualquer release sem manifesto assinado válido (testes acima verdes).
- [ ] Nenhuma dependência nova em `package.json`.
- [ ] Chave privada nunca aparece no repo, no CI ou em logs.
- [ ] Scripts de build assinam quando as variáveis existem e não quebram quando não existem.
- [ ] ADR-0020 registrado; README (Atualização) e CHANGELOG atualizados.
- [ ] Typecheck, testes e shellcheck verdes.
