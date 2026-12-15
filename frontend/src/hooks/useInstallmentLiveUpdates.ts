import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import socket from '../services/socket';

/** Chaves de consulta das telas de Crediário e Cobrança que dependem do estado das parcelas. */
export const INSTALLMENT_QUERY_KEYS = [
  ['billing-records'],
  ['installments'],
  ['active-crediarios'],
  ['installments-stats'],
  ['installment-history'],
] as const;

export function refreshInstallmentQueries(queryClient: ReturnType<typeof useQueryClient>) {
  for (const queryKey of INSTALLMENT_QUERY_KEYS) {
    queryClient.invalidateQueries({ queryKey: [...queryKey] });
  }
}

/** Mensagem do 409 "parcela alterada por outro usuário" (ou null se o erro for outro). */
export function installmentConflictMessage(err: any): string | null {
  if (err?.response?.status !== 409) return null;
  return err.response?.data?.message || 'Esta parcela foi alterada por outro usuário. A tela foi atualizada; confira antes de lançar de novo.';
}

/**
 * Recarrega as listas de parcelas quando outro usuário dá baixa ou estorna (evento installment_updated).
 * Usado só nas telas de Crediário e Cobrança.
 */
export function useInstallmentLiveUpdates() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const onUpdated = () => refreshInstallmentQueries(queryClient);
    socket.connect();
    socket.on('installment_updated', onUpdated);
    return () => {
      socket.off('installment_updated', onUpdated);
      socket.disconnect();
    };
  }, [queryClient]);
}
