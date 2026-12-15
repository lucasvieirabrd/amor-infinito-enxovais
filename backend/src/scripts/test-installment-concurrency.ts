/**
 * Teste de concorrência da baixa/estorno de parcela (trava FOR UPDATE + UPDATE condicional + 409).
 *
 * Cria UMA parcela de teste (R$ 200,00, cliente/venda fictícios), roda os cenários usando o
 * InstallmentService de verdade e no fim APAGA a parcela e os audit_logs dela.
 * Só usa baixas PARCIAIS → nenhuma mensagem de WhatsApp é enviada.
 *
 * Uso: npx tsx src/scripts/test-installment-concurrency.ts
 */
import { db } from '../database';
import { sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { InstallmentService } from '../services/installment.service';

const service = new InstallmentService();
const TEST_ID = uuidv4();
const FAKE_CUSTOMER = '00000000-0000-0000-0000-0000000000c1';
const FAKE_SALE = '00000000-0000-0000-0000-0000000000a1';
const TODAY = new Date().toISOString().slice(0, 10);

type Outcome = { ok: true } | { ok: false; status: number; message: string };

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
    SELECT status, paid_amount AS paidAmount FROM installments WHERE id = ${TEST_ID}
  `)) as any;
  return rows[0] as { status: string; paidAmount: string };
}

let failures = 0;
function check(label: string, cond: boolean, detail: unknown) {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${label}`, detail);
  if (!cond) failures++;
}

async function main() {
  await db.execute(sql`
    INSERT INTO installments (id, sale_id, customer_id, installment_number, due_date, original_amount, paid_amount, status)
    VALUES (${TEST_ID}, ${FAKE_SALE}, ${FAKE_CUSTOMER}, 99, '2099-12-31 12:00:00', 200.00, 0.00, 'pending')
  `);

  // 1) Dois usuários, mesma tela (pendente, R$ 0), parcial de R$ 50 ao mesmo tempo → 1 passa, 1 recebe 409.
  const r1 = await Promise.all([
    attempt(() => service.markAsPaid(TEST_ID, { paidAmount: 50, paymentDate: TODAY, expected: { status: 'pending', paidAmount: 0 } })),
    attempt(() => service.markAsPaid(TEST_ID, { paidAmount: 50, paymentDate: TODAY, expected: { status: 'pending', paidAmount: 0 } })),
  ]);
  const s1 = await current();
  check('1) baixas parciais simultâneas: 1 ok + 1 409', r1.filter(r => r.ok).length === 1 && r1.some(r => !r.ok && r.status === 409), r1);
  check('1) parcela ficou parcial com R$ 50 (sem soma dupla)', s1.status === 'partial' && Number(s1.paidAmount) === 50, s1);

  // 2) Tela antiga (ainda vê pendente, R$ 0) depois da baixa → 409, nada muda.
  const r2 = await attempt(() => service.markAsPaid(TEST_ID, { paidAmount: 50, paymentDate: TODAY, expected: { status: 'overdue', paidAmount: 0 } }));
  const s2 = await current();
  check('2) baixa com tela antiga → 409', !r2.ok && r2.status === 409, r2);
  check('2) valor continua R$ 50', Number(s2.paidAmount) === 50, s2);

  // 3) Sem "expected" (navegador com versão antiga): as duas passam, mas em fila → nenhuma se perde (50+30+30=110).
  const r3 = await Promise.all([
    attempt(() => service.markAsPaid(TEST_ID, { paidAmount: 30, paymentDate: TODAY })),
    attempt(() => service.markAsPaid(TEST_ID, { paidAmount: 30, paymentDate: TODAY })),
  ]);
  const s3 = await current();
  check('3) sem expected: as duas gravam em fila (R$ 110)', r3.every(r => r.ok) && Number(s3.paidAmount) === 110, { r3, s3 });

  // 4) Dois estornos simultâneos vendo (parcial, R$ 110) → 1 passa, 1 recebe 409.
  const r4 = await Promise.all([
    attempt(() => service.revertPayment(TEST_ID, undefined, { status: 'partial', paidAmount: 110 })),
    attempt(() => service.revertPayment(TEST_ID, undefined, { status: 'partial', paidAmount: 110 })),
  ]);
  const s4 = await current();
  check('4) estornos simultâneos: 1 ok + 1 409', r4.filter(r => r.ok).length === 1 && r4.some(r => !r.ok && r.status === 409), r4);
  check('4) parcela voltou a pendente, R$ 0', s4.status === 'pending' && Number(s4.paidAmount) === 0, s4);

  // 5) Audit logs: exatamente 1 por gravação efetiva (1 + 2 baixas, 1 estorno).
  const [logs] = (await db.execute(sql`
    SELECT action, COUNT(*) AS n FROM audit_logs WHERE entity_id = ${TEST_ID} GROUP BY action
  `)) as any;
  const count = (a: string) => Number((logs as any[]).find(l => l.action === a)?.n ?? 0);
  check('5) audit_logs só das gravações efetivas (3 baixas, 1 estorno)', count('MARK_INSTALLMENT_PAID') === 3 && count('REVERT_INSTALLMENT_PAYMENT') === 1, logs);
}

main()
  .catch(err => {
    failures++;
    console.error('Erro no teste:', err);
  })
  .finally(async () => {
    await db.execute(sql`DELETE FROM audit_logs WHERE entity_id = ${TEST_ID}`);
    await db.execute(sql`DELETE FROM installments WHERE id = ${TEST_ID}`);
    console.log(`\nParcela de teste ${TEST_ID} e seus audit_logs removidos.`);
    console.log(failures === 0 ? 'RESULTADO: tudo OK' : `RESULTADO: ${failures} falha(s)`);
    process.exit(failures === 0 ? 0 : 1);
  });
