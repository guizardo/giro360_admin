'use client';
import { useEffect, useState, useCallback } from 'react';
import { api, getUsuario, type Empresa, type TunnelPorta, type TunnelHealth, type Usuario, type SecurityAlert, type Release, type PerfilProvisionamento, type TesteTunnel } from '@/lib/api';
import { crypt } from '@/lib/crypt';
import CodigoInstalacaoModal from './CodigoInstalacao';

// Formata progressivamente os dígitos do CNPJ como 00.000.000/0000-00 —
// só para exibição; o estado continua guardando somente dígitos.
function gerarSenhaAleatoria(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%&*';
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => chars[b % chars.length]).join('');
}

// Compara versoes numericas "1.1.1.28" parte a parte (string compararia "1.1.1.9" > "1.1.1.28").
function compararVersao(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

// Situacao do agendamento de autoatualizacao do CloudflaredService de uma
// empresa -- null quando nao ha nada pendente (sem alvo ou ja na versao alvo).
function statusAgendaServico(e: Empresa) {
  return statusAgenda(e.cloudflared_versao, e.cloudflared_versao_alvo, e.cloudflared_tentativas_falhas,
    e.cloudflared_janela_inicio, e.cloudflared_janela_fim);
}

function statusAgendaGiro(e: Empresa) {
  return statusAgenda(e.monitor_giro_versao, e.monitor_giro_versao_alvo, e.monitor_giro_tentativas_falhas,
    e.monitor_giro_janela_inicio, e.monitor_giro_janela_fim);
}

function statusAgenda(versao: string | null | undefined, alvo: string | null | undefined,
  falhasRaw: number | null | undefined, ini: string | null | undefined, fim: string | null | undefined,
): { texto: string; cor: string; titulo: string } | null {
  if (!alvo || versao === alvo) return null;
  const falhas = falhasRaw ?? 0;
  const janela = `${(ini || '').slice(0, 5)}–${(fim || '').slice(0, 5)}`;
  if (falhas >= 3)
    return { texto: `v${alvo} pausada (3 falhas)`, cor: 'text-red-600',
      titulo: 'Autoatualização pausada após 3 falhas — veja o log do cliente e reagende para tentar de novo' };
  if (falhas > 0)
    return { texto: `→ v${alvo} · ${falhas}/3 falhas`, cor: 'text-amber-600',
      titulo: `Agendado para a janela diária ${janela}; a última tentativa falhou` };
  return { texto: `→ v${alvo} agendado ${janela}`, cor: 'text-violet-600',
    titulo: `Autoatualização agendada na janela diária ${janela}` };
}

function formatarCNPJ(digitsRaw: string): string {
  const d = digitsRaw.replace(/\D/g, '').slice(0, 14);
  const p1 = d.slice(0, 2), p2 = d.slice(2, 5), p3 = d.slice(5, 8), p4 = d.slice(8, 12), p5 = d.slice(12, 14);
  let out = p1;
  if (p2) out += '.' + p2;
  if (p3) out += '.' + p3;
  if (p4) out += '/' + p4;
  if (p5) out += '-' + p5;
  return out;
}

const STATUS_COR: Record<string, { dot: string; text: string; label: string }> = {
  healthy:      { dot: 'bg-green-500',  text: 'text-green-700',  label: 'Online'       },
  inactive:     { dot: 'bg-gray-400',   text: 'text-gray-500',   label: 'Inativo'      },
  degraded:     { dot: 'bg-yellow-500', text: 'text-yellow-700', label: 'Degradado'    },
  down:         { dot: 'bg-red-500',    text: 'text-red-700',    label: 'Offline'      },
  desconhecido: { dot: 'bg-gray-300',   text: 'text-gray-400',   label: 'Desconhecido' },
  erro:         { dot: 'bg-red-400',    text: 'text-red-500',    label: 'Erro CF'      },
};

type Modal = null | 'empresa' | 'portas' | 'nova-porta' | 'instalar' | 'setup-token' | 'credenciais' | 'ini-padrao' | 'excluir-empresa' | 'agendar-atualizacao' | 'agendar-servico' | 'agendar-giro' | 'perfil-provisionamento' | 'codigo-instalacao';

export default function EmpresasPage() {
  const [usuario, setUsuario]         = useState<Usuario | null>(null);
  const [empresas, setEmpresas]       = useState<Empresa[]>([]);
  const [loading, setLoading]         = useState(true);
  const [erro, setErro]               = useState('');
  const [modal, setModal]             = useState<Modal>(null);
  const [empresaSel, setEmpresaSel]   = useState<Empresa | null>(null);
  const [editando, setEditando]       = useState<Empresa | null>(null);
  const [portas, setPortas]           = useState<TunnelPorta[]>([]);
  const [portasHealth, setPortasHealth] = useState<Record<number, { status: string; connections: number }>>({});
  const [testando, setTestando]       = useState<Record<number, boolean>>({});
  const [testeResultado, setTesteResultado] = useState<Record<number, TesteTunnel | { erro: string }>>({});
  const [instalar, setInstalar]       = useState<{ nome: string; instalar_windows: string; instalar_linux: string; backend_url: string; desinstalar: string } | null>(null);
  const [setupToken, setSetupToken]   = useState<{ token: string; pairingCode: string; porta_nome: string; expiraEmMinutos: number; travadoAoEquipamento: boolean } | null>(null);
  const [alertasSeguranca, setAlertasSeguranca] = useState<SecurityAlert[]>([]);
  const [portaCred, setPortaCred]     = useState<TunnelPorta | null>(null);
  const [formCred, setFormCred]       = useState({ api_usuario: 'logidoc_api', api_senha: '' });
  const [mostrarSenha, setMostrarSenha] = useState(false);
  const [senhaEncriptada, setSenhaEncriptada] = useState('');
  const [formEmpresa, setFormEmpresa] = useState({ cnpj: '', razao_social: '', backend_url: '' });
  const [formPorta, setFormPorta]     = useState<{ nome: string; porta_local: string; protocolo: string; principal: boolean; aplicacao: 'giro_web' | 'petshop_web'; produto: 'mvc_logidoc' | 'petshop_api' | 'logidoc_api_rest' }>(
    { nome: 'API Delphi', porta_local: '8082', protocolo: 'http', principal: true, aplicacao: 'giro_web', produto: 'mvc_logidoc' }
  );
  // Porta sendo corrigida (nome/protocolo/aplicacao/produto/principal) em vez de
  // criada — reusa o mesmo modal/form. porta_local não é editável (editarPorta
  // não altera essa coluna; mudar a porta local de verdade exige recriar).
  const [portaEditando, setPortaEditando] = useState<TunnelPorta | null>(null);
  // UI-only — "outros" não existe como produto no banco (mapeado pra mvc_logidoc,
  // mesmo default de hoje pra portas genéricas tipo VNC/RDP); só controla a sugestão.
  // "petshop_multicanal" também não é produto próprio -- é o mesmo 'petshop_api'
  // do banco, só com sugestão de porta/protocolo diferente (linha nova, HTTPS,
  // pro modelo local-first que roda ao lado da porta web-only já em produção).
  const [aplicacaoPorta, setAplicacaoPorta] = useState<'mvc_logidoc' | 'petshop_api' | 'petshop_multicanal' | 'logidoc_api_rest' | 'outros'>('mvc_logidoc');
  const [salvando, setSalvando]       = useState(false);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [tunnelHealth, setTunnelHealth]   = useState<Record<string, { status: string; connections: number }>>({});
  const [installerKey, setInstallerKey]   = useState('');
  const [iniPadraoConteudo, setIniPadraoConteudo] = useState('');
  const [jwtSecretEncriptado, setJwtSecretEncriptado] = useState('');
  const [empresaExcluir, setEmpresaExcluir] = useState<Empresa | null>(null);
  const [confirmExcluirTexto, setConfirmExcluirTexto] = useState('');
  const [excluindo, setExcluindo] = useState(false);
  // Fase 3 — agendamento de atualização
  const [releases, setReleases]       = useState<Release[]>([]);
  const [portaAgendar, setPortaAgendar] = useState<TunnelPorta | null>(null);
  const [formAgendamento, setFormAgendamento] = useState({ versaoAlvo: '', janelaInicio: '02:00', janelaFim: '04:00' });
  const [agendando, setAgendando]     = useState(false);
  // Fase 6a — perfil de provisionamento
  const [filtro, setFiltro] = useState('');

  const [empresaPerfil, setEmpresaPerfil] = useState<Empresa | null>(null);
  const [formPerfil, setFormPerfil]   = useState({
    firebird_host: '', firebird_caminho_fdb: '', firebird_usuario: '', firebird_senha: '',
    licenca: '', cod_filial_padrao: '', observacoes: '',
  });
  const [salvandoPerfil, setSalvandoPerfil] = useState(false);
  const [carregandoPerfil, setCarregandoPerfil] = useState(false);

  const carregar = useCallback(async () => {
    setLoading(true);
    try { setEmpresas(await api.getEmpresas()); setErro(''); }
    catch (e: unknown) { setErro(e instanceof Error ? e.message : 'Erro.'); }
    finally { setLoading(false); }
  }, []);

  const carregarHealth = useCallback(async () => {
    try {
      const health: TunnelHealth[] = await api.getTunnelsHealth();
      const map: Record<string, { status: string; connections: number }> = {};
      health.forEach(h => { map[h.cnpj] = { status: h.status, connections: h.connections }; });
      setTunnelHealth(map);
    } catch { /* ignorar — admin sem permissão retorna 403 */ }
  }, []);

  useEffect(() => { setUsuario(getUsuario()); carregar(); carregarHealth(); }, [carregar, carregarHealth]);

  // ── Empresa ──────────────────────────────────────────────────
  function abrirNova() {
    setEditando(null);
    setFormEmpresa({ cnpj: '', razao_social: '', backend_url: '' });
    setModal('empresa');
  }
  function abrirEditar(e: Empresa) {
    setEditando(e);
    setFormEmpresa({ cnpj: e.cnpj, razao_social: e.razao_social, backend_url: e.backend_url || '' });
    setModal('empresa');
  }
  async function salvarEmpresa() {
    setSalvando(true);
    try {
      if (editando) {
        await api.atualizarEmpresa(editando.cnpj, { razao_social: formEmpresa.razao_social, backend_url: formEmpresa.backend_url || undefined });
      } else {
        await api.criarEmpresa({ cnpj: formEmpresa.cnpj, razao_social: formEmpresa.razao_social });
      }
      setModal(null); carregar();
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setSalvando(false); }
  }
  async function toggleAtivo(e: Empresa) {
    try { await api.atualizarEmpresa(e.cnpj, { ativo: !e.ativo }); carregar(); }
    catch (err: unknown) { alert(err instanceof Error ? err.message : 'Erro.'); }
  }
  async function toggleGiroHabilitado(e: Empresa) {
    if (e.giro_habilitado && !confirm('Desabilitar o Giro desta empresa?\n\nO serviço MonitorGiro será parado no servidor do cliente em até 1 hora. Nada é desinstalado: ao habilitar de novo, ele volta.')) return;
    try { await api.atualizarEmpresa(e.cnpj, { giro_habilitado: !e.giro_habilitado }); carregar(); }
    catch (err: unknown) { alert(err instanceof Error ? err.message : 'Erro.'); }
  }
  async function togglePesquisaCodigoInterno(e: Empresa) {
    try { await api.atualizarEmpresa(e.cnpj, { pesquisa_codigo_interno: !e.pesquisa_codigo_interno }); carregar(); }
    catch (err: unknown) { alert(err instanceof Error ? err.message : 'Erro.'); }
  }
  async function toggleSimuladorCadastro(e: Empresa) {
    try { await api.atualizarEmpresa(e.cnpj, { simulador_cadastro: !e.simulador_cadastro }); carregar(); }
    catch (err: unknown) { alert(err instanceof Error ? err.message : 'Erro.'); }
  }
  async function toggleSimuladorReforma(e: Empresa) {
    try { await api.atualizarEmpresa(e.cnpj, { simulador_reforma: !e.simulador_reforma }); carregar(); }
    catch (err: unknown) { alert(err instanceof Error ? err.message : 'Erro.'); }
  }

  function abrirExcluirEmpresa(e: Empresa) {
    setConfirmExcluirTexto('');
    setEmpresaExcluir(e);
    setModal('excluir-empresa');
  }

  async function confirmarExcluirEmpresa() {
    if (!empresaExcluir) return;
    setExcluindo(true);
    try {
      await api.excluirEmpresa(empresaExcluir.cnpj);
      setModal(null);
      setEmpresaExcluir(null);
      carregar();
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : 'Erro ao excluir.');
    } finally {
      setExcluindo(false);
    }
  }

  // ── Perfil de provisionamento (Fase 6a) ─────────────────────
  async function abrirPerfilProvisionamento(e: Empresa) {
    setEmpresaPerfil(e);
    setFormPerfil({ firebird_host: '', firebird_caminho_fdb: '', firebird_usuario: '', firebird_senha: '', licenca: '', cod_filial_padrao: '', observacoes: '' });
    setModal('perfil-provisionamento');
    setCarregandoPerfil(true);
    try {
      const perfil = await api.getPerfilProvisionamento(e.cnpj);
      if (perfil) {
        setFormPerfil({
          firebird_host: perfil.firebird_host || '',
          firebird_caminho_fdb: perfil.firebird_caminho_fdb || '',
          firebird_usuario: perfil.firebird_usuario || '',
          firebird_senha: perfil.firebird_senha || '',
          licenca: perfil.licenca || '',
          cod_filial_padrao: perfil.cod_filial_padrao || '',
          observacoes: perfil.observacoes || '',
        });
      }
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro ao carregar perfil.'); }
    finally { setCarregandoPerfil(false); }
  }

  async function salvarPerfilProvisionamento() {
    if (!empresaPerfil) return;
    setSalvandoPerfil(true);
    try {
      await api.salvarPerfilProvisionamento(empresaPerfil.cnpj, formPerfil);
      setModal(null);
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro ao salvar perfil.'); }
    finally { setSalvandoPerfil(false); }
  }

  // ── Portas ───────────────────────────────────────────────────
  async function abrirPortas(e: Empresa) {
    setEmpresaSel(e);
    setPortas([]);
    setPortasHealth({});
    setAlertasSeguranca([]);
    setTesteResultado({});
    setModal('portas');
    const rows = await api.getPortas(e.cnpj);
    setPortas(rows);
    atualizarHealth(e.cnpj, rows);
    api.getSecurityAlerts(e.cnpj).then(setAlertasSeguranca).catch(() => {});
    api.getReleases().then(setReleases).catch(() => {});
  }

  function abrirAgendamento(p: TunnelPorta) {
    setPortaAgendar(p);
    setFormAgendamento({
      versaoAlvo: p.versao_alvo || '',
      janelaInicio: (p.atualizacao_janela_inicio || '02:00').slice(0, 5),
      janelaFim: (p.atualizacao_janela_fim || '04:00').slice(0, 5),
    });
    setModal('agendar-atualizacao');
  }

  async function salvarAgendamento() {
    if (!empresaSel || !portaAgendar || !formAgendamento.versaoAlvo) return;
    setAgendando(true);
    try {
      await api.definirVersaoAlvo(empresaSel.cnpj, portaAgendar.id, formAgendamento.versaoAlvo, formAgendamento.janelaInicio, formAgendamento.janelaFim);
      setModal('portas');
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setAgendando(false); }
  }

  // Autoatualizacao do proprio CloudflaredService -- agendamento por empresa
  // (um servico por cliente), reusa o mesmo form/estado do agendamento das portas.
  function abrirAgendamentoServico() {
    if (!empresaSel) return;
    setFormAgendamento({
      versaoAlvo: empresaSel.cloudflared_versao_alvo || '',
      janelaInicio: (empresaSel.cloudflared_janela_inicio || '02:00').slice(0, 5),
      janelaFim: (empresaSel.cloudflared_janela_fim || '04:00').slice(0, 5),
    });
    setModal('agendar-servico');
  }

  async function salvarAgendamentoServico() {
    if (!empresaSel || !formAgendamento.versaoAlvo) return;
    setAgendando(true);
    try {
      await api.definirVersaoAlvoServico(empresaSel.cnpj, formAgendamento.versaoAlvo, formAgendamento.janelaInicio, formAgendamento.janelaFim);
      const lista = await api.getEmpresas();
      setEmpresas(lista);
      setEmpresaSel(lista.find(x => x.cnpj === empresaSel.cnpj) ?? empresaSel);
      setModal('portas');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setAgendando(false); }
  }

  async function cancelarAgendamento() {
    if (!empresaSel || !portaAgendar) return;
    if (!confirm(`Cancelar o agendamento de atualização da porta "${portaAgendar.nome}"?`)) return;
    setAgendando(true);
    try {
      await api.cancelarVersaoAlvo(empresaSel.cnpj, portaAgendar.id);
      setModal('portas');
      setPortas(await api.getPortas(empresaSel.cnpj));
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setAgendando(false); }
  }

  async function cancelarAgendamentoServico() {
    if (!empresaSel) return;
    if (!confirm('Cancelar o agendamento de atualização do CloudflaredService desta empresa?')) return;
    setAgendando(true);
    try {
      await api.cancelarVersaoAlvoServico(empresaSel.cnpj);
      const lista = await api.getEmpresas();
      setEmpresas(lista);
      setEmpresaSel(lista.find(x => x.cnpj === empresaSel.cnpj) ?? empresaSel);
      setModal('portas');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setAgendando(false); }
  }

  // MonitorGiro -- agendamento por empresa (empresa_produtos), mesmo form/estado.
  // Janela padrao fora do processamento noturno (giro 23h, correlacao 4h, sweep 5h).
  function abrirAgendamentoGiro() {
    if (!empresaSel) return;
    setFormAgendamento({
      versaoAlvo: empresaSel.monitor_giro_versao_alvo || '',
      janelaInicio: (empresaSel.monitor_giro_janela_inicio || '12:00').slice(0, 5),
      janelaFim: (empresaSel.monitor_giro_janela_fim || '14:00').slice(0, 5),
    });
    setModal('agendar-giro');
  }

  async function recarregarEmpresaSel() {
    if (!empresaSel) return;
    const lista = await api.getEmpresas();
    setEmpresas(lista);
    setEmpresaSel(lista.find(x => x.cnpj === empresaSel.cnpj) ?? empresaSel);
  }

  async function salvarAgendamentoGiro() {
    if (!empresaSel || !formAgendamento.versaoAlvo) return;
    setAgendando(true);
    try {
      await api.definirVersaoAlvoProdutoEmpresa(empresaSel.cnpj, 'monitor_giro', formAgendamento.versaoAlvo,
        formAgendamento.janelaInicio, formAgendamento.janelaFim);
      await recarregarEmpresaSel();
      setModal('portas');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setAgendando(false); }
  }

  async function cancelarAgendamentoGiro() {
    if (!empresaSel) return;
    if (!confirm('Cancelar o agendamento de atualização do MonitorGiro desta empresa?')) return;
    setAgendando(true);
    try {
      await api.cancelarVersaoAlvoProdutoEmpresa(empresaSel.cnpj, 'monitor_giro');
      await recarregarEmpresaSel();
      setModal('portas');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setAgendando(false); }
  }

  async function testarPorta(porta: TunnelPorta) {
    if (!empresaSel) return;
    setTestando(t => ({ ...t, [porta.id]: true }));
    try {
      const resultado = await api.testarPorta(empresaSel.cnpj, porta.id);
      setTesteResultado(r => ({ ...r, [porta.id]: resultado }));
    } catch (e: unknown) {
      setTesteResultado(r => ({ ...r, [porta.id]: { erro: e instanceof Error ? e.message : 'Erro.' } }));
    } finally {
      setTestando(t => ({ ...t, [porta.id]: false }));
    }
  }

  async function atualizarHealth(cnpj: string, rows?: TunnelPorta[]) {
    const tem = (rows ?? portas).some(p => p.cf_tunnel_id);
    if (!tem) return;
    setLoadingHealth(true);
    try {
      const health = await api.healthPortas(cnpj);
      const map: Record<number, { status: string; connections: number }> = {};
      health.forEach(h => { map[h.id] = { status: h.status || 'desconhecido', connections: h.connections || 0 }; });
      setPortasHealth(map);
    } catch { /* ignora */ }
    finally { setLoadingHealth(false); }
  }

  async function criarTunnelPorta(porta: TunnelPorta) {
    if (!empresaSel) return;
    setSalvando(true);
    try {
      const info = await api.criarTunnelPorta(empresaSel.cnpj, porta.id);
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
      carregar();
      // Abrir instalação diretamente
      setInstalar({
        nome:             info.nome,
        instalar_windows: info.instalar_windows,
        instalar_linux:   info.instalar_linux,
        backend_url:      info.backend_url || '',
        desinstalar:      'cloudflared service uninstall',
      });
      setModal('instalar');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setSalvando(false); }
  }

  async function removerTunnelPorta(porta: TunnelPorta) {
    if (!empresaSel || !confirm(`Remover tunnel da porta ${porta.porta_local}?`)) return;
    setSalvando(true);
    try {
      await api.removerTunnelPorta(empresaSel.cnpj, porta.id);
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
      carregar();
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setSalvando(false); }
  }

  async function verInstalar(porta: TunnelPorta) {
    if (!empresaSel) return;
    try {
      const info = await api.getInstalar(empresaSel.cnpj, porta.id);
      setInstalar(info);
      setSetupToken(null);
      setModal('instalar');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
  }

  async function gerarSetupToken(porta: TunnelPorta) {
    if (!empresaSel) return;
    const machineId = window.prompt(
      `Gerar novo código de ativação para "${porta.nome}"?\n\nO código/token anterior será invalidado.\n\n`
      + `Se você já tem o UUID do equipamento do cliente (mostrado no UFormInstall antes de instalar — clique no rótulo "Máquina" lá para copiar), cole aqui para travar o token a essa máquina específica.\n`
      + `Deixe em branco para gerar sem travar (qualquer equipamento que apresentar o token primeiro reivindica a porta).`,
      ''
    );
    if (machineId === null) return; // cancelado
    try {
      const result = await api.gerarSetupToken(empresaSel.cnpj, porta.id, machineId.trim() || undefined);
      setSetupToken({ token: result.setup_token, pairingCode: result.pairing_code, porta_nome: result.porta_nome, expiraEmMinutos: result.expira_em_minutos, travadoAoEquipamento: result.travado_ao_equipamento });
      // Abrir modal de instalação para exibir o token
      const info = await api.getInstalar(empresaSel.cnpj, porta.id);
      setInstalar(info);
      setModal('instalar');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
  }

  function abrirCredenciais(porta: TunnelPorta) {
    setPortaCred(porta);
    setFormCred({ api_usuario: porta.api_usuario || 'logidoc_api', api_senha: '' });
    // Pré-preenche a senha encriptada com o valor atual para exibir o INI imediatamente
    setSenhaEncriptada(porta.api_senha ? crypt('C', porta.api_senha) : '');
    setJwtSecretEncriptado(porta.giro_jwt_secret ? crypt('C', porta.giro_jwt_secret) : '');
    setMostrarSenha(false);
    setModal('credenciais');
  }

  function gerarSenhaSegura() {
    const senha = gerarSenhaAleatoria();
    setFormCred(f => ({ ...f, api_senha: senha }));
    setSenhaEncriptada(crypt('C', senha));
    setMostrarSenha(true);
  }

  function atualizarSenha(valor: string) {
    setFormCred(f => ({ ...f, api_senha: valor }));
    setSenhaEncriptada(valor ? crypt('C', valor) : '');
  }

  async function salvarCredenciais() {
    if (!portaCred || !empresaSel) return;
    if (!formCred.api_senha.trim() && !portaCred.api_senha_set) {
      alert('Informe a senha antes de salvar.'); return;
    }
    setSalvando(true);
    try {
      await api.editarCredenciais(empresaSel.cnpj, portaCred.id, formCred.api_usuario, formCred.api_senha);
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
      // Força api_senha_set=true localmente (senha acabou de ser gravada)
      const portaAtualizada = rows.find(r => r.id === portaCred.id) ?? portaCred;
      setPortaCred({ ...portaAtualizada, api_senha_set: true, api_usuario: formCred.api_usuario });
      setFormCred(f => ({ ...f, api_senha: '' }));
      setSenhaEncriptada('');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro ao salvar.'); }
    finally { setSalvando(false); }
  }

  // O CloudflaredService (1.1.2.2+) para o serviço do produto sem nenhuma porta ativa.
  function avisoParada(porta: TunnelPorta) {
    if (portas.some(p => p.id !== porta.id && p.ativo && p.produto === porta.produto))
      return 'O serviço continua rodando, porque outra porta ativa usa o mesmo programa.';
    return 'O serviço será parado no servidor do cliente em até 1 hora, inclusive para quem acessa pela rede local. Nada é desinstalado.';
  }

  async function removerPorta(porta: TunnelPorta) {
    if (!empresaSel || !confirm(`Remover porta ${porta.porta_local} (${porta.nome})?${porta.ativo ? `\n\n${avisoParada(porta)}` : ''}`)) return;
    setSalvando(true);
    try {
      await api.removerPorta(empresaSel.cnpj, porta.id);
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setSalvando(false); }
  }

  // "ativo" já existia no banco (default true) mas não tinha toggle nenhum na
  // UI — o CloudflaredService (painel de instalação guiada) passa a usar
  // esse mesmo campo pra saber "este produto é necessário pra esse cliente".
  // Não precisa de tunnel pra alternar (diferente de testar/remover tunnel).
  async function alternarAtivoPorta(porta: TunnelPorta) {
    if (!empresaSel) return;
    if (porta.ativo && !confirm(`Desativar a porta ${porta.porta_local} (${porta.nome})?\n\nO endereço sai da internet agora. ${avisoParada(porta)}`)) return;
    setSalvando(true);
    try {
      const salva = await api.editarPorta(empresaSel.cnpj, porta.id, { ativo: !porta.ativo });
      if (salva.aviso) alert(salva.aviso);
      setTesteResultado(t => { const n = { ...t }; delete n[porta.id]; return n; });
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setSalvando(false); }
  }

  // Sugere nome/porta_local/protocolo/aplicacao/principal com base na
  // aplicação escolhida — agiliza o cadastro pros casos mais comuns, sem
  // travar edição manual depois (o campo "Nome do serviço" continua editável,
  // é só um ponto de partida). "petshop_multicanal" grava produto='petshop_api' igual ao
  // preset "PetShop_API" — são a mesma coisa pro banco, só a sugestão muda,
  // pra caber lado a lado com uma porta web-only já em produção sem risco de
  // alguém repetir a porta/protocolo errados na hora de cadastrar.
  function selecionarAplicacaoPorta(app: 'mvc_logidoc' | 'petshop_api' | 'petshop_multicanal' | 'logidoc_api_rest' | 'outros') {
    setAplicacaoPorta(app);
    if (app === 'outros') {
      setFormPorta(f => ({ ...f, produto: 'mvc_logidoc', protocolo: portaEditando ? f.protocolo : 'http', porta_local: portaEditando ? f.porta_local : '' }));
      return;
    }
    const SUGESTOES: Record<'mvc_logidoc' | 'petshop_api' | 'petshop_multicanal' | 'logidoc_api_rest',
      { porta: string; aplicacao: 'giro_web' | 'petshop_web'; protocolo: string; produto: 'mvc_logidoc' | 'petshop_api' | 'logidoc_api_rest'; nome: string }> = {
      mvc_logidoc:         { porta: '8082', aplicacao: 'giro_web',    protocolo: 'http',  produto: 'mvc_logidoc',      nome: 'API Delphi' },
      petshop_api:         { porta: '8090', aplicacao: 'petshop_web', protocolo: 'http',  produto: 'petshop_api',      nome: 'PetShop_API' },
      // protocolo='http': o PetShop_API.exe não sabe servir HTTPS de verdade
      // (o código de TLS existe no fonte mas nunca foi ligado ao listener --
      // é morto). 'https' aqui fazia o cloudflared tentar falar TLS com uma
      // origem que só entende HTTP puro, e o túnel travava sem resposta
      // nenhuma -- descoberto depurando um registro de dispositivo que dava
      // "Servidor da empresa indisponível". O acesso público continua HTTPS
      // de qualquer forma (o Cloudflare sempre termina TLS com o certificado
      // dele, independente do protocolo usado nesta última milha local).
      petshop_multicanal:  { porta: '8075', aplicacao: 'petshop_web', protocolo: 'http',  produto: 'petshop_api',      nome: 'PetShop Web (multicanal)' },
      logidoc_api_rest:    { porta: '8085', aplicacao: 'giro_web',    protocolo: 'http',  produto: 'logidoc_api_rest', nome: 'LogiDoc_API_REST' },
    };
    const s = SUGESTOES[app];
    setFormPorta(f => ({
      ...f,
      nome: s.nome,
      produto: s.produto,
      porta_local: portaEditando ? f.porta_local : s.porta,
      protocolo: s.protocolo,
      aplicacao: s.aplicacao,
      principal: (app === 'mvc_logidoc' && !portaEditando) ? portas.length === 0 : f.principal,
    }));
  }

  // Mapeia uma porta existente de volta pro preset mais próximo -- só pra
  // deixar o dropdown "Aplicação" num estado plausível ao abrir a edição;
  // o valor real editado vem de formPorta, não desse mapeamento.
  function presetDaPorta(p: TunnelPorta): 'mvc_logidoc' | 'petshop_api' | 'petshop_multicanal' | 'logidoc_api_rest' | 'outros' {
    // Distingue pela porta (8075), não mais pelo protocolo -- os dois presets
    // agora gravam protocolo='http' (ver comentário na SUGESTOES acima).
    if (p.produto === 'petshop_api') return p.porta_local === 8075 ? 'petshop_multicanal' : 'petshop_api';
    if (p.produto === 'logidoc_api_rest') return 'logidoc_api_rest';
    if (p.produto === 'mvc_logidoc' && p.aplicacao === 'giro_web') return 'mvc_logidoc';
    return 'outros';
  }

  function abrirEditarPorta(p: TunnelPorta) {
    setPortaEditando(p);
    setAplicacaoPorta(presetDaPorta(p));
    setFormPorta({
      nome:        p.nome,
      porta_local: String(p.porta_local),
      protocolo:   p.protocolo,
      principal:   p.principal,
      aplicacao:   p.aplicacao || 'giro_web',
      produto:     p.produto || 'mvc_logidoc',
    });
    setModal('nova-porta');
  }

  async function adicionarPorta() {
    if (!empresaSel) return;
    setSalvando(true);
    try {
      const novaPorta = await api.adicionarPorta(empresaSel.cnpj, {
        nome:        formPorta.nome,
        porta_local: parseInt(formPorta.porta_local),
        protocolo:   formPorta.protocolo,
        principal:   formPorta.principal,
        aplicacao:   formPorta.aplicacao,
        produto:     formPorta.produto,
      });
      // Credenciais com senha segura + tunnel CF, tudo automático — evita os
      // passos manuais de "🔒 Credenciais" e "▶ Criar tunnel" depois de cadastrar
      // a porta. Se algo falhar no meio do caminho, os botões continuam no card
      // da porta pra completar manualmente (nada fica bloqueado).
      await api.editarCredenciais(empresaSel.cnpj, novaPorta.id, 'logidoc_api', gerarSenhaAleatoria());
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
      const portaCriada = rows.find(r => r.id === novaPorta.id) ?? novaPorta;
      await criarTunnelPorta(portaCriada); // já deixa aberto o modal "Instalar" com o comando pronto
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setSalvando(false); }
  }

  // Corrige nome/protocolo/principal/aplicacao/produto de uma porta já
  // existente. Não mexe em porta_local nem recria tunnel/credenciais -- se
  // protocolo mudou e a porta já tem tunnel, o backend já reconstrói o
  // ingress da Cloudflare sozinho (ver editarPorta em api/cloudflare.js).
  async function salvarEdicaoPorta() {
    if (!empresaSel || !portaEditando) return;
    setSalvando(true);
    try {
      await api.editarPorta(empresaSel.cnpj, portaEditando.id, {
        nome:      formPorta.nome,
        protocolo: formPorta.protocolo,
        principal: formPorta.principal,
        aplicacao: formPorta.aplicacao,
        produto:   formPorta.produto,
      });
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
      setPortaEditando(null);
      setModal('portas');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
    finally { setSalvando(false); }
  }

  // ── helpers ──────────────────────────────────────────────────
  function copiar(txt: string) {
    navigator.clipboard.writeText(txt).catch(() => {});
  }

  function tempoRelativo(iso: string): string {
    const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (min < 1) return 'agora';
    if (min < 60) return `há ${min} min`;
    const h = Math.floor(min / 60);
    if (h < 24) return `há ${h}h`;
    return `há ${Math.floor(h / 24)}d`;
  }

  async function limparMaquina(p: import('@/lib/api').TunnelPorta) {
    if (!empresaSel) return;
    if (!confirm(`Liberar máquina registrada na porta "${p.nome}"?\nIsso invalidará a sessão atual e permitirá instalação em outro equipamento.`)) return;
    try {
      await api.limparMaquina(empresaSel.cnpj, p.id);
      const rows = await api.getPortas(empresaSel.cnpj);
      setPortas(rows);
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
  }

  async function regenerarInstallerKey() {
    if (!empresaSel) return;
    if (!confirm(`Gerar nova chave de instalador para "${empresaSel.razao_social}"?\n\nClientes já instalados com a chave anterior vão parar de sincronizar credenciais até receberem um novo INI Instalador.`)) return;
    try {
      const result = await api.regenerarInstallerKey(empresaSel.cnpj);
      alert(result.aviso);
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
  }

  async function abrirIniPadrao() {
    try {
      const [{ api_key }, conteudo] = await Promise.all([
        api.getInstallerKey(),
        api.getIniPadrao(),
      ]);
      setInstallerKey(api_key);
      setIniPadraoConteudo(conteudo);
      setModal('ini-padrao');
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
  }

  function downloadIniPadrao() {
    const blob = new Blob([iniPadraoConteudo], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'CLOUDFLARED_BACKEND.INI';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function downloadIniInstalador(porta: TunnelPorta) {
    if (!empresaSel) return;
    try {
      const conteudo = await api.getIniInstalador(empresaSel.cnpj, porta.id);
      const blob = new Blob([conteudo], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'CLOUDFLARED_BACKEND.INI';
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: unknown) { alert(e instanceof Error ? e.message : 'Erro.'); }
  }

  const totalAtivos  = empresas.filter(e => e.ativo).length;
  const filtroNorm   = filtro.trim().toLowerCase();
  const filtroCnpj   = filtro.replace(/\D/g, '');
  const empresasFiltradas = filtroNorm === '' ? empresas : empresas.filter(e =>
    e.razao_social.toLowerCase().includes(filtroNorm)
    || (filtroCnpj !== '' && e.cnpj.includes(filtroCnpj))
  );
  // Código de ativação e liberar máquina são, na prática, um conceito por
  // empresa: gerarTunnelConfig no backend sempre resolve a porta principal
  // (ORDER BY principal DESC, id LIMIT 1) — ativar em outra porta não tem efeito.
  const portaPrincipal = portas.find(p => p.principal);
  // Maior versao do CloudflaredService vista entre os clientes -- quem estiver
  // abaixo dela aparece destacado como desatualizado na lista.
  const versaoServicoMaisRecente = empresas.reduce<string>((max, e) =>
    e.cloudflared_versao && (max === '' || compararVersao(e.cloudflared_versao, max) > 0) ? e.cloudflared_versao : max, '');

  return (
    <div className="p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Empresas / CNPJs</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {totalAtivos} ativa{totalAtivos !== 1 ? 's' : ''} de {empresas.length}
            {filtroNorm !== '' && ` · ${empresasFiltradas.length} exibida${empresasFiltradas.length !== 1 ? 's' : ''}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input type="text" value={filtro} onChange={e => setFiltro(e.target.value)}
            placeholder="Filtrar por nome ou CNPJ..."
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm w-64 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent" />
          <button onClick={carregarHealth} title="Verificar status de todos os tunnels CF"
            className="px-3 py-2 bg-gray-100 text-gray-600 text-sm font-medium rounded-lg hover:bg-gray-200 transition-colors">
            ↺ Status tunnels
          </button>
          <button onClick={abrirIniPadrao}
            title="Ver chave de instalação e baixar CLOUDFLARED_BACKEND.INI"
            className="px-3 py-2 bg-teal-600 text-white text-sm font-medium rounded-lg hover:bg-teal-700 transition-colors">
            🔑 INI Padrão
          </button>
          <button onClick={abrirNova} className="px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 transition-colors">
            + Nova empresa
          </button>
        </div>
      </div>

      {erro && <div className="bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-3 rounded-lg mb-4">{erro}</div>}

      {/* Tabela empresas */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        {loading ? (
          <div className="py-16 text-center text-gray-400 text-sm">Carregando...</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="text-left px-4 py-3 font-medium text-gray-600">CNPJ / Empresa</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Tunnel CF</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Status</th>
                <th className="text-right px-4 py-3 font-medium text-gray-600">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {empresasFiltradas.length === 0 && (
                <tr><td colSpan={4} className="px-4 py-10 text-center text-gray-400 text-sm">Nenhuma empresa encontrada para &quot;{filtro}&quot;.</td></tr>
              )}
              {empresasFiltradas.map(e => {
                const h = tunnelHealth[e.cnpj];
                const tunnelStatus = e.tunnel_cf_id
                  ? (h ? h.status : 'desconhecido')
                  : 'inactive';
                const sc = STATUS_COR[tunnelStatus] ?? STATUS_COR.desconhecido;
                return (
                  <tr key={e.id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-medium text-gray-900">{e.razao_social}</div>
                      <div className="font-mono text-xs text-gray-400">{e.cnpj}</div>
                    </td>
                    <td className="px-4 py-3">
                      {e.tunnel_cf_id ? (
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-gray-700 bg-gray-100 px-1.5 py-0.5 rounded">
                              :{e.porta_local ?? '—'}
                            </span>
                            <span className={`inline-flex items-center gap-1 text-xs font-medium ${sc.text}`}>
                              <span className={`w-2 h-2 rounded-full ${sc.dot} ${tunnelStatus === 'healthy' ? 'animate-pulse' : ''}`} />
                              {sc.label}
                              {h && h.connections > 0 && (
                                <span className="text-gray-400 ml-0.5">·{h.connections}</span>
                              )}
                            </span>
                            {e.tunnel_machine_id ? (
                              <span className="text-xs text-amber-600" title={`Máquina: ${e.tunnel_machine_id}`}>🖥</span>
                            ) : (
                              <span className="text-xs text-gray-300" title="Sem máquina registrada">🔓</span>
                            )}
                          </div>
                          {e.tunnel_backend_url && (
                            <span className="text-xs text-indigo-500 truncate max-w-[260px]" title={e.tunnel_backend_url}>
                              {e.tunnel_backend_url}
                            </span>
                          )}
                          {e.cloudflared_versao ? (() => {
                            const desatualizado = versaoServicoMaisRecente !== '' && compararVersao(e.cloudflared_versao, versaoServicoMaisRecente) < 0;
                            return (
                              <span className={`text-xs ${desatualizado ? 'text-amber-600' : 'text-gray-500'}`}
                                title={desatualizado ? `Versão mais recente em uso: ${versaoServicoMaisRecente}` : 'Versão do CloudflaredService instalado no cliente'}>
                                ⚙ Serviço v{e.cloudflared_versao}
                                {desatualizado && <span className="font-medium"> · desatualizado</span>}
                                {e.cloudflared_versao_em && <span className="text-gray-400"> · {tempoRelativo(e.cloudflared_versao_em)}</span>}
                                {(() => {
                                  const st = statusAgendaServico(e);
                                  return st && <span className={`font-medium ${st.cor}`} title={st.titulo}> · {st.texto}</span>;
                                })()}
                              </span>
                            );
                          })() : (
                            <span className="text-xs text-gray-300" title="O CloudflaredService só reporta a própria versão a partir da 1.1.1.28">
                              ⚙ Serviço: versão não reportada
                            </span>
                          )}
                          {e.giro_habilitado && (
                            <span className={`text-xs ${e.monitor_giro_versao ? 'text-gray-500' : 'text-gray-300'}`}
                              title="Versão do MonitorGiro instalado no cliente (reportada pelo CloudflaredService 1.1.1.35+)">
                              📊 MonitorGiro {e.monitor_giro_versao ? `v${e.monitor_giro_versao}` : ': versão não reportada'}
                              {e.monitor_giro_versao_em && <span className="text-gray-400"> · {tempoRelativo(e.monitor_giro_versao_em)}</span>}
                              {(() => {
                                const st = statusAgendaGiro(e);
                                return st && <span className={`font-medium ${st.cor}`} title={st.titulo}> · {st.texto}</span>;
                              })()}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-gray-300 italic">não configurado</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium border ${e.ativo ? 'bg-green-100 text-green-800 border-green-200' : 'bg-gray-100 text-gray-500 border-gray-200'}`}>
                        {e.ativo ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button onClick={() => { setEmpresaSel(e); setModal('codigo-instalacao'); }}
                          title="Gera o código que o técnico digita no CloudflaredService para instalar tudo automaticamente"
                          className="px-2 py-1 text-xs bg-indigo-600 text-white rounded hover:bg-indigo-700 transition-colors font-medium whitespace-nowrap">
                          🚀 Código de instalação
                        </button>
                        <button onClick={() => abrirPortas(e)}
                          className="px-2 py-1 text-xs bg-orange-50 text-orange-700 rounded hover:bg-orange-100 transition-colors font-medium">
                          🌐 Tunnels
                        </button>
                        <button onClick={() => abrirEditar(e)}
                          className="px-2 py-1 text-xs bg-indigo-50 text-indigo-700 rounded hover:bg-indigo-100 transition-colors">
                          Editar
                        </button>
                        <button onClick={() => abrirPerfilProvisionamento(e)}
                          title="Dados de instalação (Firebird, licença, filial) para uma futura instalação automatizada"
                          className="px-2 py-1 text-xs bg-sky-50 text-sky-700 rounded hover:bg-sky-100 transition-colors">
                          🗂️ Perfil instalação
                        </button>
                        <button onClick={() => toggleAtivo(e)}
                          className={`px-2 py-1 text-xs rounded transition-colors ${e.ativo ? 'bg-gray-100 text-gray-600 hover:bg-gray-200' : 'bg-green-100 text-green-700 hover:bg-green-200'}`}>
                          {e.ativo ? 'Desativar' : 'Ativar'}
                        </button>
                        <button onClick={() => toggleGiroHabilitado(e)}
                          title="Controla se o painel de instalação guiada do CloudflaredService mostra a seção do MonitorGiro para esta empresa"
                          className={`px-2 py-1 text-xs rounded transition-colors ${e.giro_habilitado ? 'bg-teal-100 text-teal-700 hover:bg-teal-200' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>
                          📊 Giro {e.giro_habilitado ? 'habilitado' : 'desabilitado'}
                        </button>
                        <button onClick={() => togglePesquisaCodigoInterno(e)}
                          title="Quando ativo, a pesquisa de produtos do giro não exige código de barras (EAN) e exibe o código principal de qualquer tamanho"
                          className={`px-2 py-1 text-xs rounded transition-colors ${e.pesquisa_codigo_interno ? 'bg-indigo-100 text-indigo-700 hover:bg-indigo-200' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>
                          Pesquisa por código interno {e.pesquisa_codigo_interno ? 'ativa' : 'inativa'}
                        </button>
                        {usuario?.role === 'superadmin' ? (
                          <button onClick={() => toggleSimuladorReforma(e)}
                            title="Libera no Giro 360 as telas Simulador CBS 2027 e Fornecedores do Simples (vale no próximo login do usuário)"
                            className={`px-2 py-1 text-xs rounded transition-colors ${e.simulador_reforma ? 'bg-amber-100 text-amber-800 hover:bg-amber-200' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>
                            🧾 Simulador Reforma {e.simulador_reforma ? 'habilitado' : 'desabilitado'}
                          </button>
                        ) : e.simulador_reforma && (
                          <span className="px-2 py-1 text-xs rounded bg-amber-100 text-amber-800">🧾 Simulador Reforma habilitado</span>
                        )}
                        {usuario?.role === 'superadmin' && e.simulador_reforma ? (
                          <button onClick={() => toggleSimuladorCadastro(e)}
                            title="Cliente novo, só com cadastro de produtos: o Simulador lista todo o cadastro da loja em vez de só os produtos do giro (vendas/compras/estoque). Vale no próximo login do usuário."
                            className={`px-2 py-1 text-xs rounded transition-colors ${e.simulador_cadastro ? 'bg-orange-100 text-orange-800 hover:bg-orange-200' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>
                            📋 Simulador pelo cadastro {e.simulador_cadastro ? 'ativo' : 'inativo'}
                          </button>
                        ) : e.simulador_cadastro && (
                          <span className="px-2 py-1 text-xs rounded bg-orange-100 text-orange-800">📋 Simulador pelo cadastro ativo</span>
                        )}
                        {usuario?.role === 'superadmin' && (
                          <button onClick={() => abrirExcluirEmpresa(e)}
                            className="px-2 py-1 text-xs bg-red-50 text-red-600 rounded hover:bg-red-100 transition-colors">
                            Excluir
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* ── Modal Empresa ───────────────────────────────────────── */}
      {modal === 'empresa' && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4">{editando ? 'Editar empresa' : 'Nova empresa'}</h2>
            <div className="space-y-3">
              {!editando && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">CNPJ</label>
                  <input value={formatarCNPJ(formEmpresa.cnpj)}
                    onChange={e => setFormEmpresa(f => ({ ...f, cnpj: e.target.value.replace(/\D/g, '').slice(0, 14) }))}
                    maxLength={18} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" placeholder="00.000.000/0000-00" />
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Razão Social</label>
                <input value={formEmpresa.razao_social} onChange={e => setFormEmpresa(f => ({ ...f, razao_social: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
              </div>
              <p className="text-xs text-gray-400">A URL do backend é preenchida automaticamente ao criar tunnels.</p>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setModal(null)} className="px-4 py-2 text-sm text-gray-600">Cancelar</button>
              <button onClick={salvarEmpresa} disabled={salvando}
                className="px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 disabled:opacity-50">
                {salvando ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Código de instalação (autoprovisionamento) ──────── */}
      {modal === 'codigo-instalacao' && empresaSel && (
        <CodigoInstalacaoModal cnpj={empresaSel.cnpj} razaoSocial={empresaSel.razao_social}
          onFechar={() => setModal(null)} />
      )}

      {/* ── Modal Portas / Tunnels ───────────────────────────────── */}
      {modal === 'portas' && empresaSel && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-lg font-bold text-gray-900">Portas & Tunnels CF</h2>
                <p className="text-sm text-gray-500">{empresaSel.razao_social}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  ⚙ Serviço {empresaSel.cloudflared_versao ? `v${empresaSel.cloudflared_versao}` : 'versão não reportada'}
                  {(() => {
                    const st = statusAgendaServico(empresaSel);
                    return st && <span className={`font-medium ${st.cor}`} title={st.titulo}> · {st.texto}</span>;
                  })()}
                </p>
                {empresaSel.giro_habilitado && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    📊 MonitorGiro {empresaSel.monitor_giro_versao ? `v${empresaSel.monitor_giro_versao}` : 'versão não reportada'}
                    {(() => {
                      const st = statusAgendaGiro(empresaSel);
                      return st && <span className={`font-medium ${st.cor}`} title={st.titulo}> · {st.texto}</span>;
                    })()}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <button onClick={() => atualizarHealth(empresaSel.cnpj)}
                  className="px-3 py-1.5 text-xs bg-gray-100 text-gray-600 rounded-lg hover:bg-gray-200 transition-colors">
                  {loadingHealth ? '...' : '↺ Health'}
                </button>
                <button onClick={regenerarInstallerKey}
                  title="Gira a installer_key desta empresa — clientes com o INI antigo param de sincronizar até receberem um novo"
                  className="px-3 py-1.5 text-xs bg-amber-100 text-amber-700 rounded-lg hover:bg-amber-200 transition-colors">
                  🔑 Chave instalador
                </button>
                <button onClick={() => portaPrincipal && gerarSetupToken(portaPrincipal)}
                  disabled={!portaPrincipal?.cf_tunnel_id}
                  title={portaPrincipal?.cf_tunnel_id ? 'Gera o código de ativação da porta principal desta empresa' : 'Crie o tunnel da porta principal antes de gerar o código de ativação'}
                  className="px-3 py-1.5 text-xs bg-blue-100 text-blue-700 rounded-lg hover:bg-blue-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                  🔑 Código de ativação
                </button>
                {portaPrincipal?.machine_id && (
                  <button onClick={() => limparMaquina(portaPrincipal)}
                    title="Libera a máquina registrada na porta principal, permitindo instalação em outro equipamento"
                    className="px-3 py-1.5 text-xs bg-amber-100 text-amber-700 rounded-lg hover:bg-amber-200 transition-colors">
                    🖥 Liberar máquina
                  </button>
                )}
                <button onClick={abrirAgendamentoServico}
                  title="Agendar a autoatualização do CloudflaredService desta empresa (versão + janela diária)"
                  className="px-3 py-1.5 text-xs bg-violet-100 text-violet-700 rounded-lg hover:bg-violet-200 transition-colors">
                  ⚙ Atualizar serviço
                </button>
                {empresaSel.giro_habilitado && (
                  <button onClick={abrirAgendamentoGiro}
                    title="Agendar a atualização do MonitorGiro desta empresa (versão + janela diária)"
                    className="px-3 py-1.5 text-xs bg-teal-100 text-teal-700 rounded-lg hover:bg-teal-200 transition-colors">
                    📊 Atualizar MonitorGiro
                  </button>
                )}
                <button onClick={() => { setPortaEditando(null); setAplicacaoPorta('mvc_logidoc'); setFormPorta({ nome: 'API Delphi', porta_local: '8082', protocolo: 'http', principal: portas.length === 0, aplicacao: 'giro_web', produto: 'mvc_logidoc' }); setModal('nova-porta'); }}
                  className="px-3 py-1.5 text-xs bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors">
                  + Porta
                </button>
              </div>
            </div>

            {alertasSeguranca.length > 0 && (
              <div className="mb-4 bg-red-50 border border-red-200 rounded-xl p-3">
                <p className="text-xs font-semibold text-red-800 mb-1.5">
                  ⚠ {alertasSeguranca.length} tentativa{alertasSeguranca.length !== 1 ? 's' : ''} de ativação com equipamento diferente do registrado
                </p>
                <div className="space-y-1 max-h-28 overflow-y-auto">
                  {alertasSeguranca.map((a, i) => (
                    <p key={i} className="text-xs text-red-700">
                      <span className="text-red-400">{new Date(a.ts).toLocaleString('pt-BR')}</span>{' '}
                      — {a.message} <span className="font-mono text-red-400">(tentado: …{a.machine_id.slice(-8)})</span>
                    </p>
                  ))}
                </div>
              </div>
            )}

            {portas.length === 0 ? (
              <div className="py-12 text-center text-gray-400 text-sm">
                Nenhuma porta configurada. Adicione uma para criar o tunnel CF.
              </div>
            ) : (
              <div className="space-y-3">
                {portas.map(p => {
                  const h = portasHealth[p.id];
                  const sc = STATUS_COR[h?.status || (p.cf_tunnel_id ? 'desconhecido' : 'inactive')];
                  return (
                    <div key={p.id} className="border border-gray-200 rounded-xl p-4 hover:bg-gray-50 transition-colors">
                      <div className="flex items-start justify-between gap-3">
                        {/* Info */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <span className="font-semibold text-gray-900 text-sm">{p.nome}</span>
                            {p.principal && (
                              <span className="text-xs bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded font-medium">principal</span>
                            )}
                            {p.aplicacao === 'petshop_web' && (
                              <span className="text-xs bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded font-medium">petshop web</span>
                            )}
                            {p.produto && p.produto !== 'mvc_logidoc' && (
                              <span className="text-xs bg-teal-100 text-teal-700 px-1.5 py-0.5 rounded font-medium">
                                {p.produto === 'petshop_api' ? 'PetShop_API' : 'LogiDoc_API_REST'}
                              </span>
                            )}
                            <span className="text-xs bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded font-mono">
                              :{p.porta_local} {p.protocolo}
                            </span>
                            <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${p.ativo ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                              {p.ativo ? 'Ativa' : 'Desativada'}
                            </span>
                          </div>

                          {p.cf_tunnel_id ? (
                            <>
                              {!p.ativo ? (
                                <div className="mb-1 text-xs text-red-700">
                                  Fora da internet. Clique em <b>Ativar</b> para voltar; o serviço no cliente inicia em até 1 hora.
                                </div>
                              ) : (
                              <div className="flex items-center gap-2 mb-1">
                                <span className={`inline-flex items-center gap-1 text-xs font-medium ${sc.text}`}>
                                  <span className={`w-2 h-2 rounded-full ${sc.dot} ${h?.status === 'healthy' ? 'animate-pulse' : ''}`} />
                                  {sc.label}
                                  {h?.connections !== undefined && h.connections > 0 && (
                                    <span className="text-gray-400 ml-1">· {h.connections} {h.connections !== 1 ? 'conexões' : 'conexão'}</span>
                                  )}
                                </span>
                              </div>
                              )}
                              <code className="text-xs text-indigo-600 truncate block">{p.backend_url}</code>
                              {p.ativo && testeResultado[p.id] && (
                                !('alcancavel' in testeResultado[p.id]) ? (
                                  <div className="mt-1 text-xs text-red-600">
                                    🧪 Falha ao testar: {(testeResultado[p.id] as { erro: string }).erro}
                                  </div>
                                ) : (
                                  (() => {
                                    const t = testeResultado[p.id] as TesteTunnel;
                                    if (!t.alcancavel) {
                                      if (t.etapa === 'credenciais') {
                                        return (
                                          <div className="mt-1 text-xs text-amber-600">
                                            🧪 ⚠ {t.erro}
                                          </div>
                                        );
                                      }
                                      return (
                                        <div className="mt-1 text-xs text-red-600">
                                          🧪 ✗ Não respondeu: {t.erro}
                                        </div>
                                      );
                                    }
                                    const status = t.http_status ?? 0;
                                    if (t.etapa === 'token') {
                                      return (
                                        <div className="mt-1 text-xs text-amber-600">
                                          🧪 ⚠ {t.erro} (HTTP {status} em {t.tempo_ms}ms)
                                        </div>
                                      );
                                    }
                                    if (status >= 500) {
                                      return (
                                        <div className="mt-1 text-xs text-red-600">
                                          🧪 ✗ Tunnel não alcança a API local (HTTP {status} em {t.tempo_ms}ms — cloudflared não conseguiu falar com o serviço)
                                        </div>
                                      );
                                    }
                                    if (status === 404) {
                                      // Token ja emitido e aceito nesta etapa (senao teria caido no
                                      // ramo etapa==='token' acima) -- ja prova tunnel + credenciais
                                      // OK. 404 aqui so' significa que essa instalacao roda uma versao
                                      // anterior a rota /api (GetVersao), nao um problema real.
                                      return (
                                        <div className="mt-1 text-xs text-green-700">
                                          🧪 ✓ Token emitido e aceito em {t.tempo_ms}ms (tunnel + credenciais OK — versão instalada não expõe /api, comum em builds mais antigos)
                                        </div>
                                      );
                                    }
                                    if (status >= 400) {
                                      return (
                                        <div className="mt-1 text-xs text-amber-600">
                                          🧪 ⚠ API respondeu HTTP {status} em {t.tempo_ms}ms (tunnel OK, mas o caminho testado retornou erro)
                                        </div>
                                      );
                                    }
                                    return (
                                      <div className="mt-1 text-xs text-green-700">
                                        🧪 ✓ Respondeu HTTP {status} em {t.tempo_ms}ms (fim-a-fim: tunnel + token + endpoint validados)
                                      </div>
                                    );
                                  })()
                                )
                              )}
                            </>
                          ) : (
                            <span className="text-xs text-gray-400 italic">tunnel não criado</span>
                          )}
                          {/* Status do equipamento registrado */}
                          <div className="mt-1.5 flex items-center gap-1.5">
                            {p.machine_id ? (
                              <span className="inline-flex items-center gap-1 text-xs text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                🖥 Máquina registrada
                                <span className="font-mono text-amber-500">…{p.machine_id.slice(-8)}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs text-gray-400 bg-gray-50 border border-gray-200 px-1.5 py-0.5 rounded">
                                🖥 Livre para instalação
                              </span>
                            )}
                          </div>
                          {/* Teste local das portas (feito pelo CloudflaredService dentro do cliente) */}
                          {p.ativo && p.teste_local_em && p.teste_local && p.teste_local.length > 0 && (
                            <div className="mt-1.5 space-y-0.5">
                              {p.teste_local.map((r, i) => (
                                <div key={i} className={`text-xs ${r.ok ? 'text-green-700' : 'text-red-600'}`}
                                     title={r.erro || undefined}>
                                  🏠 {r.ok ? '✓' : '✗'} Teste local {r.nome} :{r.porta}
                                  {r.ok
                                    ? <> — login OK{r.tempo_ms != null && <> em {r.tempo_ms}ms</>}</>
                                    : <> — {r.erro || `falhou (${r.etapa})`}</>}
                                </div>
                              ))}
                              <div className="text-[11px] text-gray-400">
                                feito pelo CloudflaredService na máquina do cliente · {tempoRelativo(p.teste_local_em)}
                              </div>
                            </div>
                          )}
                          {/* Teste final pelo tunnel (pedido pelo CloudflaredService depois de instalar) */}
                          {p.ativo && p.teste_tunnel_em && p.teste_tunnel && (
                            <div className={`mt-1 text-xs ${p.teste_tunnel_ok ? 'text-green-700' : 'text-red-600'}`}>
                              🌐 {p.teste_tunnel_ok ? '✓' : '✗'} Teste pelo túnel
                              {p.teste_tunnel_ok
                                ? <> — {p.teste_tunnel.nota || `login OK${p.teste_tunnel.tempo_ms != null ? ` em ${p.teste_tunnel.tempo_ms}ms` : ''}`}</>
                                : <> — {p.teste_tunnel.erro}</>}
                              <span className="text-gray-400"> · {tempoRelativo(p.teste_tunnel_em)}</span>
                            </div>
                          )}
                          {/* Versão ativa do MVC_LOGIDOC (reportada pelo CloudflaredService) */}
                          {p.versao_atual && (
                            <div className="mt-1.5">
                              <span className="inline-flex items-center gap-1 text-xs text-sky-700 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded">
                                📦 v{p.versao_atual}
                                {p.versao_reportada_em && (
                                  <span className="text-sky-400">· {tempoRelativo(p.versao_reportada_em)}</span>
                                )}
                              </span>
                            </div>
                          )}
                          {/* Fase 3 — agendamento de atualização */}
                          {p.versao_alvo && p.versao_alvo !== p.versao_atual && (
                            <div className="mt-1.5">
                              <span className={`inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded border ${
                                (p.atualizacao_tentativas_falhas || 0) >= 3
                                  ? 'text-red-700 bg-red-50 border-red-200'
                                  : 'text-violet-700 bg-violet-50 border-violet-200'
                              }`}>
                                📅 alvo v{p.versao_alvo} · janela {(p.atualizacao_janela_inicio || '').slice(0, 5)}–{(p.atualizacao_janela_fim || '').slice(0, 5)}
                                {(p.atualizacao_tentativas_falhas || 0) > 0 && (
                                  <span> · {p.atualizacao_tentativas_falhas} falha{p.atualizacao_tentativas_falhas !== 1 ? 's' : ''}
                                    {(p.atualizacao_tentativas_falhas || 0) >= 3 ? ' (parado, precisa reagendar)' : ''}
                                  </span>
                                )}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Ações */}
                        <div className="flex flex-col gap-1.5 shrink-0">
                          <button onClick={() => abrirEditarPorta(p)}
                            className="px-2.5 py-1 text-xs bg-gray-100 text-gray-700 rounded hover:bg-gray-200 transition-colors whitespace-nowrap">
                            ✏ Editar
                          </button>
                          <button onClick={() => alternarAtivoPorta(p)} disabled={salvando}
                            title={p.ativo ? 'Tira o endereço da internet e para o serviço no cliente' : 'Volta o endereço para a internet e inicia o serviço no cliente'}
                            className={`px-2.5 py-1 text-xs rounded transition-colors disabled:opacity-50 whitespace-nowrap ${
                              p.ativo
                                ? 'bg-red-50 text-red-600 hover:bg-red-100'
                                : 'bg-emerald-600 text-white hover:bg-emerald-700'
                            }`}>
                            {p.ativo ? 'Desativar' : 'Ativar'}
                          </button>
                          {!p.cf_tunnel_id ? (
                            <button onClick={() => criarTunnelPorta(p)} disabled={salvando}
                              className="px-2.5 py-1 text-xs bg-orange-500 text-white rounded hover:bg-orange-600 transition-colors disabled:opacity-50 whitespace-nowrap">
                              ▶ Criar tunnel
                            </button>
                          ) : (
                            <>
                              <button onClick={() => testarPorta(p)} disabled={!p.ativo || !!testando[p.id]}
                                title={p.ativo ? undefined : 'Ative a porta para testar'}
                                className="px-2.5 py-1 text-xs bg-cyan-100 text-cyan-700 rounded hover:bg-cyan-200 transition-colors disabled:opacity-50 whitespace-nowrap">
                                {testando[p.id] ? '🧪 Testando...' : '🧪 Testar'}
                              </button>
                              <button onClick={() => abrirAgendamento(p)}
                                className="px-2.5 py-1 text-xs bg-violet-100 text-violet-700 rounded hover:bg-violet-200 transition-colors whitespace-nowrap">
                                📅 Agendar atualização
                              </button>
                              <button onClick={() => verInstalar(p)}
                                className="px-2.5 py-1 text-xs bg-green-100 text-green-700 rounded hover:bg-green-200 transition-colors whitespace-nowrap">
                                📋 Instalar
                              </button>
                              <button onClick={() => downloadIniInstalador(p)}
                                title="Baixar CLOUDFLARED_BACKEND.INI com setup_token para distribuir ao cliente"
                                className="px-2.5 py-1 text-xs bg-teal-100 text-teal-700 rounded hover:bg-teal-200 transition-colors whitespace-nowrap">
                                ⬇ INI Instalador
                              </button>
                              <button onClick={() => abrirCredenciais(p)}
                                className="px-2.5 py-1 text-xs bg-purple-100 text-purple-700 rounded hover:bg-purple-200 transition-colors whitespace-nowrap">
                                🔒 Credenciais
                              </button>
                            </>
                          )}
                          {p.cf_tunnel_id && (
                            <button onClick={() => removerTunnelPorta(p)} disabled={salvando}
                              className="px-2.5 py-1 text-xs bg-red-50 text-red-600 rounded hover:bg-red-100 transition-colors">
                              Remover tunnel
                            </button>
                          )}
                          {!p.cf_tunnel_id && (
                            <button onClick={() => removerPorta(p)} disabled={salvando}
                              className="px-2.5 py-1 text-xs bg-gray-100 text-gray-500 rounded hover:bg-gray-200 transition-colors">
                              Excluir porta
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end mt-5">
              <button onClick={() => setModal(null)} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700">Fechar</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Nova Porta ─────────────────────────────────────── */}
      {modal === 'nova-porta' && empresaSel && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-4">{portaEditando ? 'Editar porta' : 'Nova porta'}</h2>

            {/* Preview do hostname que será gerado */}
            {formPorta.porta_local && (
              <div className="mb-3 px-3 py-2 bg-indigo-50 border border-indigo-100 rounded-lg text-xs text-indigo-700">
                URL pública:&nbsp;
                <code className="font-mono">
                  https://{empresaSel.cnpj.substring(0, 8)}{formPorta.principal ? '' : `-p${formPorta.porta_local}`}.logidoc.work
                </code>
                {!portaEditando && portas.some(p => p.cf_tunnel_id) && (
                  <span className="block mt-1 text-indigo-500">Será adicionado ao tunnel existente desta empresa.</span>
                )}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Aplicação <span className="font-normal text-gray-400">(sugere porta e opções abaixo)</span>
                </label>
                <select value={aplicacaoPorta} onChange={e => selecionarAplicacaoPorta(e.target.value as typeof aplicacaoPorta)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                  <option value="mvc_logidoc">MVC_LOGIDOC</option>
                  <option value="petshop_api">PetShop_API</option>
                  <option value="petshop_multicanal">PetShop Multicanal (local + web)</option>
                  <option value="logidoc_api_rest">LogiDoc_API_REST</option>
                  <option value="outros">Outros (VNC, RDP, etc.)</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Nome do serviço</label>
                <input value={formPorta.nome} onChange={e => setFormPorta(f => ({ ...f, nome: e.target.value }))}
                  placeholder="ex: API Delphi, VNC, RDP..."
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
              </div>
              <div className="flex gap-2">
                <div className="flex-1">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Porta local</label>
                  <input type="number" value={formPorta.porta_local} disabled={!!portaEditando}
                    onChange={e => setFormPorta(f => ({ ...f, porta_local: e.target.value }))}
                    title={portaEditando ? 'Porta local não pode ser alterada depois de criada — exclua e crie uma nova se precisar mudar.' : undefined}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-gray-100 disabled:text-gray-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Protocolo</label>
                  <select value={formPorta.protocolo} onChange={e => setFormPorta(f => ({ ...f, protocolo: e.target.value }))}
                    className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                    <option value="http">HTTP</option>
                    <option value="https">HTTPS (túnel → localhost)</option>
                    <option value="tcp">TCP</option>
                    <option value="ssh">SSH</option>
                  </select>
                </div>
              </div>
              {formPorta.protocolo === 'https' && (
                <p className="text-xs text-gray-400 -mt-1.5">
                  Só afeta a ligação interna do Cloudflare Tunnel até <code>localhost</code> nesta
                  máquina (aceita o certificado autoassinado do servidor local, <code>noTLSVerify</code>) —
                  quem acessa pela internet sempre vê o certificado oficial da Cloudflare em{' '}
                  <code>https://...logidoc.work</code>. O acesso HTTPS direto pela rede local (sem passar
                  pelo túnel) usa outro certificado, real e emitido automaticamente via Let&apos;s Encrypt
                  (Cloudflare DNS-01) — não depende desta opção.
                </p>
              )}
              <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                <input type="checkbox" checked={formPorta.principal}
                  onChange={e => setFormPorta(f => ({ ...f, principal: e.target.checked }))}
                  className="rounded border-gray-300" />
                Marcar como backend principal da empresa
              </label>
              <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                <input type="checkbox" checked={formPorta.aplicacao === 'petshop_web'}
                  onChange={e => setFormPorta(f => ({ ...f, aplicacao: e.target.checked ? 'petshop_web' : 'giro_web' }))}
                  className="rounded border-gray-300" />
                Backend para aplicação PetShop web
              </label>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => { setPortaEditando(null); setModal('portas'); }} className="px-4 py-2 text-sm text-gray-600">Cancelar</button>
              <button onClick={portaEditando ? salvarEdicaoPorta : adicionarPorta}
                disabled={salvando || !formPorta.nome || !formPorta.porta_local}
                className="px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 disabled:opacity-50">
                {salvando ? 'Salvando...' : (portaEditando ? 'Salvar alterações' : 'Adicionar')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Atualização do MonitorGiro ────────────────────── */}
      {modal === 'agendar-giro' && empresaSel && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-1">Atualizar MonitorGiro</h2>
            <p className="text-sm text-gray-500 mb-1">{empresaSel.razao_social}</p>
            <p className="text-sm text-gray-500 mb-4">
              Versão atual: <code className="bg-gray-100 px-1 rounded">{empresaSel.monitor_giro_versao || '—'}</code>
              {empresaSel.monitor_giro_versao_alvo && (
                <> · alvo atual: <code className="bg-gray-100 px-1 rounded">{empresaSel.monitor_giro_versao_alvo}</code>
                  {(empresaSel.monitor_giro_tentativas_falhas ?? 0) > 0 && (
                    <span className="text-amber-600"> ({empresaSel.monitor_giro_tentativas_falhas}/3 falhas)</span>
                  )}
                </>
              )}
            </p>
            <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs px-3 py-2.5 rounded-lg mb-4">
              O serviço MonitorGiro é parado durante a troca. Se o giro, a correlação ou o sweep estiverem rodando,
              a troca espera terminar (trava de execução do MonitorGiro). Evite janelas entre 23h e 6h, quando
              essas rotinas rodam.
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Versão alvo</label>
                <select value={formAgendamento.versaoAlvo} onChange={e => setFormAgendamento(f => ({ ...f, versaoAlvo: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500">
                  <option value="">Selecione uma versão...</option>
                  {releases.filter(r => r.produto === 'monitor_giro').map(r => (
                    <option key={r.id} value={r.versao}>v{r.versao}{r.changelog ? ` — ${r.changelog.slice(0, 40)}` : ''}</option>
                  ))}
                </select>
                {releases.filter(r => r.produto === 'monitor_giro').length === 0 && (
                  <p className="text-xs text-gray-400 mt-1">Nenhuma versão do MonitorGiro publicada — envie em Versões.</p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Janela — início</label>
                  <input type="time" value={formAgendamento.janelaInicio}
                    onChange={e => setFormAgendamento(f => ({ ...f, janelaInicio: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Janela — fim</label>
                  <input type="time" value={formAgendamento.janelaFim}
                    onChange={e => setFormAgendamento(f => ({ ...f, janelaFim: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
              </div>
              <p className="text-xs text-gray-400">
                Todo dia, dentro dessa janela, o CloudflaredService tenta atualizar até conseguir. Depois de 3 tentativas
                falhas ele para sozinho e espera você reagendar (reagendar zera o contador).
              </p>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              {empresaSel.monitor_giro_versao_alvo && (
                <button onClick={cancelarAgendamentoGiro} disabled={agendando}
                  title="Remove a versão alvo e a janela — o CloudflaredService para de tentar a partir da próxima sincronização (reinício ou ~1h)"
                  className="mr-auto px-3 py-2 text-sm text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50">
                  Cancelar agendamento
                </button>
              )}
              <button onClick={() => setModal('portas')} className="px-4 py-2 text-sm text-gray-600">Fechar</button>
              <button onClick={salvarAgendamentoGiro} disabled={agendando || !formAgendamento.versaoAlvo}
                className="px-4 py-2 bg-teal-600 text-white text-sm font-medium rounded-lg hover:bg-teal-700 disabled:opacity-50">
                {agendando ? 'Agendando...' : 'Agendar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Autoatualização do CloudflaredService ─────────── */}
      {modal === 'agendar-servico' && empresaSel && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-1">Atualizar CloudflaredService</h2>
            <p className="text-sm text-gray-500 mb-1">{empresaSel.razao_social}</p>
            <p className="text-sm text-gray-500 mb-4">
              Versão atual: <code className="bg-gray-100 px-1 rounded">{empresaSel.cloudflared_versao || '—'}</code>
              {empresaSel.cloudflared_versao_alvo && (
                <> · alvo atual: <code className="bg-gray-100 px-1 rounded">{empresaSel.cloudflared_versao_alvo}</code>
                  {(empresaSel.cloudflared_tentativas_falhas ?? 0) > 0 && (
                    <span className="text-amber-600"> ({empresaSel.cloudflared_tentativas_falhas}/3 falhas)</span>
                  )}
                </>
              )}
            </p>
            <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs px-3 py-2.5 rounded-lg mb-4">
              Na troca, o serviço é reiniciado: o tunnel (e o acesso remoto às APIs) fica fora do ar por
              ~15–30 segundos. Um ajudante confere se a versão nova subiu e, se não subir, volta a anterior sozinho.
            </div>
            {empresaSel.cloudflared_versao && compararVersao(empresaSel.cloudflared_versao, '1.1.1.31') < 0 && (
              <div className="bg-red-50 border border-red-200 text-red-700 text-xs px-3 py-2.5 rounded-lg mb-4">
                Este cliente está na v{empresaSel.cloudflared_versao}: a autoatualização só existe a partir da
                <strong> 1.1.1.31</strong>. O agendamento fica salvo, mas a primeira atualização precisa ser manual.
              </div>
            )}
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Versão alvo</label>
                <select value={formAgendamento.versaoAlvo} onChange={e => setFormAgendamento(f => ({ ...f, versaoAlvo: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500">
                  <option value="">Selecione uma versão...</option>
                  {releases.filter(r => r.produto === 'cloudflared_service').map(r => (
                    <option key={r.id} value={r.versao}>v{r.versao}{r.changelog ? ` — ${r.changelog.slice(0, 40)}` : ''}</option>
                  ))}
                </select>
                {releases.filter(r => r.produto === 'cloudflared_service').length === 0 && (
                  <p className="text-xs text-gray-400 mt-1">Nenhuma versão do CloudflaredService publicada — envie em Versões.</p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Janela — início</label>
                  <input type="time" value={formAgendamento.janelaInicio}
                    onChange={e => setFormAgendamento(f => ({ ...f, janelaInicio: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Janela — fim</label>
                  <input type="time" value={formAgendamento.janelaFim}
                    onChange={e => setFormAgendamento(f => ({ ...f, janelaFim: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
              </div>
              <p className="text-xs text-gray-400">
                Todo dia, dentro dessa janela, o serviço tenta se atualizar até conseguir. Depois de 3 tentativas
                falhas ele para sozinho e espera você reagendar (reagendar zera o contador).
              </p>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              {empresaSel.cloudflared_versao_alvo && (
                <button onClick={cancelarAgendamentoServico} disabled={agendando}
                  title="Remove a versão alvo e a janela — o serviço para de tentar a partir da próxima sincronização (reinício ou ~1h)"
                  className="mr-auto px-3 py-2 text-sm text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50">
                  Cancelar agendamento
                </button>
              )}
              <button onClick={() => setModal('portas')} className="px-4 py-2 text-sm text-gray-600">Fechar</button>
              <button onClick={salvarAgendamentoServico} disabled={agendando || !formAgendamento.versaoAlvo}
                className="px-4 py-2 bg-violet-600 text-white text-sm font-medium rounded-lg hover:bg-violet-700 disabled:opacity-50">
                {agendando ? 'Agendando...' : 'Agendar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Agendar Atualização (Fase 3) ───────────────────── */}
      {modal === 'agendar-atualizacao' && portaAgendar && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-1">Agendar atualização — {portaAgendar.nome}</h2>
            <p className="text-sm text-gray-500 mb-4">
              Versão atual: <code className="bg-gray-100 px-1 rounded">{portaAgendar.versao_atual || '—'}</code>
            </p>
            <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs px-3 py-2.5 rounded-lg mb-4">
              Sem checagem de requisição em andamento — a troca acontece assim que o horário chegar,
              sem esperar nenhuma operação terminar. Escolha uma janela de horário em que o cliente
              realmente não usa o sistema.
            </div>
            {portaAgendar.produto === 'petshop_api' && (
              <div className="bg-sky-50 border border-sky-200 text-sky-800 text-xs px-3 py-2.5 rounded-lg mb-4">
                Atualização automática do PetShop_API exige CloudflaredService <strong>1.1.1.26 ou superior</strong> e
                o serviço <code className="bg-sky-100 px-1 rounded">PetShopAPI</code> instalado na máquina do cliente.
                Em versões anteriores do CloudflaredService o agendamento fica salvo, mas só é aplicado pelo botão
                &quot;Atualizar PetShop_API Agora&quot; do instalador.
              </div>
            )}
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Versão alvo</label>
                <select value={formAgendamento.versaoAlvo} onChange={e => setFormAgendamento(f => ({ ...f, versaoAlvo: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500">
                  <option value="">Selecione uma versão...</option>
                  {releases.filter(r => r.produto === (portaAgendar?.produto || 'mvc_logidoc')).map(r => (
                    <option key={r.id} value={r.versao}>v{r.versao}{r.changelog ? ` — ${r.changelog.slice(0, 40)}` : ''}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Janela — início</label>
                  <input type="time" value={formAgendamento.janelaInicio}
                    onChange={e => setFormAgendamento(f => ({ ...f, janelaInicio: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Janela — fim</label>
                  <input type="time" value={formAgendamento.janelaFim}
                    onChange={e => setFormAgendamento(f => ({ ...f, janelaFim: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
              </div>
              <p className="text-xs text-gray-400">
                Todo dia, dentro dessa janela, o CloudflaredService tenta atualizar até conseguir.
                Depois de 3 tentativas falhas seguidas, ele para sozinho e espera você reagendar.
              </p>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              {portaAgendar.versao_alvo && (
                <button onClick={cancelarAgendamento} disabled={agendando}
                  title="Remove a versão alvo e a janela — o CloudflaredService para de tentar a partir da próxima sincronização (reinício ou ~1h)"
                  className="mr-auto px-3 py-2 text-sm text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50">
                  Cancelar agendamento
                </button>
              )}
              <button onClick={() => setModal('portas')} className="px-4 py-2 text-sm text-gray-600">Fechar</button>
              <button onClick={salvarAgendamento} disabled={agendando || !formAgendamento.versaoAlvo}
                className="px-4 py-2 bg-violet-600 text-white text-sm font-medium rounded-lg hover:bg-violet-700 disabled:opacity-50">
                {agendando ? 'Agendando...' : 'Agendar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Perfil de Provisionamento (Fase 6a) ────────────── */}
      {modal === 'perfil-provisionamento' && empresaPerfil && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-bold text-gray-900 mb-1">Perfil de instalação — {empresaPerfil.razao_social}</h2>
            <p className="text-sm text-gray-500 mb-4">
              Dados que hoje só existem no <code className="bg-gray-100 px-1 rounded">path.ini</code> da máquina do cliente.
              Cadastrar aqui antes da visita técnica é o que vai permitir, no futuro, gerar a instalação sem o
              técnico precisar digitar esses valores.
            </p>
            {carregandoPerfil ? (
              <div className="py-8 text-center text-gray-400 text-sm">Carregando...</div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Host Firebird</label>
                    <input value={formPerfil.firebird_host} onChange={e => setFormPerfil(f => ({ ...f, firebird_host: e.target.value }))}
                      placeholder="127.0.0.1"
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Filial padrão</label>
                    <input value={formPerfil.cod_filial_padrao} onChange={e => setFormPerfil(f => ({ ...f, cod_filial_padrao: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Caminho do banco (.FDB)</label>
                  <input value={formPerfil.firebird_caminho_fdb} onChange={e => setFormPerfil(f => ({ ...f, firebird_caminho_fdb: e.target.value }))}
                    placeholder="E:\cliente\pasta\LOGICBOXMULTI.FDB"
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Usuário Firebird</label>
                    <input value={formPerfil.firebird_usuario} onChange={e => setFormPerfil(f => ({ ...f, firebird_usuario: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Senha Firebird</label>
                    <input value={formPerfil.firebird_senha} onChange={e => setFormPerfil(f => ({ ...f, firebird_senha: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Licença</label>
                  <input value={formPerfil.licenca} onChange={e => setFormPerfil(f => ({ ...f, licenca: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Observações</label>
                  <textarea value={formPerfil.observacoes} onChange={e => setFormPerfil(f => ({ ...f, observacoes: e.target.value }))}
                    rows={2}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs px-3 py-2.5 rounded-lg">
                  Estes campos, incluindo a senha do Firebird, ficam em texto plano no banco — mesmo padrão já usado
                  hoje para as demais credenciais operacionais desta plataforma (senha da API, chave de instalador).
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setModal(null)} className="px-4 py-2 text-sm text-gray-600">Cancelar</button>
              <button onClick={salvarPerfilProvisionamento} disabled={salvandoPerfil || carregandoPerfil}
                className="px-4 py-2 bg-sky-600 text-white text-sm font-medium rounded-lg hover:bg-sky-700 disabled:opacity-50">
                {salvandoPerfil ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Instalar ───────────────────────────────────────── */}
      {modal === 'instalar' && instalar && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-xl p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-1">Instalar tunnel — {instalar.nome}</h2>

            <div className="space-y-4">
              {/* Setup token do serviço Windows */}
              {setupToken && (
                <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
                  <p className="text-xs font-semibold text-blue-800 mb-1">Token de Instalação (Serviço Windows) — uso único</p>
                  <p className="text-xs text-blue-600 mb-2">
                    Expira em {setupToken.expiraEmMinutos >= 60 ? `${setupToken.expiraEmMinutos / 60}h` : `${setupToken.expiraEmMinutos} min`} ou na primeira autenticação, o que ocorrer primeiro.
                    {setupToken.travadoAoEquipamento
                      ? ' 🔒 Travado ao equipamento informado — não funciona em outro computador.'
                      : ' ⚠ Não travado a um equipamento — vale para o computador que apresentar primeiro.'}
                  </p>

                  <div className="bg-white border-2 border-blue-300 rounded-lg p-3 mb-3">
                    <p className="text-xs font-semibold text-blue-700 mb-1">Código de ativação — dite por telefone/WhatsApp</p>
                    <p className="text-xs text-gray-500 mb-2">
                      No instalador, o cliente clica em &quot;Já tenho um código de ativação&quot; e digita este código. Sem download de arquivo.
                    </p>
                    <div className="relative">
                      <code className="block text-center text-2xl font-bold tracking-[0.3em] bg-blue-900 text-blue-100 rounded px-3 py-3 pr-16">
                        {setupToken.pairingCode}
                      </code>
                      <button onClick={() => copiar(setupToken.pairingCode)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-xs bg-blue-700 hover:bg-blue-600 text-white px-2 py-1 rounded">Copiar</button>
                    </div>
                  </div>

                  <details className="text-xs text-blue-700">
                    <summary className="cursor-pointer select-none">Alternativa: token completo / comando manual</summary>
                    <div className="relative mt-2">
                      <code className="block text-xs bg-blue-900 text-blue-200 rounded px-3 py-2 break-all pr-16">{setupToken.token}</code>
                      <button onClick={() => copiar(setupToken.token)}
                        className="absolute right-2 top-1.5 text-xs bg-blue-700 hover:bg-blue-600 text-white px-2 py-1 rounded">Copiar</button>
                    </div>
                    <p className="text-blue-700 mt-2">Comando de instalação:</p>
                    <div className="relative mt-1">
                      <code className="block text-xs bg-gray-900 text-green-400 rounded px-3 py-2 break-all pr-16">
                        {`CloudflaredService.exe /install --setup-token ${setupToken.token} --cnpj ${empresaSel?.cnpj}`}
                      </code>
                      <button onClick={() => copiar(`CloudflaredService.exe /install --setup-token ${setupToken.token} --cnpj ${empresaSel?.cnpj}`)}
                        className="absolute right-2 top-1.5 text-xs bg-gray-700 hover:bg-gray-600 text-white px-2 py-1 rounded">Copiar</button>
                    </div>
                  </details>
                </div>
              )}

              <div>
                <p className="text-xs font-medium text-gray-500 mb-1">URL pública gerada</p>
                <code className="block text-xs text-indigo-700 bg-indigo-50 border border-indigo-100 rounded px-3 py-2 break-all">{instalar.backend_url}</code>
              </div>

              <p className="text-xs text-gray-500">Instalação direta via cloudflared (alternativa ao serviço Windows):</p>
              {[
                { label: 'Windows (Administrador)', cmd: instalar.instalar_windows, icon: '🪟' },
                { label: 'Linux / Mac',             cmd: instalar.instalar_linux,   icon: '🐧' },
              ].map(({ label, cmd, icon }) => (
                <div key={label}>
                  <p className="text-xs font-medium text-gray-500 mb-1">{icon} {label}</p>
                  <div className="relative">
                    <code className="block text-xs bg-gray-900 text-green-400 rounded px-3 py-2.5 break-all leading-5 pr-16">{cmd}</code>
                    <button onClick={() => copiar(cmd)}
                      className="absolute right-2 top-2 text-xs bg-gray-700 hover:bg-gray-600 text-white px-2 py-1 rounded transition-colors">
                      Copiar
                    </button>
                  </div>
                </div>
              ))}

              <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 text-xs text-yellow-800">
                Para <strong>desinstalar</strong>: execute <code className="bg-yellow-100 px-1 rounded">{instalar.desinstalar}</code> na máquina do cliente antes de remover o tunnel aqui.
              </div>
            </div>

            <div className="flex justify-end mt-5">
              <button onClick={() => { setModal(empresaSel ? 'portas' : null); setSetupToken(null); }}
                className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800">
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Credenciais API ────────────────────────────────── */}
      {/* ── Modal INI Padrão ─────────────────────────────────────── */}
      {modal === 'ini-padrao' && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-1">INI do Instalador</h2>
            <p className="text-sm text-gray-500 mb-4">Distribua o arquivo <code className="text-xs bg-gray-100 px-1 rounded">CLOUDFLARED_BACKEND.INI</code> junto com o CloudflaredService.exe.</p>

            {/* Chave plain text */}
            <div className="mb-4">
              <label className="block text-xs font-semibold text-gray-600 mb-1">
                Chave de instalação <span className="font-normal text-gray-400">(INSTALLER_API_KEY — plain text)</span>
              </label>
              <div className="flex gap-2">
                <input readOnly value={installerKey}
                  className="flex-1 px-3 py-2 border border-gray-200 rounded-lg text-sm font-mono bg-gray-50 text-gray-800 select-all" />
                <button onClick={() => { navigator.clipboard.writeText(installerKey); }}
                  className="px-3 text-xs border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50">
                  Copiar
                </button>
              </div>
            </div>

            {/* Preview INI com chave encriptada */}
            <div className="bg-gray-950 rounded-xl p-3 mb-4">
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs font-semibold text-gray-300">
                  <span className="text-yellow-300">CLOUDFLARED_BACKEND.INI</span>
                  <span className="ml-2 text-gray-500 font-normal">— chave criptografada com XOR (CryptStr)</span>
                </p>
                <button onClick={downloadIniPadrao}
                  className="text-xs bg-teal-700 hover:bg-teal-600 text-white px-2 py-0.5 rounded">
                  ↓ Download
                </button>
              </div>
              <pre className="text-xs text-green-400 whitespace-pre leading-5 select-all">{iniPadraoConteudo}</pre>
            </div>

            <div className="flex justify-end">
              <button onClick={() => setModal(null)} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800">Fechar</button>
            </div>
          </div>
        </div>
      )}

      {modal === 'credenciais' && portaCred && empresaSel && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6">
            <h2 className="text-lg font-bold text-gray-900 mb-1">Credenciais da API</h2>
            <p className="text-sm text-gray-500 mb-4">{portaCred.nome} · porta {portaCred.porta_local}</p>

            {/* Passo 1 – Usuário */}
            <div className="mb-3">
              <label className="block text-xs font-semibold text-gray-600 mb-1">Usuário</label>
              <input value={formCred.api_usuario}
                onChange={e => setFormCred(f => ({ ...f, api_usuario: e.target.value }))}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                placeholder="logidoc_api" />
            </div>

            {/* Senha atual — somente leitura, para uso em integrações */}
            {portaCred?.api_senha && (
              <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                <label className="block text-xs font-semibold text-amber-700 mb-1">
                  Senha atual <span className="font-normal text-amber-500">(plain text — use para integrações REST)</span>
                </label>
                <div className="flex gap-2">
                  <input readOnly value={portaCred.api_senha}
                    className="flex-1 px-3 py-2 border border-amber-300 rounded-lg text-sm font-mono bg-white text-gray-800 select-all" />
                  <button onClick={() => navigator.clipboard.writeText(portaCred.api_senha!)}
                    className="px-3 text-xs border border-amber-300 rounded-lg text-amber-700 hover:bg-amber-100">
                    Copiar
                  </button>
                </div>
              </div>
            )}

            {/* JWT Secret — somente leitura, para configurar no INI da API Delphi */}
            {portaCred?.giro_jwt_secret && (
              <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                <label className="block text-xs font-semibold text-amber-700 mb-1">
                  JWT Secret <span className="font-normal text-amber-500">(plain text — GIRO_JWT_SECRET no INI)</span>
                </label>
                <div className="flex gap-2">
                  <input readOnly value={portaCred.giro_jwt_secret}
                    className="flex-1 px-3 py-2 border border-amber-300 rounded-lg text-sm font-mono bg-white text-gray-800 select-all" />
                  <button onClick={() => navigator.clipboard.writeText(portaCred.giro_jwt_secret!)}
                    className="px-3 text-xs border border-amber-300 rounded-lg text-amber-700 hover:bg-amber-100">
                    Copiar
                  </button>
                </div>
              </div>
            )}

            {/* Passo 2 – Senha com gerador */}
            <div className="mb-4">
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-gray-600">
                  Senha
                  {portaCred.api_senha_set && !formCred.api_senha && (
                    <span className="ml-2 text-xs font-normal text-green-600">● senha configurada — deixe em branco para manter</span>
                  )}
                </label>
                <button onClick={gerarSenhaSegura}
                  className="text-xs bg-purple-100 hover:bg-purple-200 text-purple-700 font-medium px-2 py-0.5 rounded">
                  ✦ Gerar senha segura
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  type={mostrarSenha ? 'text' : 'password'}
                  value={formCred.api_senha}
                  onChange={e => atualizarSenha(e.target.value)}
                  className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-purple-500"
                  placeholder={portaCred.api_senha_set ? '(manter senha atual)' : 'Digite ou gere uma senha'} />
                <button onClick={() => setMostrarSenha(v => !v)}
                  className="px-3 text-xs border border-gray-300 rounded-lg text-gray-500 hover:bg-gray-50">
                  {mostrarSenha ? 'Ocultar' : 'Mostrar'}
                </button>
              </div>
            </div>

            {/* Passo 3 – INI gerado (formato varia por produto: PetShop_API lê
                API_PETSHOP.INI/[API]/SENHA_ENC — ver UService_Logidoc.pas — os
                demais seguem o formato histórico do MVC_LOGIDOC) */}
            {senhaEncriptada && (() => {
              const isPetshop = portaCred.produto === 'petshop_api';
              const nomeArquivo = isPetshop ? 'API_PETSHOP.INI' : 'API_LOGIDOC_HTTP.INI';
              const linhas = isPetshop
                ? [`[API]`, `USUARIO=${formCred.api_usuario}`, `SENHA_ENC=${senhaEncriptada}`]
                : [`[API_HTTP]`, `USUARIO_API=${formCred.api_usuario}`, `SENHA_API_HTTP=${senhaEncriptada}`, `API_HTTP=S`,
                    ...(jwtSecretEncriptado ? [`GIRO_JWT_SECRET_ENC=${jwtSecretEncriptado}`] : [])];
              return (
                <div className="bg-gray-950 rounded-xl p-3 mb-4">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-semibold text-gray-300">Arquivo <span className="text-yellow-300">{nomeArquivo}</span> — colocar na pasta do serviço</p>
                    <div className="flex gap-1">
                      <button
                        onClick={() => copiar(linhas.join('\n'))}
                        className="text-xs bg-gray-700 hover:bg-gray-600 text-white px-2 py-0.5 rounded">
                        Copiar
                      </button>
                      <button
                        onClick={() => {
                          const conteudo = linhas.join('\r\n') + '\r\n';
                          const blob = new Blob([conteudo], { type: 'text/plain' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = nomeArquivo;
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                        className="text-xs bg-green-700 hover:bg-green-600 text-white px-2 py-0.5 rounded">
                        ↓ Download
                      </button>
                    </div>
                  </div>
                  <pre className="text-xs text-green-400 whitespace-pre-wrap break-all leading-5 select-all overflow-x-auto">{linhas.join('\n')}</pre>
                  <p className="text-xs text-gray-500 mt-2">Salvar como <code className="text-gray-400">{nomeArquivo}</code> na mesma pasta do executável. Senha criptografada localmente.</p>
                  {isPetshop && (
                    <p className="text-xs text-amber-500 mt-1">
                      ⚠ Requer PetShop_API atualizado (lê SENHA_ENC além do SENHA em texto puro, com fallback — ver UService_Logidoc.pas).
                    </p>
                  )}
                </div>
              );
            })()}

            <div className="flex justify-end gap-2">
              <button onClick={() => setModal('portas')} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800">Fechar</button>
              <button onClick={salvarCredenciais} disabled={salvando || (!formCred.api_senha.trim() && !portaCred.api_senha_set)}
                className="px-4 py-2 bg-purple-600 text-white text-sm font-medium rounded-lg hover:bg-purple-700 disabled:opacity-50 transition-colors">
                {salvando ? 'Salvando…' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Excluir Empresa ────────────────────────────────── */}
      {modal === 'excluir-empresa' && empresaExcluir && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-red-700 mb-1">Excluir empresa</h2>
            <p className="text-sm text-gray-600 mb-4">
              Isso apaga <strong>{empresaExcluir.razao_social}</strong> permanentemente: tunnels na Cloudflare (DNS + conexões),
              portas, usuários do portal, dispositivos aprovados e registros de acesso desta empresa. Não pode ser desfeito.
            </p>
            <label className="block text-xs font-medium text-gray-600 mb-1">
              Digite o CNPJ <code className="bg-gray-100 px-1 rounded">{empresaExcluir.cnpj}</code> para confirmar:
            </label>
            <input value={confirmExcluirTexto} onChange={e => setConfirmExcluirTexto(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-red-500" />
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => { setModal(null); setEmpresaExcluir(null); }} className="px-4 py-2 text-sm text-gray-600">Cancelar</button>
              <button onClick={confirmarExcluirEmpresa} disabled={confirmExcluirTexto !== empresaExcluir.cnpj || excluindo}
                className="px-4 py-2 bg-red-600 text-white text-sm font-medium rounded-lg hover:bg-red-700 disabled:opacity-50">
                {excluindo ? 'Excluindo...' : 'Excluir definitivamente'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
