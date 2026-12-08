import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatInTimeZone } from 'date-fns-tz';
import api from '../../services/api';
import { Modal, Loading } from '../../components/ui';

interface AdRow {
  sourceId: string | null;
  headline: string | null;
  contacts: number;
  existingCustomers: number;
  converted: number;
  lost: number;
  salesCount: number;
  salesTotal: number;
}

interface AdsReport {
  startDate: string;
  endDate: string;
  totals: {
    contacts: number;
    existingCustomers: number;
    newLeads: number;
    converted: number;
    lost: number;
    salesCount: number;
    salesTotal: number;
    conversionRate: number;
  };
  ads: AdRow[];
}

const TZ = 'America/Sao_Paulo';
const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

const todaySP = () => formatInTimeZone(new Date(), TZ, 'yyyy-MM-dd');
const firstOfMonthSP = () => `${formatInTimeZone(new Date(), TZ, 'yyyy-MM')}-01`;

export const AdsReportModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const [startDate, setStartDate] = useState(firstOfMonthSP);
  const [endDate, setEndDate] = useState(todaySP);
  const validRange = !!startDate && !!endDate && startDate <= endDate;

  const { data, isLoading, isError } = useQuery<AdsReport>({
    queryKey: ['ads-report', startDate, endDate],
    queryFn: async () => (await api.get('/reports/ads', { params: { startDate, endDate } })).data,
    enabled: isOpen && validRange,
  });

  const t = data?.totals;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Relatório de Anúncios" size="3xl">
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm text-gray-600">
            De
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)}
              className="block h-[40px] px-3 border border-gray-200 rounded-lg text-sm" />
          </label>
          <label className="text-sm text-gray-600">
            Até
            <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)}
              className="block h-[40px] px-3 border border-gray-200 rounded-lg text-sm" />
          </label>
          {!validRange && <p className="text-sm text-red-600">Período inválido.</p>}
        </div>

        {isLoading ? (
          <Loading variant="skeleton" />
        ) : isError ? (
          <p className="text-sm text-red-600">Não foi possível carregar o relatório.</p>
        ) : t ? (
          <>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                { label: 'Contatos de anúncio', value: String(t.contacts), hint: t.existingCustomers ? `${t.existingCustomers} já eram clientes` : undefined },
                { label: 'Convertidos', value: String(t.converted) },
                { label: 'Perdidos', value: String(t.lost) },
                { label: 'Taxa de conversão', value: `${t.conversionRate.toLocaleString('pt-BR')}%`, hint: 'convertidos ÷ novos leads' },
                { label: 'Valor vendido', value: BRL.format(t.salesTotal), hint: `${t.salesCount} venda(s) VEN` },
              ].map(k => (
                <div key={k.label} className="rounded-lg border border-gray-200 bg-white p-3">
                  <p className="text-xs text-gray-500">{k.label}</p>
                  <p className="text-xl font-bold text-gray-900 tabular-nums">{k.value}</p>
                  {k.hint && <p className="text-[11px] text-gray-400">{k.hint}</p>}
                </div>
              ))}
            </div>

            {data!.ads.length === 0 ? (
              <p className="text-center text-sm text-gray-500 py-6">Nenhum contato chegou por anúncio neste período.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-background border-b border-gray-200">
                    <tr className="text-xs uppercase text-gray-600">
                      <th className="px-3 py-2 text-left font-semibold">Anúncio</th>
                      <th className="px-3 py-2 text-right font-semibold">Contatos</th>
                      <th className="px-3 py-2 text-right font-semibold">Já clientes</th>
                      <th className="px-3 py-2 text-right font-semibold">Convertidos</th>
                      <th className="px-3 py-2 text-right font-semibold">Perdidos</th>
                      <th className="px-3 py-2 text-right font-semibold">Vendas</th>
                      <th className="px-3 py-2 text-right font-semibold">Valor vendido</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data!.ads.map(a => (
                      <tr key={a.sourceId ?? 'sem-id'}>
                        <td className="px-3 py-2">
                          <p className="font-medium text-gray-900">{a.headline || 'Sem título'}</p>
                          <p className="text-[11px] text-gray-400">ID {a.sourceId || '—'}</p>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{a.contacts}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-500">{a.existingCustomers}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{a.converted}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{a.lost}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{a.salesCount}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-medium">{BRL.format(a.salesTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-[11px] text-gray-400">
              Origem = primeiro anúncio pelo qual o contato chegou. Vendas: só VEN não canceladas, no período e após a chegada (renegociações não entram).
            </p>
          </>
        ) : null}
      </div>
    </Modal>
  );
};
