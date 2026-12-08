import { Request, Response } from 'express';
import { MessageService } from '../services/message.service';
import { MediaService } from '../services/media.service';
import { AppError } from '../utils/AppError';
import { z } from 'zod';
import { db } from '../database';
import { customers } from '../database/schema';
import { like, or, isNull, and } from 'drizzle-orm';

const messageService = new MessageService();
const mediaService = new MediaService();

export class MessageController {
  async listConversations(req: Request, res: Response) {
    const conversations = await messageService.listConversations();
    return res.json(conversations);
  }

  async getChatHistory(req: Request, res: Response) {
    const { phone } = req.params;
    const { page, limit } = z.object({
      page: z.string().optional().transform(v => Number(v) || 1),
      limit: z.string().optional().transform(v => Number(v) || 50),
    }).parse(req.query);

    const history = await messageService.getChatHistory(phone, page, limit);
    return res.json({ data: history });
  }

  async sendMessage(req: Request, res: Response) {
    const sendSchema = z.object({
      to: z.string().min(10, 'Número de telefone inválido'),
      content: z.string().min(1, 'Conteúdo da mensagem é obrigatório'),
      customerId: z.string().uuid().optional(),
    });

    const { to, content, customerId } = sendSchema.parse(req.body);
    const result = await messageService.sendMessage(to, content, req.user!.id, customerId);

    return res.json(result);
  }

  /** POST /messages/send-media (multipart: file + to, kind, caption?, customerId?) */
  async sendMedia(req: Request, res: Response) {
    const { to, kind, caption, customerId } = z.object({
      to: z.string().min(10, 'Número de telefone inválido'),
      kind: z.enum(['image', 'audio'], { errorMap: () => ({ message: 'Tipo de mídia inválido' }) }),
      caption: z.string().max(1024, 'Legenda muito longa (máx. 1024 caracteres)').optional().nullable(),
      customerId: z.string().uuid().optional().nullable(),
    }).parse(req.body);

    const file = req.file;
    if (!file || !file.buffer?.length) throw new AppError('Arquivo não enviado', 400);

    const result = await messageService.sendMedia({
      to, kind, caption, customerId,
      buffer: file.buffer,
      mimeType: file.mimetype,
      userId: req.user!.id,
    });
    return res.status(201).json(result);
  }

  /** POST /messages/:id/resend-media — reenvia mídia que falhou, a partir da cópia guardada. */
  async resendMedia(req: Request, res: Response) {
    const { id } = z.object({ id: z.string().uuid('Mensagem inválida') }).parse(req.params);
    const result = await messageService.resendMedia(id, req.user!.id);
    return res.json(result);
  }

  /** GET /messages/window/:phone — janela de 24h para mensagem livre. */
  async getWindow(req: Request, res: Response) {
    const { phone } = z.object({ phone: z.string().min(10, 'Telefone inválido') }).parse(req.params);
    return res.json(await messageService.getConversationWindow(phone));
  }

  /** GET /messages/media-usage — espaço ocupado pelas mídias (admin). */
  async getMediaUsage(req: Request, res: Response) {
    return res.json(await mediaService.usage());
  }

  async updateCRM(req: Request, res: Response) {
    const { id } = req.params;
    const crmSchema = z.object({
      tag: z.enum(['cobrança', 'lead', 'suporte', 'none']),
      notes: z.string().optional(),
    });

    const { tag, notes } = crmSchema.parse(req.body);
    await messageService.updateConversationCRM(id, tag, notes);

    return res.status(204).send();
  }

  async updateConversationTag(req: Request, res: Response) {
    const { phone } = req.params;
    const { tag, lostReason } = z.object({
      tag: z.string().min(1),
      lostReason: z.string().max(255).optional().nullable(),
    }).parse(req.body);
    await messageService.updateConversationTag(phone, tag, req.user!.id, lostReason);
    return res.status(204).send();
  }

  async deleteConversation(req: Request, res: Response) {
    const { phone } = req.params;
    await messageService.deleteConversation(phone);
    return res.status(204).send();
  }

  async getFunnelSummary(req: Request, res: Response) {
    const summary = await messageService.getFunnelWeekSummary();
    return res.json(summary);
  }

  async getStatsToday(req: Request, res: Response) {
    const stats = await messageService.getStatsToday();
    return res.json(stats);
  }

  async getContacts(req: Request, res: Response) {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const results = await db
      .select({ id: customers.id, name: customers.name, phone: customers.phone })
      .from(customers)
      .where(
        and(
          isNull(customers.deletedAt),
          search
            ? or(like(customers.name, `%${search}%`), like(customers.phone, `%${search}%`))
            : undefined,
        )
      )
      .orderBy(customers.name)
      .limit(30);
    return res.json(results);
  }

  async proxyMedia(req: Request, res: Response) {
    const { mediaId } = req.params;
    console.log('[proxyMedia] mediaId recebido:', mediaId);

    if (!mediaId || !/^[\w-]+$/.test(mediaId)) {
      console.warn('[proxyMedia] mediaId inválido:', mediaId);
      return res.status(400).json({ error: 'mediaId inválido' });
    }

    try {
      // Cópia guardada primeiro; se não houver, Meta (e arquiva na hora)
      const { buffer, mimeType, source } = await mediaService.getForDisplay(mediaId);
      console.log(`[proxyMedia] ✓ mediaId=${mediaId} source=${source} mimeType=${mimeType} bytes=${buffer.length}`);
      res.set('Content-Type', mimeType);
      res.set('Cache-Control', source === 'storage' ? 'private, max-age=86400' : 'private, max-age=3600');
      res.set('Accept-Ranges', 'bytes');

      // Range (206): o player de áudio precisa pular para o fim do OGG para saber a duração,
      // e o Safari só toca áudio/vídeo se o servidor aceitar Range.
      const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
      if (range && (range[1] || range[2])) {
        const size = buffer.length;
        let start = range[1] ? parseInt(range[1], 10) : size - parseInt(range[2], 10);
        let end = range[1] && range[2] ? parseInt(range[2], 10) : size - 1;
        start = Math.max(0, start);
        end = Math.min(end, size - 1);
        if (start > end || start >= size) {
          res.set('Content-Range', `bytes */${size}`);
          return res.status(416).end();
        }
        res.status(206);
        res.set('Content-Range', `bytes ${start}-${end}/${size}`);
        res.set('Content-Length', String(end - start + 1));
        return res.end(buffer.subarray(start, end + 1));
      }

      res.set('Content-Length', String(buffer.length));
      return res.send(buffer);
    } catch (err: any) {
      const status = err.response?.status ?? 500;
      const raw    = err.response?.data;
      const detail = raw
        ? Buffer.isBuffer(raw)
          ? raw.toString('utf8').slice(0, 300)
          : raw instanceof ArrayBuffer
            ? new TextDecoder().decode(raw).slice(0, 300)
            : typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
        : err.message;
      console.error(`[proxyMedia] ✗ mediaId=${mediaId} status=${status} detail=${detail}`);
      return res.status(502).json({ error: 'Falha ao baixar mídia da Meta', detail });
    }
  }
}
