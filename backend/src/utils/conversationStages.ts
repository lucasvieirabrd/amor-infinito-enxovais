/**
 * Etapas (conversations.tag) do Kanban de Mensagens.
 * O quadro é derivado da etapa — uma conversa está em um único quadro.
 */
export const FUNNEL_STAGES = ['Anúncios', 'Em atendimento', 'Follow-up', 'Fechou', 'Perdido'] as const;
export const BILLING_STAGES = ['Cobrança', 'Pago', 'none'] as const;

export const ALL_STAGES = [...FUNNEL_STAGES, ...BILLING_STAGES] as const;

export type ConversationStage = (typeof ALL_STAGES)[number];

export const STAGE_ADS = 'Anúncios';
export const STAGE_CLOSED = 'Fechou';
export const STAGE_LOST = 'Perdido';

export function isFunnelStage(tag: string | null | undefined): boolean {
  return !!tag && (FUNNEL_STAGES as readonly string[]).includes(tag);
}

/** Usuário de audit_logs para movimentos automáticos (mesmo padrão do customer-import). */
export const SYSTEM_USER_ID = 'system';
