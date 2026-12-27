import type { Catalog } from '..'

export const connections: Catalog['connections'] = {
  title: 'Conexões de IA',
  subtitle: 'Dê acesso ao Tondo a clientes de IA, escolha um modelo para o Orbit ou crie uma chave de desenvolvedor.',
  clients: 'Clientes MCP',
  keys: 'Chaves',
  orbitDescription:
    'O Orbit é o assistente integrado do Tondo. Escolha o provedor e o modelo que ele usa. Os clientes MCP entram separadamente.',
  recommended: 'Recomendado',
  otherClients: 'Outros clientes MCP',
  skip: 'Pular por enquanto',
  selectedOrg: 'Organização selecionada · {name}',
  orgPolicy: 'Ao trocar de organização, cada cliente ou chave continua vinculado à organização autorizada.',
  chooseOrg: 'Escolher organização',
  codexIntro: 'Use sua conta do Codex. Seu provedor de IA cobra pelo uso do modelo.',
  addRemote:
    'No Codex, adicione um servidor MCP remoto chamado “tondo” com esta URL. Só copiar a URL não concede acesso.',
  installOptions: 'Configurar no aplicativo ou terminal',
  approve:
    'Abra uma nova conversa no Codex e entre no Tondo pelas configurações de MCP. Confira as permissões no navegador antes de aprovar.',
  approveOrg: 'Entre no Tondo pelas configurações de MCP do Codex. Só aprove o acesso se o navegador mostrar “{name}”.',
  tryPrompt: 'Cole esta mensagem no Codex e verifique aqui quando ele usou o Tondo pela última vez.',
  checkAccess: 'Verificar acesso',
  accessTitle: 'Acesso dos clientes',
  permissions:
    'Os clientes agem em seu nome. Eles podem ler, criar, editar e excluir designs de acordo com suas permissões.',
  authorized: 'Autorizado',
  unused: 'Conectado {connected} · Sem uso registrado',
  scopes: 'Escopos OAuth',
  noScopes: 'Nenhum informado',
  organization: 'Organização · {name}',
  unbound: 'Não foi possível identificar uma única organização ativa. Reconecte para conceder acesso.',
  reconnectAria: 'Reconectar {name}',
  reconnectTitle: 'Reconectar “{name}”?',
  reconnectConfirm: 'Desconectar e configurar de novo',
  reconnectBody: 'O cliente perderá o acesso imediatamente. Entre de novo pelo cliente para aprovar uma nova conexão.',
  reconnectOrg: 'A organização selecionada é “{name}”. Confira a organização antes de aprovar a nova conexão.',
  keysDescription:
    'Use uma chave para scripts ou serviços que não podem entrar pelo navegador. Cada chave permite ler, criar, editar e excluir designs de acordo com suas permissões.',
  unboundKey: 'Nenhuma organização ativa vinculada. Crie uma chave para conceder acesso.',
}
