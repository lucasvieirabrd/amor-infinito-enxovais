import { db } from '../database';
import { sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

/**
 * Bytes das mídias do WhatsApp na tabela message_media.
 * Sempre SQL cru: a coluna `data` (LONGBLOB) não existe no schema do Drizzle.
 */
export class MessageMediaRepository {
  /** Grava a cópia. Idempotente por media_id (UNIQUE): segunda gravação é ignorada. */
  async insert(input: { messageId: string; mediaId: string; mimeType: string; buffer: Buffer }) {
    await db.execute(sql`
      INSERT IGNORE INTO message_media (id, message_id, media_id, mime_type, size_bytes, data)
      VALUES (${uuidv4()}, ${input.messageId}, ${input.mediaId}, ${input.mimeType}, ${input.buffer.length}, ${input.buffer})
    `);
  }

  async findByMediaId(mediaId: string): Promise<{ buffer: Buffer; mimeType: string; size: number } | null> {
    const [rows] = await db.execute(sql`
      SELECT data, mime_type, size_bytes
      FROM message_media
      WHERE media_id = ${mediaId} AND deleted_at IS NULL
      LIMIT 1
    `) as any;
    const row = (rows as any[])[0];
    if (!row || !row.data) return null;
    return {
      buffer: Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data),
      mimeType: row.mime_type,
      size: Number(row.size_bytes),
    };
  }

  async exists(mediaId: string): Promise<boolean> {
    const [rows] = await db.execute(sql`
      SELECT 1 AS ok FROM message_media WHERE media_id = ${mediaId} AND deleted_at IS NULL LIMIT 1
    `) as any;
    return (rows as any[]).length > 0;
  }

  /**
   * Remove a cópia de um media_id. Usado só no reenvio, quando os MESMOS bytes
   * acabaram de ser gravados sob o media_id novo — não há perda de dado.
   */
  async deleteByMediaId(mediaId: string) {
    await db.execute(sql`DELETE FROM message_media WHERE media_id = ${mediaId}`);
  }

  async usage(): Promise<{ files: number; bytes: number; byKind: { kind: string; files: number; bytes: number }[] }> {
    const [rows] = await db.execute(sql`
      SELECT SUBSTRING_INDEX(mime_type, '/', 1) AS kind,
             COUNT(*)                          AS files,
             COALESCE(SUM(size_bytes), 0)      AS bytes
      FROM message_media
      WHERE deleted_at IS NULL
      GROUP BY kind
      ORDER BY bytes DESC
    `) as any;
    const byKind = (rows as any[]).map(r => ({ kind: String(r.kind), files: Number(r.files), bytes: Number(r.bytes) }));
    return {
      files: byKind.reduce((s, k) => s + k.files, 0),
      bytes: byKind.reduce((s, k) => s + k.bytes, 0),
      byKind,
    };
  }

  /** Mensagem dona de um media_id (para arquivar na hora em que alguém abre). */
  async findMessageByMediaId(mediaId: string): Promise<{ id: string; type: string } | null> {
    const [rows] = await db.execute(sql`
      SELECT id, type FROM messages WHERE media_id = ${mediaId} LIMIT 1
    `) as any;
    const row = (rows as any[])[0];
    return row ? { id: String(row.id), type: String(row.type) } : null;
  }

  /**
   * Mídias recebidas recentes ainda sem cópia (download falhou na chegada).
   * Janela curta: só tenta enquanto a Meta ainda tem o arquivo.
   */
  async listInboundPendingArchive(sinceDays: number, limit: number): Promise<{ id: string; mediaId: string; type: string }[]> {
    const [rows] = await db.execute(sql`
      SELECT m.id, m.media_id, m.type
      FROM messages m
      LEFT JOIN message_media mm ON mm.media_id = m.media_id COLLATE utf8mb4_0900_ai_ci
      WHERE m.direction = 'inbound'
        AND m.media_id IS NOT NULL
        AND m.deleted_at IS NULL
        AND m.created_at >= NOW() - INTERVAL ${sql.raw(String(Math.trunc(sinceDays)))} DAY
        AND mm.id IS NULL
      ORDER BY m.created_at DESC
      LIMIT ${sql.raw(String(Math.trunc(limit)))}
    `) as any;
    return (rows as any[]).map(r => ({ id: String(r.id), mediaId: String(r.media_id), type: String(r.type) }));
  }
}
