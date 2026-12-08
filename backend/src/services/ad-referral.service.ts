import { AdReferralRepository } from '../repositories/ad-referral.repository';
import { MessageRepository } from '../repositories/message.repository';
import { MessageService } from './message.service';
import { STAGE_ADS, SYSTEM_USER_ID } from '../utils/conversationStages';

const adReferralRepository = new AdReferralRepository();
const messageRepository = new MessageRepository();
const messageService = new MessageService();

const clip = (v: unknown, max: number): string | null => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

export interface InboundReferralContext {
  phone: string;                 // normalizado
  customerId: string | null;     // cliente cadastrado com esse telefone, se houver
  metaMessageId: string;
  referral: any;                 // msg.referral do payload da Meta
  contactName: string | null;    // nome do perfil do WhatsApp
  arrivedAt: Date;
}

export class AdReferralService {
  /**
   * Chegada via anúncio Click-to-WhatsApp (referral.source_type = 'ad').
   * - Grava a chegada (first touch = origem; demais = histórico).
   * - Contato que NÃO é cliente e está sem etapa → "Anúncios" no Funil de Vendas.
   * - Cliente cadastrado: só registra a origem, não muda a etapa.
   */
  async handleInbound(ctx: InboundReferralContext): Promise<void> {
    const ref = ctx.referral;
    if (!ref || ref.source_type !== 'ad') return;

    const data = {
      phone: ctx.phone,
      customerId: ctx.customerId,
      metaMessageId: ctx.metaMessageId,
      sourceType: clip(ref.source_type, 20) ?? 'ad',
      sourceId: clip(ref.source_id, 64),
      headline: clip(ref.headline, 500),
      body: clip(ref.body, 5000),
      sourceUrl: clip(ref.source_url, 1000),
      ctwaClid: clip(ref.ctwa_clid, 255),
      contactName: clip(ctx.contactName, 255),
      arrivedAt: ctx.arrivedAt,
    };

    const saved = await adReferralRepository.registerArrival(data);

    console.log('[WEBHOOK] referral', JSON.stringify({
      event: 'ad_referral',
      phone: data.phone,
      metaMessageId: data.metaMessageId,
      sourceId: data.sourceId,
      headline: data.headline,
      ctwaClid: data.ctwaClid,
      isCustomer: !!data.customerId,
      firstTouch: saved?.isFirstTouch ?? null,
      duplicate: saved === null,
      arrivedAt: data.arrivedAt.toISOString(),
    }));

    if (!saved || ctx.customerId) return;

    const current = await messageRepository.getConversation(ctx.phone);
    if (current && current.tag && current.tag !== 'none') return;

    await messageService.moveConversation(ctx.phone, STAGE_ADS, SYSTEM_USER_ID, 'AUTO_MOVE_CONVERSATION_AD');
  }

  /** Origem (first touch de anúncio) do telefone, para gravar no cadastro do cliente. */
  async findOriginId(phone: string): Promise<string | null> {
    const firstTouch = await adReferralRepository.findFirstTouchByPhone(phone);
    return firstTouch?.id ?? null;
  }

  /** Liga as chegadas por anúncio do telefone ao cliente recém-cadastrado. */
  async linkCustomer(phone: string, customerId: string): Promise<void> {
    await adReferralRepository.linkCustomer(phone, customerId);
  }

  async getReport(startDate: string, endDate: string) {
    const rows = await adReferralRepository.getReport(startDate, endDate);
    const totals = rows.reduce(
      (acc, r) => ({
        contacts: acc.contacts + r.contacts,
        existingCustomers: acc.existingCustomers + r.existingCustomers,
        converted: acc.converted + r.converted,
        lost: acc.lost + r.lost,
        salesCount: acc.salesCount + r.salesCount,
        salesTotal: acc.salesTotal + r.salesTotal,
      }),
      { contacts: 0, existingCustomers: 0, converted: 0, lost: 0, salesCount: 0, salesTotal: 0 },
    );
    const newLeads = totals.contacts - totals.existingCustomers;
    const conversionRate = newLeads > 0 ? Math.round((totals.converted / newLeads) * 1000) / 10 : 0;
    return { startDate, endDate, totals: { ...totals, newLeads, conversionRate }, ads: rows };
  }
}
