import type { Catalog } from '..'

export const connect: Catalog['connect'] = {
  copyPrompt: 'Copiar prompt do Codex',
  promptCopied: 'Prompt copiado. Cole no Codex.',
  contextUnavailable: 'Um alvo ou referência não está disponível. Confira a seleção e tente de novo.',
  privateTask: 'Remova marcação, credenciais e links assinados da tarefa antes de copiar.',
  copyPromptManually: 'Selecione e copie este prompt para o Codex',
  canvasScope: 'Usar este canvas',
  includesDraft: 'Inclui rascunho do Orbit',
  referenceCount: 'Referências · {count}',
  frameScope: 'Quadros selecionados · {count}',
  workflow: 'Como você quer trabalhar?',
  manual: 'Explorar primeiro',
  manualHint: 'Comece com um canvas em branco. Conecte um agente pela barra lateral quando quiser.',
  codexRemote:
    'Entre na sua conta do Codex. Adicione um servidor MCP remoto chamado “tondo” com esta URL e autorize o acesso a esta organização.',
  codexTerminal: 'Configurar pela CLI do Codex',
  firstPrompt: 'Primeira mensagem',
  listCanvases: 'Use o Tondo para listar meus canvases sem alterar nada.',
  usage:
    'Sua assinatura do Whop cobre o Tondo. Você paga ao provedor de IA pelo uso dos modelos. Configure o Orbit separadamente em Configurações.',
  invitation: 'Você recebeu um convite para {name}',
  viewInvites: 'Ver convites',
  retryAccess: 'Não foi possível atualizar o acesso. Nova tentativa em breve.',
  privateWork: 'Cada membro é dono dos próprios canvases privados. Combine a transferência antes de remover alguém.',
  removeMember:
    'Remover {name}? Essa pessoa perderá o acesso à organização. Os canvases privados não serão transferidos para você.',
  openTondo: 'Abrir Tondo',

  blurbClaudeCode: 'Conecte pelo seu terminal',
  blurbClaude: 'Adicione o Tondo ao Claude',
  blurbChatgpt: 'Conecte pelo navegador',
  blurbCodex: 'Curso · Codex CLI e desktop',
  blurbVibe: 'Vibe CLI e Vibe Desktop',
  blurbCursor: 'Adicione o Tondo ao Cursor',
  otherClientName: 'Outro cliente MCP',
  headlessName: 'Agente headless ou servidor',
  blurbHeadless: 'n8n, Mastra, CI e scripts, com uma chave de agente',
  blurbOtherClient: 'Use uma conexão manual',

  chooseTitle: 'Escolha seu agente',
  chooseLede:
    'Todas as aulas usam o Codex com um modelo da OpenAI. Para obter resultados semelhantes, use o modelo e as configurações da aula ou escolha outro cliente MCP compatível.',

  pointAtTitle: 'Aponte-o para este canvas',
  pointAtWithPrompt: 'Cole isto como sua primeira mensagem. Todo o resto de que o agente precisa vem do servidor.',
  pointAtNoPrompt:
    'Abra um canvas e peça ao agente para trabalhar nele. Todo o resto de que ele precisa vem do servidor.',
  approveSignInTitle: 'Aprove o login',

  claudeCodeLede: 'Três passos, cerca de um minuto. Depois o Claude Code desenha neste canvas em seu nome.',
  claudeCodeAddTitle: 'Adicione o Tondo como servidor MCP',
  claudeCodeAddBefore: 'Execute isto uma vez em qualquer terminal. Isso registra o servidor ',
  claudeCodeAddAfter: ' para todos os projetos.',
  claudeCodeSignInTitle: 'Entre pelo Claude Code',
  claudeCodeSignInBefore: 'No Claude Code, digite ',
  claudeCodeSignInPick: ', escolha ',
  claudeCodeSignInThen: ' e depois ',
  claudeCodeSignInAfter: '. Uma aba do navegador se abre para você aprovar a conexão.',

  claudeDesktopLede: 'Adicione o Tondo pelo app desktop, confirme no Claude e comecem a desenhar juntos.',
  claudeDesktopAddTitle: 'Adicione o Tondo ao Claude Desktop',
  claudeDesktopAddBody:
    'Clique em Adicionar ao Claude no app desktop do Tondo e confirme a instalação no Claude. O endereço do seu servidor Tondo já vem preenchido.',
  claudeDesktopConnectTitle: 'Conecte sua conta Tondo',
  claudeDesktopConnectBody: 'Ative a extensão no Claude. Entre no Tondo no navegador que se abrir e aprove a conexão.',
  claudeDesktopPointWithPrompt:
    'Inicie um novo chat no Claude, ative o Tondo no menu de ferramentas e envie isto como sua primeira mensagem.',
  claudeDesktopPointNoPrompt:
    'Inicie um novo chat no Claude, ative o Tondo no menu de ferramentas e diga em qual canvas ele deve trabalhar.',

  claudePublicLede: 'O conector online do Claude precisa de um servidor HTTPS acessível publicamente.',
  claudeLocalTitle: 'Use a conexão desktop para este servidor',
  claudeLocalBody:
    'Este endereço do Tondo é local ou usa HTTP. Escolha App desktop acima para conectar pelo seu computador, ou abra o Tondo no endereço HTTPS público dele.',

  claudeWebLede: 'Adicione o Tondo à sua conta Claude, aprove a conexão e comece a desenhar. Sem download.',
  claudeWebAddTitle: 'Adicione o Tondo ao Claude',
  claudeWebAddBody:
    'Abra o Claude com o nome e o endereço do servidor do Tondo já preenchidos. Revise os detalhes e adicione o conector.',
  addToClaude: 'Adicionar ao Claude',
  claudeWebApproveBody: 'Clique em Connect no novo conector. Uma aba do navegador se abre para você aprovar a conexão.',
  claudeWebPointWithPrompt:
    'Em um novo chat, ative o Tondo no menu de ferramentas e envie isto como sua primeira mensagem.',
  claudeWebPointNoPrompt:
    'Em um novo chat, ative o Tondo no menu de ferramentas e diga em qual canvas ele deve trabalhar.',

  chatgptPublicLede:
    'O ChatGPT precisa de um endereço HTTPS público ou de um túnel seguro para acessar este servidor Tondo.',
  chatgptReachTitle: 'Torne seu servidor Tondo acessível',
  chatgptReachBody:
    'O ChatGPT não consegue acessar este endereço diretamente. Abra o endereço HTTPS público do seu Tondo e inicie esta conexão por lá, ou configure um OpenAI Secure MCP Tunnel para este servidor.',
  chatgptGuide: 'Ver guia de configuração do ChatGPT',

  chatgptLede: 'Sem download. Abra o ChatGPT, cole o endereço do servidor abaixo e aprove a conexão com o Tondo.',
  chatgptOpenTitle: 'Abra os plugins do ChatGPT',
  chatgptOpenBefore: 'Clique no botão ',
  chatgptOpenMiddle: ' na página Plugins e depois em ',
  chatgptOpenAfter: '. Sua conta ou workspace precisa permitir servidores personalizados.',
  chatgptOpenButton: 'Abrir configuração do ChatGPT',
  chatgptAddTitle: 'Adicione o Tondo e entre',
  chatgptAddBefore: 'Dê o nome ',
  chatgptAddDescribe: ', descreva-o como um canvas de design e cole isto como URL do servidor MCP. Escolha ',
  chatgptAddReview: ', revise as permissões e selecione ',
  chatgptAddAfter: '. Entre no Tondo quando solicitado e instale o plugin criado.',
  chatgptPointWithPrompt:
    'Inicie um novo chat, digite @ e selecione Tondo, depois envie isto como sua primeira mensagem.',
  chatgptPointNoPrompt:
    'Inicie um novo chat, digite @ e selecione Tondo, depois diga em qual canvas ele deve trabalhar.',

  codexLede: 'Conecte o Tondo ao Codex, entre e comece a criar.',
  codexAddTitle: 'Adicione o Tondo ao Codex',
  codexAddBody: 'Funciona com a CLI do Codex e com a aba Codex no app ChatGPT para desktop.',
  codexSignInTitle: 'Entre pelo Codex',
  codexSignInBody:
    'Abra um novo chat no Codex. Se o Tondo pedir autenticação, entre pelas configurações de MCP dele. No Codex CLI, execute o comando abaixo e aprove a conexão no navegador.',

  vibeLede: 'Conecte o Tondo ao Vibe, entre e comece a criar.',
  vibeAddTitle: 'Adicione o Tondo ao Vibe',
  vibeAddBody: 'A CLI do Vibe e o Vibe Desktop compartilham a configuração do MCP.',
  vibeSignInTitle: 'Entre pelo Vibe',
  vibeSignInBody:
    'Adicionar o servidor abre o navegador para você aprovar a conexão. Em uma sessão do Vibe, execute o comando abaixo se o Tondo pedir para entrar novamente.',

  cursorLede: 'Adicione o Tondo ao Cursor, entre e comecem a desenhar juntos.',
  cursorAddTitle: 'Adicione o Tondo ao Cursor',
  cursorAddBody: 'Abra o Cursor e revise a conexão com o servidor. Nenhum arquivo para baixar.',
  cursorApproveBody:
    'Ative o servidor Tondo no Cursor e conclua o login pelo navegador. Depois disso, seu agente pode trabalhar nos canvases a que você tem acesso.',
  cursorPointWithPrompt: 'Abra o chat do Agent e envie isto como sua primeira mensagem.',
  cursorPointNoPrompt: 'Abra o chat do Agent e diga em qual canvas ele deve trabalhar.',

  mcpLede: 'O Tondo é um servidor MCP streamable-HTTP com OAuth. Qualquer cliente com esse suporte pode desenhar aqui.',
  mcpConfigTitle: 'Adicione este servidor à configuração MCP do seu cliente',
  mcpConfigBefore: 'Windsurf, Zed, Cline e VS Code leem um arquivo JSON como este. Cole nele a entrada ',
  mcpConfigAfter: '.',
  mcpApproveBody:
    'Na primeira vez que seu cliente se conectar, uma aba do navegador se abre para autorizá-lo. Depois o agente trabalha em seu nome, e as edições dele são atribuídas a você.',

  connectAgentTitle: 'Conectar {name}',
  claudeMethodAria: 'Forma de conexão do Claude',
  desktopApp: 'App desktop',
  connectOnline: 'Conectar online',
  connectionHelp: 'Ajuda com a conexão',
  helpBefore:
    'Se o Claude pedir para você entrar primeiro, volte aqui e clique em Adicionar ao Claude de novo. Você também pode usar ',
  helpAfter: ' no Claude com este endereço:',
  mcpMethodAria: 'Como o cliente faz login',
  mcpBrowser: 'Login pelo navegador',
  mcpAgentKey: 'Chave de agente (headless)',
  agentKeyLede:
    'Para agentes que rodam sem uma pessoa no navegador. A chave age em seu nome, nos canvases a que você tem acesso.',
  agentKeyCreateTitle: 'Crie uma chave de agente',
  agentKeyCreateBody:
    'Dê a ela o nome do agente que vai usá-la. Copie a chave quando ela aparecer: ela só é mostrada uma vez, e você pode revogá-la lá a qualquer momento.',
  agentKeyOpen: 'Abrir chaves de desenvolvedor',
  agentKeySendTitle: 'Envie-a em cada requisição',
  agentKeySendBody:
    'Adicione o servidor com sua chave como cabeçalho bearer, substituindo dpk_… por ela. O nó MCP Client do n8n, o MCPClient do Mastra e a maioria dos SDKs MCP aceitam cabeçalhos assim.',
  done: 'Concluído',

  arrived: '{name} chegou — funcionou',
  listening: 'aguardando {name}…',
  yourAgent: 'seu agente',

  codexSetupTitle: 'Abra o servidor Tondo correspondente',
  codexSetupBody:
    'Este link de configuração é de outro servidor Tondo ou está incompleto. Abra o Connect AI no app desktop desse servidor, ou use a configuração manual do Codex no navegador.',
  vibeSetupTitle: 'Abra o servidor Tondo correspondente',
  vibeSetupBody:
    'Este link de configuração é de outro servidor Tondo ou está incompleto. Abra o Connect AI no app desktop desse servidor, ou use a configuração manual do Vibe no navegador.',
  backToTondo: 'Voltar ao Tondo',
}
