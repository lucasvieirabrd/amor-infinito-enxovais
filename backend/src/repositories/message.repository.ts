import { db } from '../database';
import { messages, customers, conversations } from '../database/schema';
import { eq, and, isNull, sql, desc, or } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

/** Telefone do contato de uma mensagem (alias m), normalizado com prefixo 55. */
const CONTACT_PHONE_SQL = sql.raw(`
  CASE
    WHEN CHAR_LENGTH(CASE WHEN m.direction = 'inbound' THEN m.from_phone ELSE m.to_phone END) = 11
    THEN CONCAT('55', CASE WHEN m.direction = 'inbound' THEN m.from_phone ELSE m.to_phone END)
    ELSE CASE WHEN m.direction = 'inbound' THEN m.from_phone ELSE m.to_phone END
  END`);

export interface ConversationStageOptions {
  lostReason?: string | null;   // só gravado quando tag = 'Perdido'
  closedSaleId?: string | null; // só gravado quando tag = 'Fechou'
}

export class MessageRepository {
  async create(data: any) {
    const id = uuidv4();
    await db.insert(messages).values({
      ...data,
      id,
    });
    return id;
  }

  async findByMetaId(metaMessageId: string) {
    const result = await db
      .select()
      .from(messages)
      .where(and(eq(messages.metaMessageId, metaMessageId), isNull(messages.deletedAt)))
      .limit(1);
    return result[0];
  }

  /** Inclui mensagens excluídas (soft delete): um evento reenviado nunca é regravado. */
  async existsByMetaId(metaMessageId: string): Promise<boolean> {
    const result = await db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.metaMessageId, metaMessageId))
      .limit(1);
    return result.length > 0;
  }

  async updateStatus(metaMessageId: string, status: any, errorCode?: string, errorMessage?: string) {
    const updateData: any = { status, updatedAt: new Date() };
    if (errorCode !== undefined) updateData.errorCode = errorCode;
    if (errorMessage !== undefined) updateData.errorMessage = errorMessage;
    await db
      .update(messages)
      .set(updateData)
      .where(eq(messages.metaMessageId, metaMessageId));
  }

  async updateTagAndNotes(id: string, tag: any, notes?: string) {
    await db
      .update(messages)
      .set({ tag, notes, updatedAt: new Date() })
      .where(eq(messages.id, id));
  }

  /**
   * Lista as últimas conversas agrupadas por número de telefone.
   * Normaliza o contactPhone antes de particionar: telefones com 11 dígitos recebem
   * o prefixo '55', garantindo que o mesmo cliente nunca apareça em dois cards
   * mesmo que mensagens antigas estejam salvas sem o prefixo.
   * Usa ROW_NUMBER() para garantir exatamente uma linha por contact_phone normalizado.
   */
  async listConversations() {
    const result = await db.execute(sql`
      SELECT
        ranked.id,
        ranked.fromPhone,
        ranked.toPhone,
        ranked.direction,
        ranked.status,
        ranked.tag,
        ranked.notes,
        ranked.customerId,
        ranked.customerName,
        ranked.lastMessage,
        ranked.lastMessageAt,
        ranked.contactPhone,
        ranked.conversationTag,
        ranked.tagChangedAt,
        CASE WHEN ranked.tagChangedAt >= NOW() - INTERVAL 7 DAY THEN 1 ELSE 0 END AS tagChangedRecently,
        ranked.lostReason,
        ranked.closedSaleId,
        cs.sale_number             AS closedSaleNumber,
        cs.total_amount            AS closedSaleTotal,
        ar.source_id               AS adSourceId,
        ar.headline                AS adHeadline,
        ar.arrived_at              AS adArrivedAt,
        ar.contact_name            AS profileName,
        w.waitingSince
      FROM (
        SELECT
          m1.id,
          m1.from_phone              AS fromPhone,
          m1.to_phone                AS toPhone,
          m1.direction,
          m1.status,
          m1.tag,
          m1.notes,
          COALESCE(c.id, c2.id)      AS customerId,
          COALESCE(c.name, c2.name)  AS customerName,
          m1.content                 AS lastMessage,
          m1.timestamp               AS lastMessageAt,
          -- contactPhone normalizado: adiciona '55' se exatamente 11 dígitos
          CASE
            WHEN CHAR_LENGTH(CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END) = 11
            THEN CONCAT('55', CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END)
            ELSE CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END
          END AS contactPhone,
          COALESCE(conv.tag, 'none') AS conversationTag,
          conv.tag_changed_at        AS tagChangedAt,
          conv.lost_reason           AS lostReason,
          conv.closed_sale_id        AS closedSaleId,
          ROW_NUMBER() OVER (
            PARTITION BY
              CASE
                WHEN CHAR_LENGTH(CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END) = 11
                THEN CONCAT('55', CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END)
                ELSE CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END
              END
            ORDER BY m1.timestamp DESC
          ) AS rn
        FROM messages m1
        LEFT JOIN customers c ON m1.customer_id = c.id
        LEFT JOIN customers c2
          ON c.id IS NULL
          AND (
            CASE
              WHEN CHAR_LENGTH(CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END) = 11
              THEN CONCAT('55', CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END)
              ELSE CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END
            END
          ) = c2.phone
        -- JOIN também normaliza conversations.phone para suportar dados legados sem prefixo 55
        LEFT JOIN conversations conv
          ON (CASE WHEN CHAR_LENGTH(conv.phone) = 11 THEN CONCAT('55', conv.phone) ELSE conv.phone END)
          = (
            CASE
              WHEN CHAR_LENGTH(CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END) = 11
              THEN CONCAT('55', CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END)
              ELSE CASE WHEN m1.direction = 'inbound' THEN m1.from_phone ELSE m1.to_phone END
            END
          )
        WHERE m1.deleted_at IS NULL
      ) ranked
      -- Venda que levou a conversa para "Fechou"
      LEFT JOIN sales cs
        ON cs.id = ranked.closedSaleId COLLATE utf8mb4_0900_ai_ci
      -- Origem do contato (first touch de anúncio) — UNIQUE first_touch_phone
      LEFT JOIN ad_referrals ar
        ON ar.first_touch_phone = ranked.contactPhone COLLATE utf8mb4_0900_ai_ci
       AND ar.deleted_at IS NULL
      -- Urgência: primeira mensagem do cliente após a última resposta MANUAL da loja
      -- (sent_by_user_id preenchido). Envios automáticos não contam como resposta.
      LEFT JOIN (
        SELECT
          x.cp,
          MIN(CASE
                WHEN x.direction = 'inbound' AND (x.lastManualAt IS NULL OR x.timestamp > x.lastManualAt)
                THEN x.timestamp
              END) AS waitingSince
        FROM (
          SELECT
            ${CONTACT_PHONE_SQL} AS cp,
            m.direction,
            m.timestamp,
            MAX(CASE WHEN m.direction = 'outbound' AND m.sent_by_user_id IS NOT NULL THEN m.timestamp END)
              OVER (PARTITION BY ${CONTACT_PHONE_SQL}) AS lastManualAt
          FROM messages m
          WHERE m.deleted_at IS NULL
        ) x
        GROUP BY x.cp
      ) w ON w.cp = ranked.contactPhone
      WHERE ranked.rn = 1
      ORDER BY ranked.lastMessageAt DESC
    `);

    // db.execute returns [rows, fields] tuple with mysql2 — extract rows only
    return (result as any)[0] ?? result;
  }

  /** Etapa atual da conversa (aceita telefone com ou sem 55). */
  async getConversation(phone: string): Promise<{ phone: string; tag: string; closedSaleId: string | null } | null> {
    const digits = phone.replace(/\D/g, '');
    const alt = digits.startsWith('55') ? digits.slice(2) : `55${digits}`;
    const result = await db.execute(sql`
      SELECT phone, tag, closed_sale_id AS closedSaleId
      FROM conversations
      WHERE phone IN (${digits}, ${alt})
      ORDER BY CHAR_LENGTH(phone) DESC
      LIMIT 1
    `);
    const row = ((result as any)[0] ?? [])[0];
    return row ? { phone: row.phone, tag: row.tag, closedSaleId: row.closedSaleId ?? null } : null;
  }

  async upsertConversationTag(phone: string, tag: string, opts: ConversationStageOptions = {}) {
    // phone must be the canonical form (13-digit with 55 prefix)
    const legacyPhone = phone.startsWith('55') ? phone.slice(2) : null;
    const lostReason = tag === 'Perdido' ? (opts.lostReason ?? null) : null;
    const closedSaleId = opts.closedSaleId ?? null;

    console.log(`[upsertConversationTag] phone=${phone} legacyPhone=${legacyPhone} tag=${tag}`);

    // tag_changed_at: muda quando a etapa muda; em 'Pago' é renovado a cada
    // confirmação (janela de 7 dias do quadro Cobrança conta do último pagamento).
    // A ordem das atribuições importa: tag_changed_at é avaliado com a tag ANTIGA.
    const [result] = await db.execute(sql`
      INSERT INTO conversations (phone, tag, tag_changed_at, lost_reason, closed_sale_id)
      VALUES (${phone}, ${tag}, CURRENT_TIMESTAMP, ${lostReason}, ${tag === 'Fechou' ? closedSaleId : null})
      ON DUPLICATE KEY UPDATE
        tag_changed_at = IF(tag <> ${tag} OR ${tag} = 'Pago' OR tag_changed_at IS NULL, CURRENT_TIMESTAMP, tag_changed_at),
        lost_reason    = ${lostReason},
        closed_sale_id = IF(${tag} = 'Fechou', COALESCE(${closedSaleId}, closed_sale_id), NULL),
        tag            = ${tag},
        updated_at     = CURRENT_TIMESTAMP
    `);
    console.log(`[upsertConversationTag] result=`, (result as any)?.affectedRows, 'changedRows=', (result as any)?.changedRows);

    // Remove any non-canonical (11-digit) row for the same number so the
    // listConversations JOIN never matches two conversations rows at once.
    if (legacyPhone) {
      const [del] = await db.execute(sql`
        DELETE FROM conversations WHERE phone = ${legacyPhone}
      `);
      const affected = (del as any)?.affectedRows ?? 0;
      if (affected > 0) {
        console.log(`[upsertConversationTag] deleted legacy row phone=${legacyPhone} (${affected} row)`);
      }
    }
  }

  async deleteConversationMessages(phone: string) {
    const digits = phone.replace(/\D/g, '');
    const alt = digits.startsWith('55') ? digits.slice(2) : `55${digits}`;
    await db
      .update(messages)
      .set({ deletedAt: new Date() })
      .where(
        and(
          isNull(messages.deletedAt),
          or(
            eq(messages.fromPhone, digits),
            eq(messages.fromPhone, alt),
            eq(messages.toPhone, digits),
            eq(messages.toPhone, alt)
          )
        )
      );
    // Also remove conversation tag record
    await db.execute(sql`DELETE FROM conversations WHERE phone = ${digits} OR phone = ${alt}`);
  }

  async getStatsToday() {
    // "today" in America/Sao_Paulo = UTC-3; compute start/end in UTC
    const todayResult = await db.execute(sql`
      SELECT
        SUM(CASE WHEN direction='outbound' THEN 1 ELSE 0 END) AS outboundToday,
        SUM(CASE WHEN direction='inbound'  THEN 1 ELSE 0 END) AS inboundToday
      FROM messages
      WHERE deleted_at IS NULL
        AND timestamp >= DATE(CONVERT_TZ(NOW(), '+00:00', '-03:00'))
        AND timestamp <  DATE(CONVERT_TZ(NOW(), '+00:00', '-03:00')) + INTERVAL 1 DAY
    `);

    const tagResult = await db.execute(sql`
      SELECT COALESCE(conv.tag, 'none') AS tag, COUNT(*) AS cnt
      FROM messages m
      LEFT JOIN conversations conv
        ON conv.phone = CASE WHEN m.direction='inbound' THEN m.from_phone ELSE m.to_phone END
      WHERE m.deleted_at IS NULL
        AND m.direction = 'inbound'
        AND m.timestamp >= DATE(CONVERT_TZ(NOW(), '+00:00', '-03:00'))
        AND m.timestamp <  DATE(CONVERT_TZ(NOW(), '+00:00', '-03:00')) + INTERVAL 1 DAY
      GROUP BY conv.tag
    `);

    const totals = ((todayResult as any)[0]?.[0]) ?? { outboundToday: 0, inboundToday: 0 };
    const tagRows: any[] = (tagResult as any)[0] ?? [];
    const inboundByTag: Record<string, number> = {};
    for (const row of tagRows) inboundByTag[row.tag ?? 'none'] = Number(row.cnt);

    return {
      outboundToday: Number(totals.outboundToday ?? 0),
      inboundToday:  Number(totals.inboundToday  ?? 0),
      inboundByTag,
    };
  }

  /**
   * Última mensagem RECEBIDA do contato (base da janela de 24h da Meta).
   * Considera também mensagens de conversas excluídas (a janela é da Meta, não da tela).
   * Lido pelo mesmo driver que gravou o `timestamp`, então o instante volta correto
   * independentemente do fuso — a comparação com "agora" é feita no service.
   */
  async getLastInboundAt(phone: string): Promise<Date | null> {
    const digits = phone.replace(/\D/g, '');
    const variants = [...new Set([digits, digits.startsWith('55') ? digits.slice(2) : `55${digits}`])];
    const [row] = await db
      .select({ last: sql<Date | null>`MAX(${messages.timestamp})`.mapWith(messages.timestamp) })
      .from(messages)
      .where(and(eq(messages.direction, 'inbound'), or(...variants.map(v => eq(messages.fromPhone, v)))));
    const last = row?.last ?? null;
    return last instanceof Date && !isNaN(last.getTime()) ? last : null;
  }

  async findById(id: string) {
    const [row] = await db.select().from(messages).where(eq(messages.id, id)).limit(1);
    return row ?? null;
  }

  async updateResent(id: string, data: { metaMessageId: string | null; mediaId: string; sentByUserId: string }) {
    await db.update(messages).set({
      metaMessageId: data.metaMessageId,
      mediaId: data.mediaId,
      sentByUserId: data.sentByUserId,
      status: 'sent',
      errorCode: null,
      errorMessage: null,
      timestamp: new Date(),
      updatedAt: new Date(),
    }).where(eq(messages.id, id));
  }

  async listChatHistory(phone: string, page: number, limit: number) {
    const offset = (page - 1) * limit;

    // Build phone variants to handle stored numbers with/without 55 prefix
    const digits = phone.replace(/\D/g, '');
    const variants = new Set([digits]);
    if (digits.startsWith('55')) variants.add(digits.slice(2));
    else variants.add(`55${digits}`);
    const phoneList = [...variants];

    return db
      .select()
      .from(messages)
      .where(
        and(
          isNull(messages.deletedAt),
          or(
            ...phoneList.map(p => eq(messages.fromPhone, p)),
            ...phoneList.map(p => eq(messages.toPhone, p))
          )
        )
      )
      .limit(limit)
      .offset(offset)
      .orderBy(desc(messages.timestamp));
  }
}
