/**
 * Teste de concorrência da baixa/estorno de parcela (trava FOR UPDATE + UPDATE condicional + 409).
 *
 * Cria um cliente, uma venda e uma parcela de TESTE (R$ 200,00), roda os cenários usando o
 * InstallmentService de verdade e, num bloco finally, APAGA tudo (parcela, venda, cliente e
 * todos os audit_logs ligados a eles) e confere com SELECT que sobraram 0 linhas.
 *
 * Blindagem contra cobrança/WhatsApp:
 *  - cliente "TESTE CONCORRENCIA - APAGAR", telefone inválido (não é número), customer_status = 'legal_process';
 *  - vencimento da parcela daqui a 60 dias;
 *  - só baixas PARCIAIS (nunca quita → handlePostPaymentMessages nunca é chamado);
 *  - além disso, TODAS as funções de envio do WhatsApp e handlePostPaymentMessages são substituídas
 *    por um bloqueio que NÃO envia nada e conta a chamada; se houver qualquer chamada, o teste falha.
 *
 * Uso: npx tsx src/scripts/test-installment-concurrency.ts
 */
import { db } from '../database';
import { sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { InstallmentService } from '../services/installment.service';
import { BillingService } from '../services/billing.service';
import { WhatsAppService } from '../integrations/whatsapp.service';

// ── Bloqueio de WhatsApp (antes de qualquer cenário) ─────────────────────────
const blockedCalls: string[] = [];
function block(proto: any, className: string, methods: string[]) {
  for (const m of methods) {
    if (typeof proto[m] !== 'function') continue;
    proto[m] = async () => {
      blockedCalls.push(`${className}.${m}`);
      throw new Error(`[TESTE] envio bloqueado: ${className}.${m}`);
    };
  }
}
block(WhatsAppService.prototype, 'WhatsAppService', [
  'sendTemplateMessage', 'sendTextMessage', 'sendImageMessage', 'sendAudioMessage',
  'sendDocumentMessage', 'postMessageOrThrow', 'uploadMedia', 'uploadMediaOrThrow',
]);
block(BillingService.prototype, 'BillingService', [
  'handlePostPaymentMessages', 'sendBillingMessage', 'sendManualBillingMessage',
]);

const service = new InstallmentService();
const short = uuidv4().replace(/-/g, '').slice(0, 10);
const CUSTOMER_ID = uuidv4();
const SALE_ID = uuidv4();
const INSTALLMENT_ID = uuidv4();
const FAKE_USER = '00000000-0000-0000-0000-0000000000f1';
const PAY_DATE = new Date().toISOString().slice(0, 10);
const DUE = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
const DUE_SQL = `${DUE.toISOString().slice(0, 10)} 15:00:00`; // 12:00 em São Paulo

type Outcome = { ok: boolean; status?: number; message?: string };

async function attempt(fn: () => Promise<unknown>): Promise<Outcome> {
  try {
    await fn();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, status: err.statusCode ?? 500, message: err.message };
  }
}

async function current() {
  const [rows] = (await db.execute(sql`
    SELECT status, paid_amount AS paidAmount FROM installments WHERE id = ${INSTALLMENT_ID}
  `)) as any;
  return rows[0] as { status: string; paidAmount: string };
}

let failures = 0;
function check(label: string, cond: boolean, detail: unknown) {
  console.log(`${cond ? 'OK  ' : 'FALHA'} ${label}`);
  console.log('      ', JSON.stringify(detail));
  if (!cond) failures++;
}

async function setup() {
  console.log('IDs de teste (para apagar na mão se algo der errado):');
  console.log(`  cliente : ${CUSTOMER_ID}`);
  console.log(`  venda   : ${SALE_ID}`);
  console.log(`  parcela : ${INSTALLMENT_ID}`);
  console.log(`  vencimento da parcela: ${DUE_SQL} (UTC)\n`);

  await db.execute(sql`
    INSERT INTO customers (id, name, phone, cpf, customer_status, in_legal_process)
    VALUES (${CUSTOMER_ID}, 'TESTE CONCORRENCIA - APAGAR', ${'TESTE-' + short}, ${'TST' + short}, 'legal_process', 1)
  `);
  await db.execute(sql`
    INSERT INTO sales (id, sale_number, customer_id, user_id, payment_method, total_amount, installments_count)
    VALUES (${SALE_ID}, ${'TESTE-' + short}, ${CUSTOMER_ID}, ${FAKE_USER}, 'installment', 200.00, 1)
  `);
  await db.execute(sql`
    INSERT INTO installments (id, sale_id, customer_id, installment_number, due_date, original_amount, paid_amount, status)
    VALUES (${INSTALLMENT_ID}, ${SALE_ID}, ${CUSTOMER_ID}, 1, ${DUE_SQL}, 200.00, 0.00, 'pending')
  `);
}

async function scenarios() {
  // 1) Dois usuários, mesma tela (pendente, R$ 0), parcial de R$ 50 ao mesmo tempo → 1 passa, 1 recebe 409.
  const r1 = await Promise.all([
    attempt(() => service.markAsPaid(INSTALLMENT_ID, { paidAmount: 50, paymentDate: PAY_DATE, expected: { status: 'pending', paidAmount: 0 } })),
    attempt(() => service.markAsPaid(INSTALLMENT_ID, { paidAmount: 50, paymentDate: PAY_DATE, expected: { status: 'pending', paidAmount: 0 } })),
  ]);
  const s1 = await current();
  check('1) baixas parciais simultâneas: 1 ok + 1 409', r1.filter(r => r.ok).length === 1 && r1.some(r => !r.ok && r.status === 409), r1);
  check('1) parcela ficou parcial com R$ 50 (sem soma dupla)', s1.status === 'partial' && Number(s1.paidAmount) === 50, s1);

  // 2) Tela antiga (ainda vê em aberto, R$ 0) depois da baixa → 409, nada muda.
  const r2 = await attempt(() => service.markAsPaid(INSTALLMENT_ID, { paidAmount: 50, paymentDate: PAY_DATE, expected: { status: 'overdue', paidAmount: 0 } }));
  const s2 = await current();
  check('2) baixa com tela antiga → 409', !r2.ok && r2.status === 409, r2);
  check('2) valor continua R$ 50', Number(s2.paidAmount) === 50, s2);

  // 3) Sem "expected" (navegador com versão antiga): as duas passam, mas em fila → nenhuma se perde (50+30+30=110).
  const r3 = await Promise.all([
    attempt(() => service.markAsPaid(INSTALLMENT_ID, { paidAmount: 30, paymentDate: PAY_DATE })),
    attempt(() => service.markAsPaid(INSTALLMENT_ID, { paidAmount: 30, paymentDate: PAY_DATE })),
  ]);
  const s3 = await current();
  check('3) sem expected: as duas gravam em fila (R$ 110, nenhuma perdida)', r3.every(r => r.ok) && Number(s3.paidAmount) === 110, { r3, s3 });

  // 4) Dois estornos simultâneos vendo (parcial, R$ 110) → 1 passa, 1 recebe 409.
  const r4 = await Promise.all([
    attempt(() => service.revertPayment(INSTALLMENT_ID, undefined, { status: 'partial', paidAmount: 110 })),
    attempt(() => service.revertPayment(INSTALLMENT_ID, undefined, { status: 'partial', paidAmount: 110 })),
  ]);
  const s4 = await current();
  check('4) estornos simultâneos: 1 ok + 1 409', r4.filter(r => r.ok).length === 1 && r4.some(r => !r.ok && r.status === 409), r4);
  check('4) parcela voltou a pendente, R$ 0', s4.status === 'pending' && Number(s4.paidAmount) === 0, s4);

  // 5) Audit logs: exatamente 1 por gravação efetiva (3 baixas, 1 estorno).
  const [logs] = (await db.execute(sql`
    SELECT action, COUNT(*) AS n FROM audit_logs WHERE entity_id = ${INSTALLMENT_ID} GROUP BY action
  `)) as any;
  const count = (a: string) => Number((logs as any[]).find(l => l.action === a)?.n ?? 0);
  check('5) audit_logs só das gravações efetivas (3 baixas, 1 estorno)', count('MARK_INSTALLMENT_PAID') === 3 && count('REVERT_INSTALLMENT_PAYMENT') === 1, logs);
}

async function cleanup() {
  console.log('\nLimpeza:');
  const ids = [CUSTOMER_ID, SALE_ID, INSTALLMENT_ID];
  const steps: [string, any][] = [
    ['audit_logs', sql`DELETE FROM audit_logs WHERE entity_id IN (${CUSTOMER_ID}, ${SALE_ID}, ${INSTALLMENT_ID})`],
    ['installments', sql`DELETE FROM installments WHERE id = ${INSTALLMENT_ID} OR sale_id = ${SALE_ID} OR customer_id = ${CUSTOMER_ID}`],
    ['sales', sql`DELETE FROM sales WHERE id = ${SALE_ID}`],
    ['customers', sql`DELETE FROM customers WHERE id = ${CUSTOMER_ID}`],
  ];
  for (const [table, stmt] of steps) {
    try {
      const [res] = (await db.execute(stmt)) as any;
      console.log(`  DELETE ${table}: ${res?.affectedRows ?? 0} linha(s)`);
    } catch (err: any) {
      failures++;
      console.error(`  DELETE ${table} FALHOU:`, err.message);
    }
  }

  const [rows] = (await db.execute(sql`
    SELECT
      (SELECT COUNT(*) FROM audit_logs   WHERE entity_id IN (${ids[0]}, ${ids[1]}, ${ids[2]})) AS auditLogs,
      (SELECT COUNT(*) FROM installments WHERE id = ${INSTALLMENT_ID} OR sale_id = ${SALE_ID} OR customer_id = ${CUSTOMER_ID}) AS installments,
      (SELECT COUNT(*) FROM sales        WHERE id = ${SALE_ID}) AS sales,
      (SELECT COUNT(*) FROM customers    WHERE id = ${CUSTOMER_ID}) AS customers
  `)) as any;
  const left = rows[0];
  const total = Object.values(left).reduce((s: number, v: any) => s + Number(v), 0);
  console.log('  Conferência (SELECT após a limpeza):', JSON.stringify(left));
  console.log(total === 0 ? '  → 0 linhas de teste restantes.' : `  → ATENÇÃO: ${total} linha(s) de teste restante(s)!`);
  if (total !== 0) failures++;
}

(async () => {
  try {
    await setup();
    await scenarios();
  } catch (err) {
    failures++;
    console.error('Erro no teste:', err);
  } finally {
    await cleanup();
    console.log(`\nChamadas de WhatsApp bloqueadas: ${blockedCalls.length}${blockedCalls.length ? ' → ' + blockedCalls.join(', ') : ''}`);
    if (blockedCalls.length) failures++;
    console.log(failures === 0 ? 'RESULTADO: tudo OK' : `RESULTADO: ${failures} falha(s)`);
    process.exit(failures === 0 ? 0 : 1);
  }
})();
