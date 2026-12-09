# Prontidão para publicação — monBlock 0.12.0

_Data: 2026-12-09 · Base: `origin/dev` @ `590bca8` (= `main` 0.12.0 + README)_

## Estado verificado agora

| Item | Resultado |
|---|---|
| `npm run typecheck` | ✅ |
| `npm test` | ✅ 579/579 (49 arquivos) |
| `npm run build` | ✅ |
| `npm audit --omit=dev` | ✅ 0 vulnerabilidades |
| `npm audit` (dev) | ⚠️ `cross-spawn` crítico, `esbuild`/`vitest` moderados — só toolchain, não vai no pacote |
| Releases no GitHub | `v0.11.0`, `v0.12.0` como **pre-release**, só Windows |
| Bloqueadores B1–B3 do review de 29/11 | ✅ corrigidos na 0.12.0 |

## 🔴 Bloqueia publicar

1. ~~**Documentos legais inconsistentes com o produto.**~~ ✅ Resolvido em 2026-12-09: Política e Termos 2.0, README e tela do app alinhados. Resta: revisão por advogado (adiada pelo autor) e cláusula de concessão de uso explícita na `LICENSE` (hoje a concessão está só nos Termos).
2. **Assinatura de código.**
   - Windows: instalador e `monblockd.exe` sem Authenticode → SmartScreen bloqueia e antivírus tende a marcar (serviço SYSTEM + edição de hosts + políticas = perfil de malware).
   - macOS: build é ad-hoc; sem Developer ID + notarização o Gatekeeper recusa.
3. **Updater sem autenticidade.** SHA-256 vem das notas da mesma release → protege contra download corrompido, não contra release/conta comprometida. Antes de público: assinar (Authenticode verificado no Windows, ou Ed25519 com chave pública embutida, mesmo padrão do ADR-0019).

## 🟡 Testar/confirmar à mão (matriz de release)

Rodar em **máquina limpa** (VM), Windows 10 e 11, conta padrão e conta admin:

- [ ] Instalar → serviço SYSTEM ativo, hosts, políticas, DNS família, Camada 3 (Chrome/Edge/Brave/Dia/Firefox).
- [ ] Parear Ajudante no Telegram; pedido de liberação; código offline; código de emergência (recusa `*`).
- [ ] Afrouxar regra sem Ajudante → recusado. Endurecer → aceito.
- [ ] Matar processo do app / do serviço / reboot → volta e alerta o Ajudante.
- [ ] Upgrade 0.11 → 0.12 → próxima (estado e pareamento preservados).
- [ ] Desinstalação autorizada + cooldown 72 h → máquina limpa (hosts do usuário intacto).
- [ ] Antivírus (Defender ligado) não quarentena nada.
- [ ] Navegadores abertos na instalação (Dia/Firefox exigem reinício — hoje o app **não avisa**).
- [ ] macOS (se for publicar): `.pkg` em máquina sem dev tools, aprovação do perfil, Camada 3.

## 🟢 Melhorar antes ou logo após

- Onboarding no app sobre **conta padrão + senha admin com o Ajudante** (hoje só no README; é a maior lacuna de proteção).
- Aviso "reinicie o navegador X" pós-instalação.
- Electron fuses (`RunAsNode`, `EnableNodeCliInspectArguments` off, `OnlyLoadAppFromAsar`) — sugestão 🟢 do review.
- `npm audit fix` nas devDeps (cross-spawn roda no CI Windows).
- Tag/release estável (não pre-release), `CHANGELOG` com seção da versão, notas com SHA-256 + assinatura.
- Página pública mínima: download, requisitos, limites honestos, contato, links para Termos/Privacidade.
- Plano de suporte/rollback: como despublicar uma release ruim e como o updater reage.

## Ordem sugerida

1. Legal (texto alinhado ao produto real + canal de privacidade) — de preferência com advogado.
2. Certificados (Authenticode; Apple Developer se macOS) e assinatura no pipeline de release.
3. Updater com assinatura.
4. Matriz de testes manuais acima em VM limpa.
5. Onboarding da conta padrão + aviso de navegadores.
6. Release `1.0.0` estável.
