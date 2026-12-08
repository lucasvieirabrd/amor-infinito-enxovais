import { db } from '../database';
import { adReferrals } from '../database/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

export interface AdReferralInput {
  phone: string;               // normalizado (13 dígitos com 55)
  customerId: string | null;
  metaMessageId: string;
  sourceType: string;
  sourceId: string | null;
  headline: string | null;
  body: string | null;
  sourceUrl: string | null;
  ctwaClid: string | null;
  contactName: string | null;
  arrivedAt: Date;
}

const ER_DUP_ENTRY = 1062;

function isDupOn(err: any, keyName: string): boolean {
  const errno = err?.errno ?? err?.cause?.errno;
  const msg = String(err?.message ?? err?.cause?.message ?? '');
  return errno === ER_DUP_ENTRY && msg.includes(keyName);
}

function rowsOf(result: any): any[] {
  return (result as any)[0] ?? [];
}

export class AdReferralRepository {
  async findFirstTouchByPhone(phone: string) {
    const rows = await db
      .select()
      .from(adReferrals)
      .where(and(eq(adReferrals.phone, phone), eq(adReferrals.isFirstTouch, true), isNull(adReferrals.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  }

  /**
   * Registra uma chegada via anúncio (first touch: a primeira chegada do telefone
   * vira a origem; as seguintes ficam só como histórico).
   * Retorna null se o message_id já foi processado (idempotência).
   * A corrida entre dois webhooks simultâneos é resolvida pela UNIQUE uq_adref_first_touch.
   */
  async registerArrival(data: AdReferralInput): Promise<{ id: string; isFirstTouch: boolean } | null> {
    const existingFirst = await this.findFirstTouchByPhone(data.phone);
    const wasCustomer = !!data.customerId;

    const insert = async (isFirstTouch: boolean) => {
      const id = uuidv4();
      await db.insert(adReferrals).values({ ...data, id, isFirstTouch, wasCustomer });
      return { id, isFirstTouch };
    };

    try {
      return await insert(!existingFirst);
    } catch (err: any) {
      if (isDupOn(err, 'uq_adref_meta_message')) return null;
      if (!existingFirst && isDupOn(err, 'uq_adref_first_touch')) {
        try {
          return await insert(false);
        } catch (err2: any) {
          if (isDupOn(err2, 'uq_adref_meta_message')) return null;
          throw err2;
        }
      }
      throw err;
    }
  }

  /** Liga as chegadas de um telefone ao cliente recém-cadastrado. */
  async linkCustomer(phone: string, customerId: string) {
    await db
      .update(adReferrals)
      .set({ customerId })
      .where(and(eq(adReferrals.phone, phone), isNull(adReferrals.customerId), isNull(adReferrals.deletedAt)));
  }

  /**
   * Leads de anúncio (first touch de quem não era cliente) que chegaram na semana
   * corrente (segunda a domingo, America/Sao_Paulo) e quantos estão em "Fechou".
   */
  async getWeekSummary(weekStart: string, weekEnd: string) {
    const result = await db.execute(sql`
      SELECT
        COUNT(*) AS leads,
        COALESCE(SUM(CASE WHEN conv.tag = 'Fechou' THEN 1 ELSE 0 END), 0) AS closed
      FROM ad_referrals ar
      LEFT JOIN conversations conv
        ON conv.phone COLLATE utf8mb4_0900_ai_ci = ar.phone COLLATE utf8mb4_0900_ai_ci
      WHERE ar.is_first_touch = 1
        AND ar.was_customer = 0
        AND ar.deleted_at IS NULL
        AND DATE(CONVERT_TZ(ar.arrived_at, '+00:00', '-03:00')) >= ${weekStart}
        AND DATE(CONVERT_TZ(ar.arrived_at, '+00:00', '-03:00')) <= ${weekEnd}
    `);
    const row = rowsOf(result)[0] ?? {};
    return { leads: Number(row.leads ?? 0), closed: Number(row.closed ?? 0) };
  }

  /**
   * Relatório por anúncio (source_id). Base: first touch com chegada no período (SP).
   * - convertidos: leads (não eram clientes) cujo cadastro de cliente leva esta origem
   * - jaClientes: chegaram já sendo clientes
   * - perdidos: conversa hoje em "Perdido"
   * - vendas: só VEN não canceladas, no período e após a chegada pelo anúncio
   */
  async getReport(startDate: string, endDate: string) {
    const result = await db.execute(sql`
      WITH ft AS (
        SELECT ar.id, ar.phone, ar.source_id, ar.headline, ar.arrived_at,
               ar.customer_id, ar.was_customer
        FROM ad_referrals ar
        WHERE ar.is_first_touch = 1
          AND ar.deleted_at IS NULL
          AND DATE(CONVERT_TZ(ar.arrived_at, '+00:00', '-03:00')) >= ${startDate}
          AND DATE(CONVERT_TZ(ar.arrived_at, '+00:00', '-03:00')) <= ${endDate}
      ),
      sv AS (
        SELECT ft.id AS ft_id, COUNT(s.id) AS cnt, SUM(s.total_amount) AS total
        FROM ft
        INNER JOIN sales s
          ON s.customer_id COLLATE utf8mb4_0900_ai_ci = ft.customer_id COLLATE utf8mb4_0900_ai_ci
        WHERE s.deleted_at IS NULL
          AND s.sale_number LIKE 'VEN-%'
          AND s.sale_date >= ft.arrived_at
          AND DATE(CONVERT_TZ(s.sale_date, '+00:00', '-03:00')) >= ${startDate}
          AND DATE(CONVERT_TZ(s.sale_date, '+00:00', '-03:00')) <= ${endDate}
        GROUP BY ft.id
      )
      SELECT
        COALESCE(ft.source_id, '')                                         AS sourceId,
        MAX(ft.headline)                                                   AS headline,
        COUNT(*)                                                           AS contacts,
        SUM(CASE WHEN ft.was_customer = 1 THEN 1 ELSE 0 END)               AS existingCustomers,
        SUM(CASE WHEN ft.was_customer = 0 AND c.id IS NOT NULL THEN 1 ELSE 0 END) AS converted,
        SUM(CASE WHEN conv.tag = 'Perdido' THEN 1 ELSE 0 END)              AS lost,
        COALESCE(SUM(sv.cnt), 0)                                           AS salesCount,
        COALESCE(SUM(sv.total), 0)                                         AS salesTotal
      FROM ft
      LEFT JOIN customers c
        ON c.origin_ad_referral_id COLLATE utf8mb4_0900_ai_ci = ft.id COLLATE utf8mb4_0900_ai_ci
       AND c.deleted_at IS NULL
      LEFT JOIN conversations conv
        ON conv.phone COLLATE utf8mb4_0900_ai_ci = ft.phone COLLATE utf8mb4_0900_ai_ci
      LEFT JOIN sv ON sv.ft_id = ft.id
      GROUP BY COALESCE(ft.source_id, '')
      ORDER BY contacts DESC
    `);

    return rowsOf(result).map((r: any) => ({
      sourceId: r.sourceId || null,
      headline: r.headline ?? null,
      contacts: Number(r.contacts ?? 0),
      existingCustomers: Number(r.existingCustomers ?? 0),
      converted: Number(r.converted ?? 0),
      lost: Number(r.lost ?? 0),
      salesCount: Number(r.salesCount ?? 0),
      salesTotal: Number(r.salesTotal ?? 0),
    }));
  }
}
