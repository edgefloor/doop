import type { Catalog } from '..'

export const home: Catalog['home'] = {
  extractBrand: 'Extrair kit de marca',
  applyBrand: 'Aplicar kit de marca',
  /* header */
  import: 'Importar',
  newCanvas: 'Novo canvas',
  newShort: 'Novo',
  hidePromptBox: 'Ocultar a caixa de prompt',
  hidePromptBoxTitle: 'Ocultar a caixa de prompt?',
  hidePromptBoxLede:
    'Isso remove a caixa de prompt do seu painel inicial. Você pode ativá-la de novo quando quiser em Configurações → Geral.',

  /* failures and toasts */
  createCanvasFailed: 'Não foi possível criar o canvas',
  startCanvasFailed: 'Não foi possível iniciar o canvas',
  startImportFailed: 'Não foi possível iniciar a importação',
  briefNotQueued: 'O briefing não entrou na fila — tente enviá-lo de novo',
  duplicateFailed: 'Não foi possível duplicar o canvas',
  shareFailed: 'Não foi possível abrir o compartilhamento',
  linkCopied: 'Link do canvas copiado',
  movedTo: 'Movido para {name}',
  movedToFallback: 'o workspace',
  movedToPersonal: 'Movido para Pessoal',

  /* upgrade reasons */
  reasonAddCanvas: 'Adicionar um canvas a um workspace exige um plano Pro.',
  reasonMoveCanvas: 'Mover um canvas para um workspace exige um plano Pro.',
  reasonWorkspaceReady: '"{name}" está pronto — escolha um plano para começar a usá-lo.',

  /* scopes */
  ownedByMe: 'Meus canvases',
  sharedWithMe: 'Compartilhados comigo',
  emptyCanvas: 'Canvas vazio',
  allCanvases: 'Todos os canvases',

  /* a workspace without a plan */
  noPlanTitle: '{name} ainda não tem plano.',
  noPlanAskOwner: 'Peça ao dono para escolher um — até lá, nenhum canvas pode ser adicionado aqui.',
  noPlanChoose: 'Escolha um plano Pro para adicionar canvases e convidar sua equipe.',
  choosePlan: 'Escolher um plano',

  /* list header */
  people: { one: '{count} pessoa', other: '{count} pessoas' },
  teamPlan: 'Plano Pro',
  sharedWorkspace: 'Workspace compartilhado',
  noPlanYet: 'Ainda sem plano',
  sortAria: 'Ordenar: {label}',
  sortUpdated: 'Última edição',
  sortName: 'Nome',
  sortCreated: 'Mais recentes',
  viewAria: 'Visualização',
  gridView: 'Visualização em grade',
  listView: 'Visualização em lista',

  /* list body */
  starters: 'Comece com um design',
  starterHint: 'Escolha um exemplo para abrir uma cópia editável. Não é preciso conectar uma IA.',
  eventSite: 'Site de festival',
  analytics: 'Painel de análise',
  journal: 'Diário de viagem',
  frameFailed: 'O canvas foi criado, mas o design pode não ter carregado.',
  openAnyway: 'Abrir canvas',
  recent: 'Recentes',
  recentHint: 'Abertos recentemente neste dispositivo',
  folderLoadFailure: 'Não foi possível carregar as pastas.',
  folderReadOnly: 'Você só pode visualizar esta pasta. Abra o espaço de trabalho para criar um canvas.',
  checkModel: 'Ainda aguardando as configurações de modelo.',
  connectHint: 'Conecte um modelo para enviar este pedido. Seu rascunho ficará aqui.',
  connectModel: 'Conectar modelo',
  blankName: 'Canvas sem título',
  importedName: 'Design importado',
  nothingHere: 'Nada aqui ainda — tente outro filtro.',
  createNewCanvasAria: 'Criar um novo canvas',
  frames: { one: '{count} frame', other: '{count} frames' },

  /* delete */
  moveToTrash: 'Mover para a lixeira',
  trashed: 'Movido para a lixeira deste navegador',
  restoreCanvas: 'Restaurar',
  deleteForever: 'Excluir permanentemente',
  trashEmpty: 'A lixeira está vazia',
  trashDescription:
    'A lixeira oculta os canvases no painel deste navegador. Os links compartilhados e o acesso de outras pessoas continuam iguais.',
  deleteTitle: 'Excluir “{name}”?',
  deleteFallbackName: 'canvas',
  deleteDescription: 'Isso exclui permanentemente o canvas e tudo o que há nele. Não dá para desfazer.',
  deleteConfirm: 'Excluir canvas',

  /* tile meta */
  claimTitle: 'Este canvas é anterior às contas e fica visível para todos. Reivindique-o para torná-lo seu.',
  claimBadge: 'sem dono — tornar meu',
  sharedByTitle: 'Você foi convidado para colaborar neste canvas',
  sharedBy: 'Compartilhado por {name}',
  edited: 'Editado {time}',
  inWorkspace: 'No workspace {workspace}',

  /* canvas actions */
  actionsFor: 'Ações de {name}',
  share: 'Compartilhar',
  duplicating: 'Duplicando…',
  duplicate: 'Duplicar',
  rename: 'Renomear…',
  renameTitle: 'Renomear canvas',
  canvasNameAria: 'Nome do canvas',
  renaming: 'Salvando…',
  renameFailed: 'Não foi possível renomear o canvas',
  move: 'Mover…',
  moveToWorkspace: 'Mover para um workspace…',

  /* hero */
  greeting: 'O que você quer criar?',
  chipLanding: 'Criar uma landing page',
  chipLandingPrompt: 'Crie uma landing page para ',
  chipAgents: 'Conectar seus agentes',
  chipTemplates: 'Explorar modelos',
  composerPlaceholder: 'Descreva uma tela, um fluxo ou um site inteiro…',
  composerAria: 'Diga ao Orbit o que desenhar',
  attachTitle: 'Importar um design para um novo canvas',
  draftsAria: 'Rascunhos por prompt: {count}',
  drafts: { one: '{count} rascunho', other: '{count} rascunhos' },
  draftsCaption: 'Rascunhos por prompt',
  singleDraftDescription: 'Uma versão do briefing',
  multipleDraftsDescription: '{count} versões, lado a lado, para escolher',
  draftsCustom: 'Personalizado',
  draftsCustomDescription: 'Qualquer número',
  draftsFewer: 'Menos rascunhos',
  draftsMore: 'Mais rascunhos',
  draftsCustomAria: 'Número personalizado de rascunhos',
  send: 'Enviar',

  /* agent allowance */
  meterGeminiCloud: 'Gemini CLI na nuvem',
  meterClaudeLocal: 'Claude Code no seu computador',
  meterCliAgent: '{agent} no seu computador',
  meterChatgpt: 'Orbit no seu ChatGPT',
  meterProviderKey: 'Orbit na sua chave da {provider}',
  meterCustomProvider: 'Orbit em {provider}',
  meterCustomProviderUnnamed: 'Orbit no seu provedor personalizado',
  meterNoFreeTier: 'Conecte um plano em Configurações para usar o Orbit',
  meterUsedUp: 'Tarefas gratuitas do Orbit esgotadas — conecte o ChatGPT para continuar',
  meterUsedUpLine: 'tarefas gratuitas do Orbit esgotadas — conecte o ChatGPT para continuar',
  meterLeft: {
    one: '{left} de {count} tarefa gratuita do Orbit restante',
    other: '{left} de {count} tarefas gratuitas do Orbit restantes',
  },
  wallUsedUpTitle: 'Suas tarefas gratuitas do Orbit acabaram',
  wallConnectTitle: 'Conecte um plano para usar o Orbit',
  wallUsedUpBefore: 'Essas foram por nossa conta. Conecte sua',
  wallUsedUpBold: 'assinatura do ChatGPT',
  wallUsedUpAfter:
    'e o Orbit continua trabalhando exatamente como agora — mesmo canvas, mesmo agente, rodando no seu plano em vez do nosso.',
  wallConnectBefore: 'O Orbit desenha nos seus canvases usando uma assinatura que você já tem. Conecte o',
  wallConnectAfter: 'uma vez e cada tarefa roda no seu plano — nada medido, nenhuma cobrança à parte.',
  wallConnectButton: 'Conectar seu plano',
  wallMcp:
    'Prefere conduzir o canvas você mesmo pelo Claude Code, Codex ou outro cliente MCP? Esse agente desenha conforme você o instrui — as tarefas na fila ficam com o Orbit.',
  wallMcpLink: 'Veja como conectá-lo',

  /* create a workspace */
  workspacesEyebrow: 'Workspaces',
  nameWorkspace: 'Dê um nome ao seu workspace',
  createWorkspaceLede:
    'Um workspace é a casa compartilhada da sua equipe: todos nele podem abrir qualquer canvas que estiver lá dentro. Você pode mover canvases existentes para ele depois.',
  workspaceNameAria: 'Nome do workspace',
  creating: 'Criando…',
  createWorkspace: 'Criar workspace',
  createWorkspaceFailed: 'Não foi possível criar o workspace',

  /* the upgrade wall */
  plansFor: 'Planos para {name}',
  unlock: 'Desbloquear {name}',
  plans: 'Planos',
  upgradeDefaultReason: 'Workspaces compartilhados são a parte paga do Tondo.',
  upgradeLede:
    'Todos em um workspace abrem qualquer canvas dele — sem convites por canvas, sem links para repassar. Os assentos são cobrados conforme as pessoas entram e reembolsados conforme saem.',
  billingOff:
    'A cobrança não está configurada neste servidor, então os workspaces estão incluídos. Nada para comprar — vá criar um.',
  monthly: 'Mensal',
  yearly: 'Anual',
  yearlyPrice: '{perMonth} por assento por mês, cobrado {perYear} por ano',
  monthlyPrice: '{price} por assento, cobrado mensalmente',
  totalPerMonth: '= {total} por mês',
  totalPerYear: '= {total} por ano',
  alreadyOnTeam: ' — já está no Pro; gerencie em Cobrança.',
  countingSeats: 'Contando assentos…',
  stripeNote:
    'Você vai configurar o pagamento no checkout seguro do Stripe. Cancele quando quiser pelo portal de cobrança.',
  askOwnerBefore: 'Peça a',
  askOwnerAfter: 'para escolher um plano — o dono cuida da cobrança.',
  workspaceOwnerFallback: 'o dono do workspace',
  openingStripe: 'Abrindo o Stripe…',
  continueCheckout: 'Continuar para o checkout',
  checkoutFailed: 'Não foi possível iniciar o checkout',
  popular: 'Popular',
  current: 'Atual',
  letsTalk: 'Vamos conversar',
  perSeatMonth: '/ assento / mês',
  billedYearly: 'cobrado {price} por assento ao ano',
  contactUs: 'Fale conosco',

  /* move a canvas */
  moveTitle: 'Mover “{name}”',
  moveLede:
    'Um canvas em um workspace fica aberto para todos nele. Mova-o de volta para Pessoal e só você e as pessoas que você convidou mantêm o acesso.',
  destinationAria: 'Destino',
  personalOption: 'Pessoal — só você e convidados',
  needsPlanSuffix: ' (precisa de um plano)',
  targetNoPlan: '{name} ainda não tem plano — você vai precisar escolher um.',
  moving: 'Movendo…',
  moveCanvas: 'Mover canvas',
  moveFailed: 'Não foi possível mover o canvas',
  deleteFailed: 'Não foi possível excluir o canvas',
}
