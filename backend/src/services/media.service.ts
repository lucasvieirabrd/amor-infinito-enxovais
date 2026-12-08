import { WhatsAppService } from '../integrations/whatsapp.service';
import { MessageMediaRepository } from '../repositories/message-media.repository';
import { mediaStorage, MediaUsage } from '../storage/media-storage';
import { compressImageToJpeg } from '../utils/mediaProcessing';

const whatsAppService = new WhatsAppService();
const messageMediaRepository = new MessageMediaRepository();

/** Acima disso não arquiva (vídeo/documento grande) — continua sendo servido pela Meta enquanto ela tiver. */
const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;

/** Retentativa: só mídias recebidas nos últimos 7 dias (a Meta guarda ~30). */
const RETRY_WINDOW_DAYS = 7;
const RETRY_BATCH = 20;

export class MediaService {
  /** Prepara os bytes para guardar: imagem recebida → JPEG ≤1600px; o resto como veio. */
  private async prepareForArchive(type: string, buffer: Buffer, mimeType: string): Promise<{ buffer: Buffer; mimeType: string }> {
    if (type === 'image') {
      try {
        const jpeg = await compressImageToJpeg(buffer);
        return { buffer: jpeg, mimeType: 'image/jpeg' };
      } catch (err: any) {
        console.warn('[MediaService] Falha ao comprimir imagem recebida — guardando original:', err?.message);
      }
    }
    return { buffer, mimeType };
  }

  /**
   * Baixa da Meta e guarda a cópia de uma mídia RECEBIDA.
   * Nunca lança: a mensagem já está gravada; se falhar, o cron ou a abertura tentam de novo.
   */
  async archiveInbound(messageId: string, mediaId: string, type: string): Promise<boolean> {
    try {
      if (await mediaStorage.has(mediaId)) return true;
      const { buffer, mimeType } = await whatsAppService.downloadMedia(mediaId);
      if (buffer.length > MAX_ARCHIVE_BYTES) {
        console.warn(`[MediaService] mídia ${mediaId} (${buffer.length} bytes) acima do limite de arquivo — não arquivada`);
        return false;
      }
      const prepared = await this.prepareForArchive(type, buffer, mimeType);
      await mediaStorage.save({ mediaId, messageId, ...prepared });
      console.log(`[MediaService] ✓ arquivada mediaId=${mediaId} type=${type} ${buffer.length}→${prepared.buffer.length} bytes`);
      return true;
    } catch (err: any) {
      console.error(`[MediaService] ✗ falha ao arquivar mediaId=${mediaId} (nova tentativa depois):`, err?.message);
      return false;
    }
  }

  /** Guarda a cópia de uma mídia ENVIADA (bytes já processados). */
  async saveOutbound(messageId: string, mediaId: string, mimeType: string, buffer: Buffer) {
    await mediaStorage.save({ mediaId, messageId, mimeType, buffer });
  }

  /**
   * Bytes para exibir na tela: primeiro a cópia guardada; se não houver, busca na Meta
   * e aproveita para arquivar (mídia cujo download falhou na chegada).
   */
  async getForDisplay(mediaId: string): Promise<{ buffer: Buffer; mimeType: string; source: 'storage' | 'meta' }> {
    const stored = await mediaStorage.get(mediaId);
    if (stored) return { buffer: stored.buffer, mimeType: stored.mimeType, source: 'storage' };

    const { buffer, mimeType } = await whatsAppService.downloadMedia(mediaId);

    // Arquivamento oportunista, sem atrasar a resposta
    void (async () => {
      try {
        if (buffer.length > MAX_ARCHIVE_BYTES) return;
        const msg = await messageMediaRepository.findMessageByMediaId(mediaId);
        if (!msg) return;
        const prepared = await this.prepareForArchive(msg.type, buffer, mimeType);
        await mediaStorage.save({ mediaId, messageId: msg.id, ...prepared });
        console.log(`[MediaService] ✓ arquivada ao abrir mediaId=${mediaId}`);
      } catch (err: any) {
        console.error(`[MediaService] ✗ arquivamento ao abrir mediaId=${mediaId}:`, err?.message);
      }
    })();

    return { buffer, mimeType, source: 'meta' };
  }

  /** Cron: tenta de novo as mídias recebidas recentes que ficaram sem cópia. */
  async retryPendingArchives(): Promise<{ tried: number; archived: number }> {
    const pending = await messageMediaRepository.listInboundPendingArchive(RETRY_WINDOW_DAYS, RETRY_BATCH);
    let archived = 0;
    for (const p of pending) {
      if (await this.archiveInbound(p.id, p.mediaId, p.type)) archived++;
    }
    if (pending.length) console.log(`[MediaService] retentativa de arquivamento: ${archived}/${pending.length}`);
    return { tried: pending.length, archived };
  }

  usage(): Promise<MediaUsage> {
    return mediaStorage.usage();
  }
}
