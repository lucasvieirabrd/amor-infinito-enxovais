import { MessageRepository, ConversationStageOptions } from '../repositories/message.repository';
import { AdReferralRepository } from '../repositories/ad-referral.repository';
import { WhatsAppService, WhatsAppApiError } from '../integrations/whatsapp.service';
import { AppError } from '../utils/AppError';
import { MediaService } from './media.service';
import { mediaStorage } from '../storage/media-storage';
import {
  compressImageToJpeg, convertToVoiceOgg, detectImageFormat,
  META_AUDIO_MAX_BYTES, META_IMAGE_MAX_BYTES,
} from '../utils/mediaProcessing';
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
const mediaService = new MediaService();

const TZ = 'America/Sao_Paulo';
const WINDOW_MS = 24 * 60 * 60 * 1000;
const WINDOW_CLOSED_MSG = 'Janela de 24h fechada — o cliente precisa responder antes, ou use um template.';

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

  /**
   * Janela de 24h da Meta: mensagem livre (texto, imagem, áudio) só até 24h depois
   * da última mensagem RECEBIDA do cliente. Templates não passam por aqui.
   */
  async getConversationWindow(phone: string) {
    const last = await messageRepository.getLastInboundAt(normalizePhone(phone));
    const closesAt = last ? new Date(last.getTime() + WINDOW_MS) : null;
    return {
      lastInboundAt: last ? last.toISOString() : null,
      closesAt: closesAt ? closesAt.toISOString() : null,
      open: !!closesAt && closesAt.getTime() > Date.now(),
    };
  }

  private async ensureWindowOpen(phone: string) {
    const w = await this.getConversationWindow(phone);
    if (!w.open) throw new AppError(WINDOW_CLOSED_MSG, 422);
  }

  /** Envio manual pela tela de Mensagens — grava quem enviou (conta como resposta da loja). */
  async sendMessage(to: string, content: string, userId: string, customerId?: string) {
    const normalizedTo = normalizePhone(to);
    await this.ensureWindowOpen(normalizedTo);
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

  /**
   * Envio manual de imagem ou áudio gravado.
   * Fluxo: janela 24h → processa (JPEG ≤1600px / OGG Opus) → upload /media → envia →
   * grava a mensagem (sent_by_user_id) → guarda a cópia → audit_logs.
   */
  async sendMedia(input: {
    to: string;
    kind: 'image' | 'audio';
    buffer: Buffer;
    mimeType: string;
    caption?: string | null;
    userId: string;
    customerId?: string | null;
  }) {
    const to = normalizePhone(input.to);
    await this.ensureWindowOpen(to);

    const prepared = await this.prepareOutboundMedia(input.kind, input.buffer, input.mimeType);
    const caption = input.kind === 'image' ? (input.caption?.trim() || null) : null;

    let metaMediaId: string;
    let result: { messages?: { id: string }[] };
    try {
      metaMediaId = await whatsAppService.uploadMediaOrThrow(prepared.buffer, prepared.mimeType, prepared.filename);
      result = input.kind === 'image'
        ? await whatsAppService.sendImageMessage(to, metaMediaId, caption)
        : await whatsAppService.sendAudioMessage(to, metaMediaId, true);
    } catch (err) {
      throw this.toSendError(err);
    }

    const id = await messageRepository.create({
      metaMessageId: result.messages?.[0]?.id ?? null,
      customerId: input.customerId || null,
      fromPhone: 'SISTEMA',
      toPhone: to,
      type: input.kind,
      content: caption,
      mediaId: metaMediaId,
      mediaFilename: prepared.filename,
      direction: 'outbound',
      status: 'sent',
      sentByUserId: input.userId,
      timestamp: new Date(),
    });

    // A mensagem já foi entregue à Meta: falha ao guardar a cópia não pode virar erro de envio.
    try {
      await mediaService.saveOutbound(id, metaMediaId, prepared.mimeType, prepared.buffer);
    } catch (err: any) {
      console.error(`[MessageService] mídia enviada mas cópia não guardada (msg ${id}):`, err?.message);
    }

    await db.insert(auditLogs).values({
      id: uuidv4(),
      userId: input.userId,
      action: 'SEND_WHATSAPP_MEDIA',
      entityType: 'Message',
      entityId: id,
      oldValue: null,
      newValue: { to, type: input.kind, mimeType: prepared.mimeType, sizeBytes: prepared.buffer.length, caption },
    });

    return { id, mediaId: metaMediaId, metaMessageId: result.messages?.[0]?.id ?? null };
  }

  /**
   * "Tentar de novo" para mídia enviada que a Meta marcou como falha (webhook de status).
   * Usa a cópia guardada; atualiza a MESMA mensagem (sem duplicar no histórico).
   */
  async resendMedia(messageId: string, userId: string) {
    const msg = await messageRepository.findById(messageId);
    if (!msg || msg.deletedAt) throw new AppError('Mensagem não encontrada', 404);
    if (msg.direction !== 'outbound' || (msg.type !== 'image' && msg.type !== 'audio') || !msg.mediaId) {
      throw new AppError('Só é possível reenviar imagem ou áudio enviados', 400);
    }
    if (msg.status !== 'failed') throw new AppError('Esta mensagem não falhou', 400);

    const to = normalizePhone(msg.toPhone);
    await this.ensureWindowOpen(to);

    const stored = await mediaStorage.get(msg.mediaId);
    if (!stored) throw new AppError('Cópia do arquivo não encontrada — envie novamente pelo clipe/microfone.', 404);

    let newMediaId: string;
    let result: { messages?: { id: string }[] };
    try {
      newMediaId = await whatsAppService.uploadMediaOrThrow(stored.buffer, stored.mimeType, msg.mediaFilename || 'arquivo');
      result = msg.type === 'image'
        ? await whatsAppService.sendImageMessage(to, newMediaId, msg.content)
        : await whatsAppService.sendAudioMessage(to, newMediaId, true);
    } catch (err) {
      throw this.toSendError(err);
    }

    await mediaStorage.save({ mediaId: newMediaId, messageId: msg.id, mimeType: stored.mimeType, buffer: stored.buffer });
    await messageRepository.updateResent(msg.id, {
      metaMessageId: result.messages?.[0]?.id ?? null,
      mediaId: newMediaId,
      sentByUserId: userId,
    });
    await mediaStorage.remove(msg.mediaId).catch(() => {});

    await db.insert(auditLogs).values({
      id: uuidv4(),
      userId,
      action: 'RESEND_WHATSAPP_MEDIA',
      entityType: 'Message',
      entityId: msg.id,
      oldValue: { mediaId: msg.mediaId, status: msg.status, errorCode: msg.errorCode, errorMessage: msg.errorMessage },
      newValue: { mediaId: newMediaId, status: 'sent' },
    });

    return { id: msg.id, mediaId: newMediaId };
  }

  private async prepareOutboundMedia(kind: 'image' | 'audio', buffer: Buffer, mimeType: string) {
    const stamp = formatInTimeZone(new Date(), TZ, 'yyyyMMdd-HHmmss');
    if (kind === 'image') {
      const format = await detectImageFormat(buffer);
      if (format !== 'jpeg' && format !== 'png') {
        throw new AppError('Formato de imagem não aceito. Use JPEG ou PNG.', 422);
      }
      let out = await compressImageToJpeg(buffer, 82);
      if (out.length > META_IMAGE_MAX_BYTES) out = await compressImageToJpeg(buffer, 60);
      if (out.length > META_IMAGE_MAX_BYTES) {
        throw new AppError('Imagem muito grande mesmo depois de comprimida (máx. 5 MB).', 422);
      }
      return { buffer: out, mimeType: 'image/jpeg', filename: `imagem-${stamp}.jpg` };
    }

    if (!/^(audio|video)\//.test(mimeType)) {
      throw new AppError('Arquivo de áudio inválido.', 422);
    }
    // Sempre o CONVERTIDO: se a conversão falhar, lança — o original nunca segue para a Meta
    const { buffer: ogg } = await convertToVoiceOgg(buffer, mimeType);
    if (ogg.length > META_AUDIO_MAX_BYTES) {
      throw new AppError('Áudio muito grande (máx. 16 MB).', 422);
    }
    return { buffer: ogg, mimeType: 'audio/ogg', filename: `audio-${stamp}.ogg` };
  }

  private toSendError(err: unknown): AppError {
    if (err instanceof AppError) return err;
    if (err instanceof WhatsAppApiError) {
      const status = err.code === 131047 ? 422 : 502;
      return new AppError(err.toUserMessage(), status);
    }
    console.error('[MessageService] erro inesperado no envio de mídia:', (err as any)?.message);
    return new AppError('Falha ao enviar pelo WhatsApp. Tente de novo.', 502);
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
