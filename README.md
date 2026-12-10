<div align="center">

<img src="docs/assets/logo.png" alt="Logo do monBlock (CCAT)" width="128" height="128">

# monBlock

**Bloqueador de sites com prestação de contas para Windows e macOS**

[![CI Pipeline](https://github.com/mat-dgruber/monBlock/actions/workflows/ci.yml/badge.svg)](https://github.com/mat-dgruber/monBlock/actions/workflows/ci.yml)
[![Versão](https://img.shields.io/badge/Versão-0.13.0-green.svg)](https://github.com/mat-dgruber/monBlock/releases/tag/v0.13.0)
[![Windows](https://img.shields.io/badge/Windows-10%2022H2%20%7C%2011%20(x64)-0078D4.svg?logo=windows&logoColor=white)](#-instalação-no-windows)
[![macOS](https://img.shields.io/badge/macOS-13%2B%20(Universal)-000000.svg?logo=apple&logoColor=white)](#-instalação-no-macos)
[![Linux](https://img.shields.io/badge/Linux-experimental-lightgrey.svg?logo=linux&logoColor=white)](#-linux-experimental)

<p align="center">
  Feito para interromper impulsos (pornografia, apostas, redes sociais) sem depender só da força de vontade.<br>
  <b>Catraca</b> (bloquear é livre, desbloquear exige o Ajudante) · <b>3 camadas de bloqueio</b> · <b>Ajudante pelo Telegram</b> · <b>Serviço de sistema</b>
</p>

</div>

---

## 📑 Sumário

- [O que é o monBlock](#-o-que-é-o-monblock)
- [Antes de instalar: checklist](#-antes-de-instalar-checklist)
- [Instalação no Windows](#-instalação-no-windows)
- [Instalação no macOS](#-instalação-no-macos)
- [Linux (experimental)](#-linux-experimental)
- [Primeiros passos no app](#-primeiros-passos-no-app)
- [Uso no dia a dia](#-uso-no-dia-a-dia)
- [Guia do Ajudante (Telegram)](#-guia-do-ajudante-telegram)
- [Trocar de Ajudante](#trocar-de-ajudante)
- [Como pedir um desbloqueio](#-como-pedir-um-desbloqueio)
- [Categorias](#-categorias)
- [O que o monBlock protege (e o que não protege)](#-o-que-o-monblock-protege-e-o-que-não-protege)
- [Atualização](#-atualização)
- [Desinstalação](#-desinstalação)
- [Resolução de problemas](#-resolução-de-problemas)
- [Privacidade](#-privacidade)
- [Licença](#-licença)
- [Como funciona por dentro](#-como-funciona-por-dentro)
- [Guia do desenvolvedor](#-guia-do-desenvolvedor)
- [Governança e ADRs](#-governança-e-adrs)

---

## 🎯 O que é o monBlock

A maioria dos bloqueadores falha no momento de impulso: dá para desligar a extensão, fechar o app, mudar o relógio ou desinstalar. O monBlock parte de outra premissa:

1. **Bloquear é instantâneo; desbloquear é deliberado.** Qualquer bloqueio novo vale na hora. Afrouxar uma regra exige o **Ajudante** (uma pessoa de confiança), um código de emergência ou uma espera de 72 horas.
2. **O bloqueio não mora no app.** Ele roda num **serviço do sistema** (`monblockd`), como SYSTEM no Windows e como root no macOS. Fechar o app, matar o processo ou apagar a pasta do usuário não desliga nada.
3. **O Ajudante fica sabendo.** Pedidos de desbloqueio, adulteração de arquivos, serviço parado e a espera de 72 h para desinstalar geram aviso no Telegram do Ajudante.

> [!IMPORTANT]
> **Versão 0.13.0 (estável), para Windows e macOS.** Os instaladores ainda não têm assinatura Authenticode nem Developer ID da Apple: o SmartScreen e o Gatekeeper avisam na primeira abertura (veja como seguir nas seções de instalação). As atualizações pelo app são verificadas por manifesto assinado (ADR-0020).

---

## ✅ Antes de instalar: checklist

O monBlock é forte contra impulsos, mas **uma conta de administrador consegue desligar qualquer software do próprio computador**. Para a proteção valer de verdade:

- [ ] **Use uma conta padrão (sem administrador) no dia a dia.** Crie ou mantenha uma conta administradora separada e entregue a senha dela ao Ajudante. Sem isso, quem é administrador pode parar o serviço e editar o hosts.
- [ ] **Escolha o Ajudante:** alguém de confiança, com Telegram, disposto a responder pedidos.
- [ ] **Feche os navegadores antes de instalar.** Dia e Firefox só aplicam a política nova depois de reiniciar.
- [ ] **Tenha 10 minutos** para o primeiro uso: criar o bot do Telegram e parear o Ajudante.

---

## 🪟 Instalação no Windows

### Requisitos

- Windows 10 22H2 (build 19045) ou Windows 11, 64 bits.
- Permissão de administrador **só durante a instalação** (UAC).
- Navegadores com política aplicada: Chrome, Edge, Brave, Chromium, Vivaldi, Dia, Arc e Firefox.

### Passo a passo

1. **Baixe** `monBlock-Setup-0.13.0.exe` na [página da release](https://github.com/mat-dgruber/monBlock/releases/tag/v0.13.0).
2. **Confira o SHA-256** no PowerShell (o valor esperado está na página da release e no arquivo `.sha256`):
   ```powershell
   (Get-FileHash .\monBlock-Setup-0.13.0.exe -Algorithm SHA256).Hash
   ```
3. **Feche os navegadores.**
4. **Execute o instalador.** O SmartScreen avisa porque o arquivo não é assinado: clique em **Mais informações** e depois em **Executar assim mesmo**. Aceite o UAC.
5. Ao terminar, o app abre minimizado na **bandeja** (perto do relógio). Continue em [Primeiros passos no app](#-primeiros-passos-no-app).

Se o serviço de proteção não instalar, o instalador mostra o erro e termina com código 3. Rode-o de novo; se repetir, veja [Resolução de problemas](#-resolução-de-problemas).

### O que o instalador configura sozinho

| Item | Onde | Para quê |
| :-- | :-- | :-- |
| Serviço `monblockd` (SYSTEM) | `C:\Program Files\monBlock` | Aplica e vigia o bloqueio; inicia com o Windows e reinicia se cair |
| Pasta de dados | `C:\ProgramData\monBlock` | Estado cifrado, logs e backup do hosts. Só SYSTEM e Administradores acessam; se uma pasta com dono estranho já existir, ela vai para quarentena |
| Hosts | `C:\Windows\System32\drivers\etc\hosts` | Camada 1: domínios das categorias apontam para `0.0.0.0` |
| Políticas dos navegadores | `HKLM\SOFTWARE\Policies\...` | Camada 2: lista de bloqueio, anônimo desligado, DNS família da Cloudflare (com a categoria Adulto) |
| Tarefa `\monBlock\App` | Agendador de Tarefas | Abre o app no logon e o reabre a cada 5 min se for fechado (a Camada 3 roda no app) |
| Atalhos | Menu Iniciar e Inicializar | Abrir o app |

Não há entrada em "Aplicativos instalados": a remoção só acontece pela [desinstalação autorizada](#-desinstalação).

---

## 🍎 Instalação no macOS

### Requisitos

- macOS 13 (Ventura) ou mais novo; Apple Silicon ou Intel (binário universal).
- Senha de administrador durante a instalação.

### De onde vêm os pacotes

Baixe da [página da release](https://github.com/mat-dgruber/monBlock/releases/latest) o `monblockd.pkg` (o serviço) e o `monBlock-app.zip` (o app), e confira os SHA-256 publicados. Alternativas:

- **Artefatos do CI:** na aba [Actions](https://github.com/mat-dgruber/monBlock/actions), abra a última execução verde da `main` e baixe `monblockd-pkg` (o serviço) e `monBlock-app` (o app).
- **Compilar:** veja o [Guia do desenvolvedor](#-guia-do-desenvolvedor) (`npm run build:pkg` e `npm run build:app`).

> **Sem Developer ID por enquanto.** O `.pkg` e o app não são notarizados pela Apple, então o Gatekeeper recusa na primeira abertura. Abra uma vez, depois vá em **Ajustes do Sistema → Privacidade e Segurança** e clique em **Abrir Mesmo Assim**. Confira antes o SHA-256 publicado na release.

### Passo a passo

1. **Instale o serviço:** dê dois cliques em `monblockd.pkg` e siga o instalador (pede a senha de administrador). Ele registra `/Library/LaunchDaemons/com.ccat.monblockd.plist`.
2. **Aprove o perfil dos navegadores:** o instalador abre **Ajustes do Sistema > Geral > Gerenciamento de Dispositivos**. Abra o perfil **monBlock Browser Policies**, clique em **Instalar** e confirme. Esse passo é manual no macOS; sem ele, a Camada 2 não vale. Enquanto o perfil não estiver aprovado, a barra de menus mostra `!`.
3. **Instale o app:** mova `monBlock.app` para `/Applications` e abra.
4. **Permita a Automação:** na primeira execução o macOS pergunta se o monBlock pode controlar os navegadores. Clique em **Permitir**. Isso habilita a Camada 3 (leitura da aba ativa e redirecionamento).
5. Continue em [Primeiros passos no app](#-primeiros-passos-no-app).

No macOS, a Camada 3 vale para o usuário que está na tela (console).

---

## 🐧 Linux (experimental)

Há código e um pacote `.deb` (Debian/Ubuntu, amd64) com o daemon como serviço systemd (`ADR-0014`), mas **sem release nem teste real**. Para experimentar:

```bash
npm ci && npm run build
sh scripts/build-linux-pkg.sh   # gera build/monblockd.deb
sudo apt install ./build/monblockd.deb
```

O app (interface) não tem pacote Linux, e "reinstalar serviço" no app não se aplica.

---

## 🚀 Primeiros passos no app

Abra o app pela bandeja (Windows) ou pela barra de menus (macOS). Na primeira vez aparece o assistente **Primeiros passos**, em 4 etapas.

### 1. Propósito

Explica a catraca: **adicionar bloqueios é livre**; **remover exige o Ajudante**, um código de emergência ou a espera de 72 h.

### 2. Primeira proteção

A categoria **Conteúdo Adulto** já vem ativa e não pode ser desligada sem o Ajudante. Ative outras se quiser (Apostas, Proxies e VPNs, etc.). Dá para acrescentar mais depois.

### 3. Conectar o Ajudante pelo Telegram

O monBlock usa **um bot do Telegram seu**, criado em 1 minuto:

1. No Telegram, abra o **@BotFather** e envie `/newbot`.
2. Escolha um nome e um usuário para o bot (terminando em `bot`).
3. Copie o **token** que o BotFather enviar, cole no campo **Token do bot** e clique em **Conectar bot**.
4. Digite o nome do Ajudante e clique em **Gerar link de convite**.
5. Envie o link ao Ajudante (WhatsApp, e-mail, etc.). Ao abrir o link no Telegram, o Ajudante fica vinculado sozinho.
   - Alternativa: o Ajudante envia `/start` ao bot, vê o Chat ID e você usa **Prefiro informar o Chat ID**.
6. O bot pede ao Ajudante uma **senha mestra**, definida no próprio chat com `/senha <senha>`. **Você não vê essa senha**, e o bot tenta apagar a mensagem logo depois. Ela precisa ter de 8 caracteres a 128 bytes, com maiúscula, minúscula, número e símbolo (`!@#$%&*`), sem sequências óbvias nem o nome do Ajudante.

O token do bot fica cifrado no serviço e nunca aparece de novo no app.

### 4. Chaves de emergência

Ao concluir o pareamento, o bot envia ao Ajudante **5 códigos de emergência** (`REC-…`). Eles **não** ficam neste computador. Cada um é de uso único e libera um site por 1 hora, mesmo sem internet. Confirme que entendeu e clique em **Concluir**.

---

## 🧭 Uso no dia a dia

### Telas do app

| Tela | O que faz |
| :-- | :-- |
| **Primeiros passos** | O assistente acima; pode ser reaberto pelo menu |
| **Categorias** | Ativa categorias prontas. Ativar é na hora; desativar pede o Ajudante |
| **Sites e palavras** | Bloqueia domínios (ex.: `cassino.com`) e palavras-chave (ex.: `tigrinho`). Tem um teste de endereço para ver se algo seria bloqueado |
| **Ajudante e recuperação** | Estado do pareamento, código de emergência e espera de 72 h |

Há 5 temas (Capycro marfim, Capycro escuro, Escuro, Claro e Alto contraste) no seletor do topo.

### Menu da bandeja / barra de menus

- **Bloquear site ou palavra-chave…**
- **Solicitar desbloqueio ao Ajudante…**
- **Inserir código de liberação…**
- **Abrir painel principal**
- **Sair do monBlock (a proteção continua ativa)**: fecha só a interface; o serviço segue bloqueando.

O cabeçalho do menu mostra o estado: *Proteção ativa*, *Pausa temporária (mm:ss)*, *Espera de 72h (hh:mm:ss)* ou *Proteção não verificada* (o app não fala com o serviço). No Windows, se o vigia de abas parar, aparece **Camada 3 desligada** (sites e políticas seguem bloqueados).

### Quando um site é bloqueado

- **Camada 1 ou 2:** o navegador não abre o site ou mostra a página de bloqueio do monBlock.
- **Camada 3:** a aba é trocada pela página de bloqueio (na mesma aba no Chrome, Edge e Brave no Windows; em aba nova nos demais).

A página de bloqueio tem uma respiração guiada e o botão para **pedir liberação ao Ajudante**.

---

## 🤝 Guia do Ajudante (Telegram)

> Esta seção é para a pessoa de confiança. Pode enviar o link dela direto.

### O que você recebe

- **Pedidos de desbloqueio**, com o site, o motivo e a regra que bloqueou. Botões: **Liberar 15 min**, **Liberar 1 hora**, **Liberar Permanente** (com confirmação) e **Negar Pedido**.
- **Alertas:**
  - arquivos de bloqueio alterados e restaurados;
  - arquivos de estado alterados por fora;
  - serviço parado (com o horário e se o computador estava ligado);
  - início da espera de 72 h para desinstalar ou para trocar de Ajudante sem você, com lembrete a cada 24 h, e o aviso se a espera for cancelada;
  - desinstalação concluída.
- **Os 5 códigos de emergência** (`REC-…`), uma única vez no pareamento. Guarde-os fora do celular da pessoa.

### Comandos do bot

| Comando | Efeito |
| :-- | :-- |
| `/status` | Estado da proteção, categorias, domínios, palavras e liberações ativas |
| `/bloquear <site ou palavra>` | Acrescenta um bloqueio na hora |
| `/liberar <site> [15m\|60m]` | Libera um site temporariamente (padrão 15 min) |
| `/revogar <site>` | Cancela uma liberação ativa |
| `/sair` | Deixar de ser o Ajudante (confirme com `/sair confirmar` em até 10 min). As regras da pessoa continuam travadas |
| `/ajuda` | Lista os comandos |
| `/senha <senha>` | Só no pareamento: define a senha mestra |

### Boas práticas

- Sua **senha mestra** autoriza afrouxar regras e desinstalar. Não a compartilhe.
- Se você também guarda a senha do administrador do computador, a proteção fica muito mais forte.
- Um alerta de "serviço parado com o computador ligado" ou de "arquivos alterados" merece uma conversa.

---

## 🔓 Como pedir um desbloqueio

Do mais comum ao último recurso:

1. **Pedido ao Ajudante (com internet).** Na página de bloqueio ou em **Solicitar desbloqueio ao Ajudante…**, escreva o motivo e escolha 15 min ou 1 hora. O Ajudante decide pelo Telegram e a liberação vale na hora.
2. **Código de liberação offline** (`UNLOCK-15M-…`, `UNLOCK-60M-…`, `UNLOCK-PERMANENT-…`). O serviço já valida esses códigos (cada um vale uma vez, para o site do pedido), mas **nesta versão o app ainda não gera o desafio** que o Ajudante precisa para criá-los. Sem internet, use o código de emergência.
3. **Código de emergência (`REC-…`).** Peça um ao Ajudante. Em **Ajudante e recuperação > Usar um código de recuperação**, informe o site e o código: libera aquele site por 1 hora, uma vez.
4. **Espera para desinstalar (72 horas).** Em **Ajudante e recuperação > Iniciar espera para desinstalar**, confirme os 3 passos e digite a frase pedida. Nada é liberado na hora, e o Ajudante é avisado. Ao fim das 72 h, só a desinstalação fica liberada sem a senha do Ajudante. Você pode cancelar a espera a qualquer momento; o Ajudante não pode.

### Trocar de Ajudante

Em **Ajudante e recuperação > Trocar Ajudante**:

- **Com o Ajudante atual:** clique em **Trocar agora**. O Ajudante atual digita a senha dele e você convida o novo; a troca é imediata.
- **Sem o Ajudante atual:** clique em **Iniciar espera de troca** e passe pelo mesmo ritual. Ele é avisado agora e a cada 24 h. Ao fim das 72 h, use **Parear novo Ajudante**. A desinstalação continua bloqueada.
- O Ajudante anterior recebe um aviso de que deixou de ser o Ajudante, e os códigos de emergência dele param de valer.
- Se o Ajudante enviar `/sair` ao bot, o app avisa e pede um novo pareamento. As regras continuam travadas até lá.

O menu **Inserir código de liberação…** abre a tela **Ajudante e recuperação**.

Liberações nunca valem para "tudo": sempre para um site específico e por tempo limitado (exceto a permanente, que exige confirmação do Ajudante). Ao colocar o computador para dormir, as liberações temporárias são revogadas.

---

## 📂 Categorias

As listas ficam em `src/domain/lists/*.txt` (a ordem é a prioridade; fontes em [`NOTICE`](NOTICE)). Limites: o perfil dos navegadores leva os 900 primeiros domínios de cada categoria; o hosts, até 25 mil; o vigia de abas, a lista completa.

| ID | Categoria | Padrão | Alvo | Domínios | Palavras |
| :-: | :-- | :-: | :-- | --: | --: |
| `adult` | Conteúdo adulto e pornografia | 🔒 Sempre ativa | Inclui DNS família da Cloudflare nos navegadores e SafeSearch do Google | 6.452 | 290 |
| `gambling` | Apostas e cassinos (bets) | Opcional | Apostas esportivas, roletas, slots | 408 | 113 |
| `games` | Jogos online | Opcional | Portais de jogos casuais | 184 | 27 |
| `proxy` | Proxies, VPNs e bypass | Opcional | Ferramentas para contornar bloqueios | 116 | 26 |
| `dating` | Relacionamento | Opcional | Apps e sites de encontros | 82 | 27 |
| `social` | Redes sociais | Opcional | Instagram, TikTok, X e afins | 105 | 0 |
| `video` | Streaming e vídeos | Opcional | Consumo passivo prolongado | 103 | 0 |
| `forums` | Fóruns e comunidades mistas | Opcional | Fóruns anônimos e agregadores | 60 | 0 |
| `shopping` | Compras por impulso | Opcional | Marketplaces | 238 | 6 |
| `news` | Notícias sensacionalistas | Opcional | Clickbait e doomscrolling | 224 | 4 |
| `search_unsafe` | Buscadores sem SafeSearch | Opcional | Buscadores sem filtro familiar | 25 | 0 |

As palavras-chave casam só como **palavra inteira**, com exceções para contextos comuns (ex.: "seg a sex", "food porn"), para evitar falso positivo.

---

## 🧱 O que o monBlock protege (e o que não protege)

**Protege contra:**

- fechar o app, matar o processo ou apagar a pasta do usuário;
- editar o hosts ou as políticas (o serviço restaura em até 1 minuto e avisa o Ajudante);
- mudar o relógio para vencer uma liberação ou a espera de 72 h;
- abas anônimas, DNS-over-HTTPS próprio do navegador e sites adultos fora das listas (DNS família);
- um processo comum se passando pelo serviço no Windows (canal cifrado e autenticado entre app e serviço).

**Não protege contra:**

- **uma conta de administrador** decidida a desligar tudo (veja o [checklist](#-antes-de-instalar-checklist));
- navegadores fora da lista (portáteis, Tor, Opera): o hosts e o DNS família ainda valem para os que usam o DNS do sistema; o Tor não usa;
- outro dispositivo (celular, outro computador) ou VPN do sistema configurada por um administrador.

---

## 🔄 Atualização

- **Windows:** baixe o instalador novo e execute por cima (UAC). Regras, pareamento e códigos são mantidos.
- **macOS:** instale o `monblockd.pkg` novo por cima e substitua o `monBlock.app`.
- O app verifica atualizações ao abrir e só oferece uma versão nova se a release trouxer um **manifesto assinado** pela chave do autor (Ed25519, ADR-0020); o SHA-256 do download vem desse manifesto. Releases sem manifesto e pré-releases não são oferecidas.

---

## 🗑️ Desinstalação

A remoção é deliberadamente difícil: arrastar para o Lixo ou procurar em "Aplicativos instalados" não funciona.

### Fluxo autorizado

O serviço só se remove com o comando `UNINSTALL_AUTHORIZED`, aceito com uma destas provas:

- a senha mestra do Ajudante;
- um código `UNLOCK-PERMANENT-…` do Ajudante;
- a espera de 72 horas concluída.

Ao aceitar, o serviço:

- tira do hosts só o bloco do monBlock (o que você acrescentou fica);
- remove as políticas dos navegadores;
- avisa o Ajudante;
- dispara o desinstalador: no Windows, uma tarefa SYSTEM; no macOS, o `uninstall.sh`.

Se algo falhar no meio, a proteção é reaplicada e a desinstalação pode ser tentada de novo. No Windows, se o computador desligar no meio, ela continua no próximo boot.

> [!WARNING]
> **Nesta versão o botão "Desinstalação autorizada" do app ainda está desligado.** Até ele ser ligado, a remoção é feita por um **administrador** com os comandos abaixo. Por isso a senha do administrador deve ficar com o Ajudante.

### Remoção por um administrador

**Windows** (PowerShell como administrador):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:ProgramFiles\monBlock\uninstall.ps1"
```

O log fica em `C:\ProgramData\monBlock-uninstall.log`.

**macOS:**

```bash
sudo sh /Library/PrivilegedHelperTools/com.ccat.monblockd/uninstall.sh
```

---

## 🩺 Resolução de problemas

### O app mostra "Proteção não verificada" (ou `?` na barra de menus)

O app não está conseguindo falar com o serviço.

- **Windows:** confira o serviço:
  ```powershell
  Get-Service monblockd
  ```
  Se não estiver `Running`, use **Reinstalar serviço** no app (pede UAC) ou rode o instalador de novo. Os logs ficam em `C:\ProgramData\monBlock\logs` (só administradores leem).
- **macOS:** reinicie o serviço:
  ```bash
  sudo launchctl kickstart -k system/com.ccat.monblockd
  ```
  Ou use **Reinstalar serviço** no app (abre o `.pkg` embutido).

### Um site bloqueado ainda abre no navegador

- Feche o navegador por completo e abra de novo; **Dia e Firefox só leem a política nova depois de reiniciar**.
- **Windows:** abra `chrome://policy` (ou `edge://policy`, `brave://policy`) e confira se `URLBlocklist` aparece.
- **macOS:** confira se o perfil **monBlock Browser Policies** está em **Ajustes do Sistema > Geral > Gerenciamento de Dispositivos**.
- Subdomínios (`de.site.com`) são cobertos pela política e pelo vigia, não pelo hosts.

### Palavras-chave não trocam a aba

- **Windows:** o app precisa estar aberto (a tarefa `\monBlock\App` o reabre em até 5 min). Se a bandeja mostrar **Camada 3 desligada**, o Windows bloqueou o PowerShell que o monBlock usa (AppLocker ou modo restrito). O app tenta de novo depois de 5, 15 e 60 minutos.
- **macOS:** confira **Ajustes do Sistema > Privacidade e Segurança > Automação** e permita o monBlock para cada navegador.

### O SmartScreen bloqueou o instalador

O instalador ainda não é assinado. Confira o SHA-256 e use **Mais informações > Executar assim mesmo**.

### O Windows demora para desligar ou fazer logoff

A partir da 0.12.0, o app sai sozinho no fim da sessão. Se acontecer, atualize.

---

## 🔒 Privacidade

O monBlock não tem servidor próprio, analytics nem telemetria. Fora do computador, os dados vão só para:

| Para onde | O quê | Quando |
|---|---|---|
| **Telegram** (seu bot) | Endereço e título da página, motivo, regra e código de desafio; alertas de proteção; códigos de emergência (só ao Ajudante) | Quando você pede desbloqueio, nos alertas e no pareamento |
| **Cloudflare** (DNS família) | Nomes dos sites acessados nos navegadores suportados e o seu IP | Sempre que a categoria Adulto está ligada (padrão) |
| **GitHub** | Versão instalada e o seu IP | Ao abrir o app (verificação de atualização) |

- O vigia de abas lê o título e a URL da aba ativa **só em memória**: nada disso vai para log, e só sai do computador num pedido de desbloqueio.
- O token do bot e as credenciais ficam cifrados (AES-256-GCM) na pasta do serviço. O app mostra o chat do Ajudante mascarado.
- A desinstalação não apaga o que já foi enviado a esses serviços.
- Documentos: [Política de privacidade](docs/legal/privacy-policy.md) · [Termos de uso](docs/legal/terms-of-use.md) · Contato: matheus.gruber123@gmail.com.

---

## 📜 Licença

O monBlock é **gratuito** e **proprietário**: o código fica público para consulta, mas não é de código aberto. Você pode instalar e usar nos seus computadores conforme os [Termos de uso](docs/legal/terms-of-use.md); copiar, modificar ou redistribuir não é permitido. Veja [LICENSE](LICENSE).

---

## 🏛️ Como funciona por dentro

O app é só interface e não tem privilégio. O serviço `monblockd` guarda o estado, o relógio confiável e a imposição (`ADR-0001`, `ADR-0007`).

```mermaid
flowchart TD
    subgraph Usuario["Usuário (sem privilégio)"]
        UI["App monBlock (Electron)<br/>Camada 3: vigia de abas"]
    end
    subgraph Sistema["Serviço do sistema (SYSTEM no Windows, root no macOS)"]
        D["monblockd"]
        S["3 cofres cifrados com HMAC<br/>(cura automática 2 de 3)"]
        C["Relógio confiável"]
        B["Página de bloqueio<br/>127.0.0.1:49152"]
        D --> S
        D --> C
        D --> B
    end
    UI <-->|"Windows: pipe com canal X25519 + Ed25519 + AES-GCM<br/>macOS: socket UNIX root:monblock 0750"| D
    D --> L1["Camada 1: hosts"]
    D --> L2["Camada 2: políticas dos navegadores + DNS família"]
    D <-->|HTTPS| T["Bot do Telegram do Ajudante"]
```

| Camada | Como bloqueia | Onde |
| :-- | :-- | :-- |
| **1. Hosts** | Domínios (e `www.`) apontam para `0.0.0.0`; conferido e restaurado a cada 60 s | Serviço |
| **2. Políticas** | `URLBlocklist`, anônimo desligado, DoH travado na Cloudflare for Families com a categoria Adulto | Serviço (registro no Windows, perfil `.mobileconfig` no macOS) |
| **3. Vigia de abas** | Lê a aba ativa (UI Automation no Windows, Apple Events no macOS) e troca pela página de bloqueio | App |

Outros mecanismos:

- **Catraca (`ADR-0003`):** a entrada é validada e normalizada antes de comparar com o estado; nada é afrouxado sem prova.
- **Cofres (`ADR-0004`, `ADR-0006`):** se o disco ou o antivírus travar os cofres, o serviço entra em somente-leitura com o último estado bom, sem sobrescrever nada.
- **Relógio confiável (`ADR-0007`):** ancorado no relógio monotônico e no `Date` do Telegram; mudar o relógio não vence prazos.
- **Watchdog:** a cada 60 s reaplica as regras, detecta adulteração e inatividade e avisa o Ajudante.

Especificação completa: [`docs/architecture/ARCHITECTURE_SPEC.md`](docs/architecture/ARCHITECTURE_SPEC.md).

---

## 🛠️ Guia do desenvolvedor

### Pré-requisitos

- Node.js 22 ou mais novo e npm 10+.
- **Windows:** PowerShell 5.1+ e [Inno Setup 6](https://jrsoftware.org/isinfo.php) (para o instalador).
- **macOS:** Xcode Command Line Tools (`xcode-select --install`).

```bash
git clone https://github.com/mat-dgruber/monBlock.git
cd monBlock
npm ci
```

### Comandos

| Comando | O que faz |
| :-- | :-- |
| `npm run typecheck` | Checagem de tipos (TypeScript) |
| `npm test` | Suíte completa (Vitest) |
| `npm run test:unit` | Testes de domínio e enforcers |
| `npm run test:integration` | Testes do servidor da página de bloqueio |
| `npm run build` | Compila para `dist/` |
| `npm run electron` | Compila e abre o app em modo de desenvolvimento |
| `npm run build:daemon:win` | Windows: daemon como Node SEA |
| `npm run build:setup:win` | Windows: app + daemon + instalador Inno (`build\windows-setup\monBlock-Setup-<versão>.exe`) |
| `npm run build:daemon` | macOS: daemon universal (arm64 + x86_64) |
| `npm run build:pkg` | macOS: `build/monblockd.pkg` |
| `npm run build:app` | macOS: `build/monBlock.app` com o `.pkg` embutido |

No macOS, para assinar com Developer ID, defina antes do build:

```bash
export MONBLOCK_CODESIGN_ID="Developer ID Application: Seu Nome (TEAMID)"
export MONBLOCK_INSTALLER_ID="Developer ID Installer: Seu Nome (TEAMID)"
```

Sem elas, os scripts usam assinatura ad-hoc. Com `MONBLOCK_NOTARY_PROFILE` (perfil do `xcrun notarytool store-credentials`), `.pkg` e `.app` também são notarizados e grampeados.

No Windows, para Authenticode, defina o comando do provedor com `$f` no lugar do arquivo:

```powershell
$env:MONBLOCK_SIGN_CMD = 'signtool sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /sha1 <thumbprint> $f'
```

### Publicar uma release (ADR-0020)

1. Atualize `package.json`, `VERSION` e `CHANGELOG.md`; gere os instaladores (`npm run build:setup:win`, `npm run build:pkg`).
2. Assine o manifesto com a chave do 1Password (ela nunca vai para o GitHub):

```bash
MONBLOCK_RELEASE_KEY="$(op document get 'monBlock release key')" node scripts/release-sign.mjs sign 0.13.0 build/windows-setup/monBlock-Setup-0.13.0.exe build/monblockd.pkg
```

3. Crie a release **estável** `v0.13.0` e anexe os instaladores, os `.sha256`, `monBlock-0.13.0.manifest.json` e o `.sig`. Sem os dois últimos, o app não oferece a atualização.
4. Inclua nas notas um bloco `SHA-256` com as linhas dos `.sha256` (`<hash>  <arquivo>`). O app da 0.12.0 ainda lê o hash das notas; sem isso, quem estiver nela não recebe a atualização. Pode sair quando ninguém mais estiver na 0.12.0.

A chave pública fica em `src/main/release-key.ts`; ela foi gerada uma vez com `node scripts/release-sign.mjs keygen` (privada direto para o 1Password).

### Testes de ponta a ponta

- **Windows:** `tests/e2e/windows/run.ps1` instala o pacote como SYSTEM. Cobre:
  - pasta de dados pré-criada (quarentena);
  - canal cifrado, impostor no pipe e pipe sequestrado;
  - desinstalação e conferência do hosts e das políticas.
- **macOS:** o CI instala o `.pkg` e roda o E2E como root.

O CI (`.github/workflows/ci.yml`) roda os testes Node, o smoke e o E2E do Windows e o E2E do macOS em todo PR.

### Fluxo de contribuição

- Branches a partir de `dev`; PR para `dev`, e de `dev` para `main` nas releases.
- Commits no padrão Conventional Commits; versões em [SemVer](https://semver.org/lang/pt-BR/) com [`CHANGELOG.md`](CHANGELOG.md).
- Diretrizes de engenharia para agentes e pessoas: [`AGENTS.md`](AGENTS.md).

---

## 📜 Governança e ADRs

As decisões de arquitetura ficam em [`docs/adrs/`](docs/adrs/README.md):

| ADR | Decisão |
| :-- | :-- |
| [0001](docs/adrs/0001-arquitetura-split-privilegiada-daemon-monblockd.md) | App sem privilégio e daemon privilegiado |
| [0002](docs/adrs/0002-bloqueio-web-em-3-camadas-hosts-policies-watcher.md) | Bloqueio em 3 camadas |
| [0003](docs/adrs/0003-catraca-unidirecional-append-only-e-aprovacao-ajudante.md) | Catraca e aprovação do Ajudante |
| [0004](docs/adrs/0004-pareamento-duravel-tripla-persistencia-e-recuperacao-3-niveis.md) | Tripla persistência e recuperação em 3 níveis |
| [0005](docs/adrs/0005-pareamento-telegram-custodia-exclusiva-codigos-emergencia.md) | Pareamento pelo Telegram e custódia dos códigos |
| [0006](docs/adrs/0006-chave-por-instalacao-e-cofres-cifrados-aes-gcm.md) | Chave por instalação e cofres AES-256-GCM |
| [0007](docs/adrs/0007-daemon-root-pkg-ipc-relogio-confiavel.md) | Daemon root, IPC, relógio confiável e tombstone |
| [0008](docs/adrs/0008-adocao-ddd-pragmatico-use-cases-unit-of-work.md) | DDD pragmático |
| [0009](docs/adrs/0009-listas-de-categorias-em-dados-versionados-com-camadas-por-prioridade.md) | Listas de categorias versionadas |
| [0010](docs/adrs/0010-telegram-broker-unico-cofre-do-token.md) | Telegram com broker único e cofre do token |
| [0011](docs/adrs/0011-resiliencia-sessao-aqua-launchagent-e-comandos-remotos-telegram.md) | Sessão Aqua, LaunchAgent e comandos remotos |
| [0012](docs/adrs/0012-criterios-senha-forte-e-integridade-sha256-atualizacoes.md) | Senha forte e SHA-256 nas atualizações |
| [0013](docs/adrs/0013-fundacao-arquitetural-multiplataforma-linux-windows.md) | Base multiplataforma |
| [0014](docs/adrs/0014-politicas-corporativas-e-imposicao-no-linux.md) | Imposição no Linux |
| [0015](docs/adrs/0015-politicas-corporativas-e-imposicao-no-windows.md) | Imposição no Windows |
| [0016](docs/adrs/0016-servico-ipc-e-correcoes-do-suporte-windows.md) | Serviço e IPC no Windows |
| [0017](docs/adrs/0017-dns-familia-cloudflare-nos-navegadores.md) | DNS família da Cloudflare nos navegadores |
| [0018](docs/adrs/0018-camada3-windows-url-por-uia-e-mesma-aba.md) | Camada 3 no Windows: URL por UI Automation e mesma aba |
| [0019](docs/adrs/0019-canal-autenticado-app-daemon.md) | Canal autenticado e cifrado entre app e daemon |
| [0020](docs/adrs/0020-assinatura-de-releases-e-updater-autenticado.md) | Manifesto de release assinado e updater autenticado |

---

<div align="center">
  <sub>Construído com foco em integridade, privacidade e resiliência.</sub>
</div>
