# Termos de Uso — monBlock

<!-- Base: spec docs/ai/specs/2026-11-09-revisao-documentos-legais-design.md (v2). Revisão por advogado: NÃO realizada (decisão do autor em 2026-12-09). -->

_Versão 2.0 · Referente ao monBlock 0.12.0 · Última atualização: 9 de dezembro de 2026_

Estes Termos explicam como o **monBlock** funciona, o que ele faz no seu computador e os limites dele. Leia antes de instalar. Ao instalar e usar o monBlock, você declara que entendeu estas condições.

---

## 1. Quem oferece o monBlock

O monBlock é um software do projeto **CCAT (Compromisso Compartilhado com Ajuda de Terceiros)**, criado e mantido por **Matheus Diniz Gruber de Oliveira**, pessoa física. CCAT não é uma empresa registrada.

- **Contato:** matheus.gruber123@gmail.com
- **Licença:** o monBlock é **software proprietário**. Todos os direitos são reservados ao autor, conforme o arquivo `LICENSE`. O código-fonte fica visível no GitHub para consulta, mas **não é de código aberto**. Estes Termos concedem a você uma licença pessoal, gratuita e não exclusiva para instalar e usar o monBlock, baixado da página oficial de releases, nos seus computadores. Copiar, modificar, redistribuir ou fazer engenharia reversa não é permitido, exceto quando a lei autorizar.
- **Preço:** o monBlock é **gratuito**. Não há cobrança, assinatura nem compra dentro do app. Se um dia houver versão paga, isso será avisado antes e não afetará as versões gratuitas já instaladas.

---

## 2. Para que serve

O monBlock ajuda você a **cumprir um compromisso pessoal** de evitar sites e conteúdos indesejados, como pornografia, apostas e redes sociais. Ele faz isso com a ajuda de uma pessoa de confiança, o **Ajudante**.

- **Uso consciente.** O monBlock deve ser instalado por quem usa o computador, ou com o conhecimento dessa pessoa. **É proibido usá-lo para vigiar alguém em segredo** ou sem o consentimento dela.
- **Público adulto.** O monBlock é feito para adultos e **não é** uma solução de controle parental pronta, homologada ou auditada. Se um adulto responsável instalar o monBlock no computador de um menor, deve seguir a seção 9 da Política de Privacidade.
- **Não é tratamento.** O monBlock é uma ferramenta de software. Ele **não substitui** acompanhamento médico, psicológico ou terapêutico, nem serviços de emergência.

---

## 3. O que o monBlock faz no seu computador

Para que a proteção funcione mesmo contra impulsos, o monBlock faz mudanças profundas no sistema. **Você autoriza estas mudanças ao instalá-lo:**

1. **Instala um serviço com privilégio máximo:** SYSTEM no Windows, root no macOS. O serviço começa com o computador e volta sozinho se for interrompido.
2. **Altera o arquivo `hosts`** para bloquear sites.
3. **Aplica políticas** nos navegadores Chrome, Edge, Brave, Chromium, Vivaldi, Dia, Arc e Firefox. Entre elas: listas de bloqueio, bloqueio da navegação anônima e, com a categoria Adulto, **DNS seguro travado na Cloudflare for Families** e Pesquisa Segura do Google.
4. **Observa a aba ativa** dos navegadores suportados (endereço e título) para mostrar a página de bloqueio. Essa verificação é feita no seu computador. No Windows, o monBlock pode trocar a página bloqueada pela página de bloqueio na própria aba.
5. **No Windows, reabre o aplicativo** quando você entra no computador e a cada 5 minutos.
6. **Verifica atualizações** no GitHub ao abrir. A instalação de uma versão nova depende de você.

Os detalhes sobre dados estão na **Política de Privacidade**.

---

## 4. A catraca e o Ajudante

1. **Endurecer é livre, afrouxar exige o Ajudante.** Você pode ligar categorias e acrescentar sites ou palavras quando quiser. Para desligar ou liberar algo, é preciso autorização do Ajudante: pela senha dele, por uma resposta dele no Telegram ou por um código que ele fornece.
2. **Códigos de emergência.** No pareamento, o Ajudante recebe 5 códigos de uso único. Guardá-los é responsabilidade dele. Os códigos não liberam "tudo de uma vez": cada um vale para o que foi pedido.
3. **Desinstalação.** O monBlock só é removido pelo fluxo autorizado: com o Ajudante ou depois de uma **espera de 72 horas**. Durante a espera, o Ajudante é avisado e recebe lembretes.
4. **Sem acesso remoto do autor.** O autor do monBlock não tem como desligar a proteção, recuperar senhas ou liberar sites no seu computador. Se você e o Ajudante perderem a senha e os códigos, o caminho é a espera de 72 horas.
5. **O Ajudante é escolha sua.** Ele é uma pessoa da sua confiança, não um representante do monBlock. O autor não responde pelas decisões do Ajudante.

---

## 5. Limites da proteção

O monBlock reduz o acesso a conteúdo indesejado, mas **não consegue impedir tudo**:

- **Um administrador do computador pode desligar o monBlock** (parar o serviço, apagar as políticas, editar o `hosts`). Para a proteção valer de verdade, use uma **conta padrão** no dia a dia e deixe a senha da conta administradora com o Ajudante.
- Navegadores fora da lista (portáteis, Tor, Opera e outros), VPNs, outros dispositivos e aplicativos que não são navegadores podem não ser bloqueados.
- Listas de bloqueio e palavras-chave podem deixar passar sites, ou bloquear por engano páginas legítimas.
- Navegadores já abertos durante a instalação podem precisar ser reiniciados para aplicar as políticas, especialmente o Dia e o Firefox.
- O monBlock tenta não bloquear serviços essenciais, como bancos e órgãos públicos. Ainda assim, **revise os sites que você acrescentar à mão**.

---

## 6. Garantias e responsabilidade

1. O monBlock é oferecido com o funcionamento descrito nestes Termos e na documentação. **Não há promessa** de funcionamento sem interrupções ou de proteção absoluta contra contornos técnicos.
2. Bloqueios involuntários podem acontecer. A liberação depende do Ajudante ou da espera de 72 horas (seção 4). Não use o monBlock como única via de acesso a algo urgente.
3. **Nada nestes Termos afasta direitos que a lei não permite afastar**, incluindo os previstos no Código de Defesa do Consumidor, quando aplicável.
---

## 7. Atualizações do software

O monBlock pode receber atualizações de segurança, correções e mudanças nas listas de bloqueio. O download e a instalação de uma versão nova dependem de você. Antes de abrir o instalador baixado, o monBlock verifica a integridade do arquivo por SHA-256.

---

## 8. Mudanças nestes Termos

Mudanças relevantes terão nova data e versão, e serão avisadas nas notas da versão no GitHub Releases (<https://github.com/mat-dgruber/monBlock/releases>) antes de entrarem em vigor. A versão vigente fica sempre em <https://github.com/mat-dgruber/monBlock/blob/main/docs/legal/terms-of-use.md>. Quando a lei exigir, pediremos o seu aceite de novo. Uma mudança nunca reduz direitos que a lei garante a você.

---

## 9. Lei aplicável

Estes Termos seguem as leis brasileiras, em especial o Marco Civil da Internet (Lei nº 12.965/2014), a Lei Geral de Proteção de Dados (Lei nº 13.709/2018) e, quando aplicável, o Código de Defesa do Consumidor (Lei nº 8.078/1990). Fica eleito o foro do domicílio do usuário para resolver qualquer questão sobre estes Termos.
