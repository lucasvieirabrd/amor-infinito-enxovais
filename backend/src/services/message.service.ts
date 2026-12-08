import { MessageRepository, ConversationStageOptions } from '../repositories/message.repository';
import { AdReferralRepository } from '../repositories/ad-referral.repository';
import { WhatsAppService } from '../integrations/whatsapp.service';
import { AppError } from '../utils/AppError';
import { normalizePhone } from '../utils/normalizePhone';
import { db } from '../database';
import { auditLogs } from '../database/schema';
import { v4 as uuidv4 } from 'uuid';
import { formatInTimeZone } from 'date-fns-tz';
import {
  ALL_STAGES, STAGE_CLOSED, SYSTEM_USER_ID, isFunnelStage,
} from '../utils/conversationStages';

const messageRepository = new MessageRepository();
const adReferralRepository = new AdReferralRepository();
const whatsAppService = new WhatsAppService();

const TZ = 'America/Sao_Paulo';

export class MessageService {
  async listConversations() {
    const rows = await messageRepository.listConversations();
    return (rows as any[]).map(r => ({
      ...r,
      tagChangedRecently: Number(r.tagChangedRecently) === 1,
      closedSaleTotal: r.closedSaleTotal != null ? Number(r.closedSaleTotal) : null,
    }));
  }

  async getChatHistory(phone: string, page = 1, limit = 50) {
    return messageRepository.listChatHistory(phone, page, limit);
  }

  /** Envio manual pela tela de Mensagens — grava quem enviou (conta como resposta da loja). */
  async sendMessage(to: string, content: string, userId: string, customerId?: string) {
    const normalizedTo = normalizePhone(to);
    const result = await whatsAppService.sendTextMessage(normalizedTo, content);

    if (result && !result.error) {
      const id = await messageRepository.create({
        metaMessageId: result.messages?.[0]?.id,
        customerId: customerId || null,
        fromPhone: 'SISTEMA',
        toPhone: normalizedTo,
        type: 'text',
        content,
        direction: 'outbound',
        status: 'sent',
        sentByUserId: userId,
        timestamp: new Date(),
      });
      return { id, ...result };
    } else {
      throw new AppError('Falha ao enviar mensagem pelo WhatsApp', 502);
    }
  }

  async updateConversationCRM(messageId: string, tag: 'cobrança' | 'lead' | 'suporte' | 'none', notes?: string) {
    return messageRepository.updateTagAndNotes(messageId, tag, notes);
  }

  /** Movimento manual (arrastar card / menu de tag), auditado com o usuário logado. */
  async updateConversationTag(phone: string, tag: string, userId: string, lostReason?: string | null) {
    if (!(ALL_STAGES as readonly string[]).includes(tag)) {
      throw new AppError('Etapa inválida', 400);
    }
    await this.moveConversation(normalizePhone(phone), tag, userId, 'MOVE_CONVERSATION_STAGE', {
      lostReason: lostReason?.trim() || null,
    });
  }

  /**
   * Troca a etapa e registra em audit_logs (quem, de → para, motivo).
   * Usado por movimentos manuais e automáticos (userId = 'system').
   */
  async moveConversation(
    phone: string,
    tag: string,
    userId: string,
    action: string,
    opts: ConversationStageOptions = {},
  ) {
    const current = await messageRepository.getConversation(phone);
    const fromTag = current?.tag ?? 'none';

    await messageRepository.upsertConversationTag(phone, tag, opts);

    if (fromTag !== tag) {
      await db.insert(auditLogs).values({
        id: uuidv4(),
        userId,
        action,
        entityType: 'Conversation',
        entityId: phone,
        oldValue: { tag: fromTag },
        newValue: {
          tag,
          ...(opts.lostReason ? { lostReason: opts.lostReason } : {}),
          ...(opts.closedSaleId ? { closedSaleId: opts.closedSaleId } : {}),
        },
      });
    }
  }

  /**
   * Venda VEN registrada: se a conversa do cliente está no Funil de Vendas,
   * move para "Fechou" com a venda. Conversas do quadro Cobrança não são puxadas.
   * Nunca lança erro (não pode afetar o registro da venda).
   */
  async onSaleRegistered(customerPhone: string | null | undefined, saleId: string, saleNumber: string) {
    if (!customerPhone || !saleNumber.startsWith('VEN-')) return;
    try {
      const phone = normalizePhone(customerPhone);
      const current = await messageRepository.getConversation(phone);
      if (!current || !isFunnelStage(current.tag)) return;
      await this.moveConversation(phone, STAGE_CLOSED, SYSTEM_USER_ID, 'AUTO_MOVE_CONVERSATION_SALE', {
        closedSaleId: saleId,
      });
      console.log(`[funil] Conversa ${phone} → Fechou (venda ${saleNumber})`);
    } catch (err: any) {
      console.error('[funil] Falha ao mover conversa para Fechou:', { saleId, error: err?.message });
    }
  }

  /** Leads de anúncio da semana corrente (seg–dom, SP) e quantos fecharam. */
  async getFunnelWeekSummary() {
    const now = new Date();
    // ISO weekday em SP: 1 = segunda … 7 = domingo
    const isoDay = Number(formatInTimeZone(now, TZ, 'i'));
    const todaySP = formatInTimeZone(now, TZ, 'yyyy-MM-dd');
    const base = new Date(`${todaySP}T12:00:00Z`); // meio-dia evita bordas de fuso
    const start = new Date(base.getTime() - (isoDay - 1) * 86_400_000).toISOString().slice(0, 10);
    const end = new Date(base.getTime() + (7 - isoDay) * 86_400_000).toISOString().slice(0, 10);
    const summary = await adReferralRepository.getWeekSummary(start, end);
    return { weekStart: start, weekEnd: end, ...summary };
  }

  async deleteConversation(phone: string) {
    return messageRepository.deleteConversationMessages(phone);
  }

  async getStatsToday() {
    return messageRepository.getStatsToday();
  }
}
