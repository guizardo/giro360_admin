'use client';

// Código de instalação do CloudflaredService (autoprovisionamento).
// O técnico digita esse código no CloudflaredService (tela de instalação ou
// "CloudflaredService.exe /ativar CODIGO") e o serviço baixa e configura o resto.
import { useCallback, useEffect, useState } from 'react';
import { api, type CodigoInstalacao, type CodigoInstalacaoGerado } from '@/lib/api';

const STATUS: Record<CodigoInstalacao['status'], { cor: string; texto: string }> = {
  ativo:    { cor: 'bg-green-100 text-green-700',  texto: 'Aguardando uso' },
  usado:    { cor: 'bg-blue-100 text-blue-700',    texto: 'Usado' },
  revogado: { cor: 'bg-gray-100 text-gray-500',    texto: 'Revogado' },
  expirado: { cor: 'bg-amber-100 text-amber-700',  texto: 'Expirado' },
};

const VALIDADES = [
  { h: 24,  rotulo: '24 horas' },
  { h: 72,  rotulo: '3 dias' },
  { h: 168, rotulo: '7 dias' },
];

function dataHora(iso: string | null): string {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export default function CodigoInstalacaoModal({ cnpj, razaoSocial, onFechar }: {
  cnpj: string;
  razaoSocial: string;
  onFechar: () => void;
}) {
  const [lista, setLista]         = useState<CodigoInstalacao[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [validade, setValidade]   = useState(72);
  const [machineId, setMachineId] = useState('');
  const [gerado, setGerado]       = useState<CodigoInstalacaoGerado | null>(null);
  const [ocupado, setOcupado]     = useState(false);
  const [erro, setErro]           = useState('');
  const [copiado, setCopiado]     = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try { setLista(await api.listarCodigosInstalacao(cnpj)); }
    catch (e) { setErro((e as Error).message); }
    finally { setCarregando(false); }
  }, [cnpj]);

  useEffect(() => { carregar(); }, [carregar]);

  const abertos = lista.filter(c => c.status === 'ativo').length;

  async function gerar() {
    if (abertos > 0 && !confirm('Já existe um código aguardando uso. Gerar um novo invalida o anterior. Continuar?')) return;
    setOcupado(true); setErro(''); setCopiado(false);
    try {
      const r = await api.gerarCodigoInstalacao(cnpj, validade, machineId.trim() || undefined);
      setGerado(r);
      await carregar();
    } catch (e) { setErro((e as Error).message); }
    finally { setOcupado(false); }
  }

  async function revogar() {
    if (!confirm('Revogar os códigos ainda não usados desta empresa?')) return;
    setOcupado(true); setErro('');
    try {
      await api.revogarCodigosInstalacao(cnpj);
      setGerado(null);
      await carregar();
    } catch (e) { setErro((e as Error).message); }
    finally { setOcupado(false); }
  }

  function copiar(txt: string) {
    navigator.clipboard.writeText(txt).then(() => setCopiado(true)).catch(() => {});
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto">
        <h2 className="text-lg font-bold text-gray-900">Código de instalação</h2>
        <p className="text-sm text-gray-500">{razaoSocial}</p>
        <p className="text-xs text-gray-500 mt-2">
          Copie só o <b>CloudflaredService.exe</b> para a pasta <code>Logidoc_API</code> do cliente e informe este código na
          instalação. O serviço identifica a empresa, baixa os programas habilitados e o cloudflared, e sobe tudo sozinho.
        </p>

        {gerado ? (
          <div className="mt-4 rounded-xl border-2 border-indigo-200 bg-indigo-50 p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono text-2xl font-bold tracking-widest text-indigo-900 select-all">{gerado.codigo}</span>
              <button onClick={() => copiar(gerado.codigo)}
                className="px-3 py-1.5 text-xs bg-indigo-600 text-white rounded-lg hover:bg-indigo-700">
                {copiado ? '✓ Copiado' : 'Copiar'}
              </button>
            </div>
            <p className="text-xs text-indigo-800 mt-2">
              Válido até {dataHora(gerado.expira_em)}{gerado.travado_ao_equipamento ? ' · só nesse equipamento' : ''}.
            </p>
            <p className="text-xs text-indigo-800 mt-1">⚠ {gerado.aviso}</p>
            <p className="text-xs text-gray-600 mt-2">
              Linha de comando (como administrador): <code className="bg-white px-1 rounded">CloudflaredService.exe /ativar {gerado.codigo}</code>
            </p>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs text-gray-600">
              Validade
              <select value={validade} onChange={e => setValidade(Number(e.target.value))}
                className="mt-1 w-full border rounded-lg px-2 py-1.5 text-sm">
                {VALIDADES.map(v => <option key={v.h} value={v.h}>{v.rotulo}</option>)}
              </select>
            </label>
            <label className="text-xs text-gray-600">
              Travar a um equipamento (opcional)
              <input value={machineId} onChange={e => setMachineId(e.target.value)} placeholder="ID da máquina"
                className="mt-1 w-full border rounded-lg px-2 py-1.5 text-sm font-mono" />
            </label>
          </div>
        )}

        {erro && <p className="mt-3 text-sm text-red-600">{erro}</p>}

        <div className="flex flex-wrap gap-2 mt-4">
          {!gerado && (
            <button onClick={gerar} disabled={ocupado}
              className="px-4 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50">
              {ocupado ? 'Gerando...' : '🔑 Gerar código'}
            </button>
          )}
          {gerado && (
            <button onClick={() => { setGerado(null); setCopiado(false); }}
              className="px-4 py-2 text-sm bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200">
              Gerar outro
            </button>
          )}
          {abertos > 0 && (
            <button onClick={revogar} disabled={ocupado}
              className="px-4 py-2 text-sm bg-red-50 text-red-600 rounded-lg hover:bg-red-100 disabled:opacity-50">
              Revogar em aberto ({abertos})
            </button>
          )}
        </div>

        <h3 className="text-sm font-semibold text-gray-800 mt-6 mb-2">Histórico</h3>
        {carregando ? (
          <p className="text-xs text-gray-400">Carregando...</p>
        ) : lista.length === 0 ? (
          <p className="text-xs text-gray-400">Nenhum código gerado para esta empresa.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-gray-500 border-b">
                  <th className="py-1.5 pr-2">Código</th>
                  <th className="py-1.5 pr-2">Situação</th>
                  <th className="py-1.5 pr-2">Gerado</th>
                  <th className="py-1.5 pr-2">Validade</th>
                  <th className="py-1.5">Equipamento</th>
                </tr>
              </thead>
              <tbody>
                {lista.map(c => (
                  <tr key={c.id} className="border-b last:border-0 align-top">
                    <td className="py-1.5 pr-2 font-mono">…{c.codigo_sufixo}{c.travado_ao_equipamento && ' 🔒'}</td>
                    <td className="py-1.5 pr-2">
                      <span className={`px-1.5 py-0.5 rounded ${STATUS[c.status].cor}`}>{STATUS[c.status].texto}</span>
                    </td>
                    <td className="py-1.5 pr-2 text-gray-600">
                      {dataHora(c.created_at)}
                      {c.criado_por_nome && <div className="text-gray-400">{c.criado_por_nome}</div>}
                    </td>
                    <td className="py-1.5 pr-2 text-gray-600">{dataHora(c.expires_at)}</td>
                    <td className="py-1.5 text-gray-600">
                      {c.used_at ? (
                        <>
                          {c.hostname || '-'}{c.arquitetura && ` · ${c.arquitetura}`}
                          <div className="text-gray-400">{dataHora(c.used_at)}{c.versao_servico && ` · v${c.versao_servico}`}</div>
                        </>
                      ) : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex justify-end mt-5">
          <button onClick={onFechar} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700">Fechar</button>
        </div>
      </div>
    </div>
  );
}
