# Política de Privacidade — monBlock

<!-- Base: spec docs/ai/specs/2026-11-09-revisao-documentos-legais-design.md (v2). Revisão por advogado: NÃO realizada (decisão do autor em 2026-12-09). -->

_Versão 2.0 · Referente ao monBlock 0.12.0 · Última atualização: 9 de dezembro de 2026_

---

## 1. Quem somos e como falar conosco

O monBlock é um aplicativo de autocontrole digital do projeto **CCAT (Compromisso Compartilhado com Ajuda de Terceiros)**, criado por **Matheus Diniz Gruber de Oliveira**, pessoa física. CCAT é o nome do projeto, não uma empresa registrada.

- **Responsável pelo tratamento de dados (controlador):** Matheus Diniz Gruber de Oliveira, pessoa física, que também atende como encarregado (contato de privacidade).
- **Canal de privacidade:** matheus.gruber123@gmail.com

Use esse canal para dúvidas sobre esta Política e para exercer os direitos descritos na seção 8.

---

## 2. Resumo

- O monBlock funciona no seu computador. **O projeto não tem servidores próprios**, não usa analytics, telemetria nem relatórios de falha.
- A avaliação das páginas que você visita é feita **localmente**. A URL e o título das abas não são enviados a ninguém só por você navegar.
- Alguns dados **saem do seu computador** em situações específicas, para três serviços de terceiros:
  1. **Telegram**, quando você e o seu Ajudante usam o pareamento, pedidos de liberação, alertas e comandos;
  2. **Cloudflare**, para o DNS família dos navegadores, enquanto a categoria Adulto estiver ligada;
  3. **GitHub**, para verificar e baixar atualizações.
- Esses serviços tratam os dados conforme as políticas deles. O monBlock não consegue apagar o que já foi enviado a eles.

---

## 3. Dados tratados no seu computador

| Dado | Para quê | Onde fica (Windows) | Onde fica (macOS) | Proteção |
| :-- | :-- | :-- | :-- | :-- |
| Regras de bloqueio (categorias, sites, palavras-chave, liberações temporárias) | Aplicar o bloqueio | `%ProgramData%\monBlock\` | `/Library/Application Support/monBlock/`, `/var/db/monblock/`, `/var/run/monblock/` | Cofres cifrados (AES-256-GCM), acesso restrito ao sistema/administradores |
| Credenciais do Ajudante (hash da senha, chave de verificação) e token do bot do Telegram | Autorizar mudanças e falar com o Telegram | `%ProgramData%\monBlock\` | Pastas de sistema do monBlock | Cofres cifrados; a senha não é guardada em texto |
| Códigos de emergência | Recuperação sem o Ajudante | Só o **hash** dos códigos | Só o **hash** dos códigos | Os códigos em si ficam apenas com o Ajudante |
| Pedidos de liberação em andamento | Acompanhar a resposta do Ajudante | `%ProgramData%\monBlock\` | Pastas de sistema do monBlock | Pedidos concluídos expiram em menos de 24 horas |
| URL e título da aba ativa | Verificar se a página deve ser bloqueada | Só em memória | Só em memória | Não gravados em disco nem em log |
| Registros técnicos (logs) | Diagnosticar falhas | `%ProgramData%\monBlock\logs\` (rotação: até 5 arquivos de 1 MB) | `/var/log/monblockd.log` e `/tmp/monblock-watcher.log` (sem rotação própria) | Acesso restrito no Windows; no macOS, conforme as permissões do sistema |
| Instalador baixado pela atualização | Instalar a nova versão | Pasta temporária do sistema | Pasta temporária do sistema | Verificado por SHA-256 antes de abrir |

**Retenção.** Não existe um prazo geral de exclusão para as regras e credenciais: elas ficam enquanto o monBlock estiver instalado. O instalador baixado por uma atualização bem-sucedida **permanece na pasta temporária** até o sistema ou você apagá-lo. Os logs do macOS seguem as regras de limpeza do próprio sistema, e não confirmamos um prazo.

**Alterações no sistema.** Para proteger você, o monBlock altera o arquivo `hosts`, as políticas dos navegadores suportados e, com a categoria Adulto, a configuração de DNS desses navegadores. Essas alterações são desfeitas na desinstalação autorizada.

---

## 4. Dados enviados a terceiros

### 4.1 Telegram (Telegram Bot API, `api.telegram.org`)

Só acontece depois que você configura um bot do Telegram e pareia um Ajudante. O monBlock fala direto com o Telegram, sem servidor intermediário do projeto, mas **o Telegram recebe e guarda essas mensagens**.

| Situação | O que é enviado ao chat do Ajudante |
| :-- | :-- |
| Convite de pareamento | Nome do Ajudante e, se informado, o nome do computador |
| Kit de emergência | 5 códigos de recuperação de uso único, em texto |
| Pedido de liberação | Domínio, **endereço completo da página**, título da aba (até 120 caracteres, com e-mails ocultados), regra que bloqueou, motivo que você digitou (até 500 caracteres), tempo pedido e código de desafio |
| Alertas de proteção | Períodos em que o monBlock ficou inativo, se o serviço foi parado, alterações indevidas nas regras ou nos cofres, início da espera de 72 horas para desinstalar e lembretes a cada 24 horas |
| Comandos do Ajudante (`/status`, `/bloquear`, `/liberar`, `/revogar`) | Sites e estado das regras pedidos pelo Ajudante |

Para receber as respostas do Ajudante, o monBlock consulta o Telegram periodicamente usando o token do bot.

Esta versão **não envia capturas de tela** ao Telegram.

O Telegram é um serviço de terceiro, que pode processar dados fora do Brasil. Política do provedor: <https://telegram.org/privacy>. O bot usado é **seu**, criado por você no @BotFather; o projeto monBlock não opera nem tem acesso a ele.

### 4.2 Cloudflare (DNS família)

Enquanto a categoria **Adulto** estiver ligada (ela vem ligada de fábrica), o monBlock configura os navegadores Chrome, Edge, Brave, Chromium, Vivaldi, Dia, Arc e Firefox para usar o **Cloudflare for Families** (`family.cloudflare-dns.com`) como DNS seguro.

- **O que isso significa:** os **nomes dos sites** que esses navegadores acessam e o **seu endereço IP** são enviados à Cloudflare para resolver os endereços e filtrar conteúdo adulto. O monBlock também ativa a Pesquisa Segura do Google.
- **Quem trata os dados:** a Cloudflare, conforme a política dela. O monBlock não recebe esses dados. Políticas do provedor: <https://www.cloudflare.com/privacypolicy/> e <https://developers.cloudflare.com/1.1.1.1/privacy/public-dns-resolver/>.
- **Como desligar:** desligando a categoria Adulto, o que exige a autorização do Ajudante.
- A Cloudflare pode processar dados fora do Brasil.

### 4.3 GitHub (atualizações)

- **Ao abrir o aplicativo**, o monBlock consulta a API pública do GitHub (`api.github.com/repos/mat-dgruber/monBlock/releases/latest`) para saber se há uma versão nova. A requisição informa a versão instalada (`User-Agent: monBlock/<versão>`) e, como qualquer acesso à internet, revela o seu endereço IP ao GitHub. Política do provedor: <https://docs.github.com/pt/site-policy/privacy-policies/github-general-privacy-statement>.
- **O download só acontece se você pedir.** O monBlock baixa o instalador da sua plataforma (`.exe` no Windows, `.pkg` no macOS) e confere o SHA-256 publicado na release. Se o SHA-256 faltar ou não bater, o download é recusado e o instalador não é aberto.
- O SHA-256 **verifica a integridade do arquivo**: detecta download corrompido ou incompleto. Como ele vem da mesma release do instalador, **não é uma assinatura** e não prova sozinho a origem do arquivo.

---

## 5. Bases legais

| Tratamento | Base legal (LGPD, art. 7º) |
| :-- | :-- |
| Regras, bloqueio, Camada 3, DNS família e cofres locais | Execução do serviço que você pediu ao instalar (inciso V) |
| Telegram: seus pedidos e alertas ao Ajudante | Execução do serviço que você configurou (inciso V) |
| Telegram: nome e chat do Ajudante | Consentimento do Ajudante, dado ao aceitar o convite (inciso I) |
| Verificação de atualizações e logs técnicos | Legítimo interesse em manter o software seguro e funcionando (inciso IX) |

O monBlock é distribuído para o Brasil. O GDPR europeu só se aplica se houver oferta dirigida a pessoas na União Europeia, o que não é o caso hoje.

---

## 6. Segurança

- Regras e credenciais ficam em cofres cifrados, com chave por instalação, acessíveis apenas ao serviço do monBlock e a administradores.
- No Windows, o aplicativo só conversa com o serviço por um canal autenticado e cifrado.
- A senha do Ajudante não é guardada em texto, e as tentativas de senha são limitadas.

Nenhum sistema é invulnerável. **Um administrador do computador pode desligar o monBlock e ler os arquivos locais.** Por isso recomendamos usar uma conta padrão (sem administrador) no dia a dia.

---

## 7. Desinstalação e exclusão

- A **desinstalação autorizada** (com o Ajudante ou após a espera de 72 horas) remove os arquivos e serviços do monBlock nos caminhos listados na seção 3 e desfaz as alterações no `hosts`, nas políticas e no DNS dos navegadores. O conteúdo que você mesmo acrescentou ao `hosts` é preservado.
- Ela **não garante** a remoção de backups do sistema, de cópias feitas por outros programas, de instaladores deixados na pasta temporária nem de logs fora desses caminhos.
- **Dados enviados a terceiros não são apagados** pela desinstalação. As mensagens já entregues continuam no Telegram do Ajudante e nos servidores do Telegram. Para removê-las, o Ajudante pode apagar a conversa no próprio Telegram. Os dados recebidos pela Cloudflare e pelo GitHub seguem as políticas desses provedores.

---

## 8. Seus direitos

Você pode, nos termos da Lei Geral de Proteção de Dados (Lei nº 13.709/2018):

- confirmar se tratamos dados seus e acessá-los;
- corrigir dados incompletos ou errados;
- pedir anonimização, bloqueio ou eliminação de dados desnecessários;
- pedir informação sobre com quem compartilhamos dados;
- revogar consentimento, quando ele for a base do tratamento;
- reclamar à Autoridade Nacional de Proteção de Dados (ANPD).

Como os dados ficam no seu computador, muitas dessas ações você faz direto no aplicativo ou pela desinstalação. Para o resto, use o canal da seção 1. Sobre os dados guardados pelo Telegram, pela Cloudflare ou pelo GitHub, fale também com esses provedores.

---

## 9. Crianças e adolescentes

O monBlock é feito para **adultos**. Ele **não é** uma solução de controle parental pronta, homologada ou auditada.

Se um adulto responsável instalar o monBlock no computador de um menor:

- ele deve configurar o aplicativo diretamente no computador, e não há gestão remota;
- o menor deve receber uma explicação adequada à idade sobre o que é bloqueado e sobre o que é enviado ao Ajudante;
- o Ajudante deve ser um adulto responsável;
- os pedidos de liberação enviam ao Telegram do Ajudante o endereço e o título das páginas (seção 4.1).

Os requisitos específicos do art. 14 da LGPD e do Estatuto da Criança e do Adolescente ainda não foram avaliados para esse uso.

---

## 10. Mudanças nesta Política

Mudanças relevantes serão publicadas com nova data e versão, e avisadas nas notas da versão no GitHub Releases (<https://github.com/mat-dgruber/monBlock/releases>). A versão vigente fica sempre em <https://github.com/mat-dgruber/monBlock/blob/main/docs/legal/privacy-policy.md>. Quando a lei exigir, pediremos o seu consentimento de novo.
