import { Request, Response } from 'express';
import { z } from 'zod';
import { generateCreditReportPdf, generateCreditReportExcel, ReportParams } from '../services/creditReport.service';
import { generateSellerReportPdf, generateSellerReportExcel } from '../services/sellerReport.service';
import { getDelinquencyScoreData, generateDelinquencyScorePdf, generateDelinquencyScoreExcel } from '../services/delinquencyScore.service';
import { generateSalesItemsReportPdf } from '../services/salesItemsReport.service';
import { generateMonthlySummaryPdf } from '../services/monthlySummary.service';
import { AdReferralService } from '../services/ad-referral.service';

const adReferralService = new AdReferralService();

export class ReportController {
  async getAdsReport(req: Request, res: Response) {
    const { startDate, endDate } = z.object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }).refine(d => d.startDate <= d.endDate, { message: 'Data inicial maior que a final' })
      .parse(req.query);

    const report = await adReferralService.getReport(startDate, endDate);
    return res.json(report);
  }

  async getCreditReport(req: Request, res: Response) {
    const schema = z.object({
      status: z.enum(['all', 'overdue', 'today', 'current', 'paid']).default('all'),
      customerId: z.string().optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      format: z.enum(['pdf', 'excel']).default('pdf'),
    });

    const parsed = schema.parse(req.query);

    const reportParams: ReportParams = {
      status: parsed.status,
      customerId: parsed.customerId,
      startDate: parsed.startDate,
      endDate: parsed.endDate,
      outputFormat: parsed.format,
    };

    const dateStr = new Date().toISOString().slice(0, 10);

    if (parsed.format === 'pdf') {
      const buffer = await generateCreditReportPdf(reportParams);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="relatorio-crediario-${dateStr}.pdf"`);
      return res.send(buffer);
    }

    const buffer = await generateCreditReportExcel(reportParams);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="relatorio-crediario-${dateStr}.xlsx"`);
    return res.send(buffer);
  }

  async getSellerReport(req: Request, res: Response) {
    const schema = z.object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      sellerId: z.string().optional(),
      commissionPercent: z.coerce.number().min(0).max(100).default(5),
      commissionPercentCash: z.coerce.number().min(0).max(100).default(5),
      format: z.enum(['pdf', 'excel']).default('pdf'),
    });

    const parsed = schema.parse(req.query);
    const dateStr = new Date().toISOString().slice(0, 10);

    const reportParams = {
      startDate: parsed.startDate,
      endDate: parsed.endDate,
      sellerId: parsed.sellerId,
      commissionPercent: parsed.commissionPercent,
      commissionPercentCash: parsed.commissionPercentCash,
      outputFormat: parsed.format as 'pdf' | 'excel',
    };

    if (parsed.format === 'pdf') {
      const buffer = await generateSellerReportPdf(reportParams);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="relatorio-vendedores-${dateStr}.pdf"`);
      return res.send(buffer);
    }

    const buffer = await generateSellerReportExcel(reportParams);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="relatorio-vendedores-${dateStr}.xlsx"`);
    return res.send(buffer);
  }

  async getDelinquencyScore(req: Request, res: Response) {
    const schema = z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      search: z.string().optional(),
      riskFilter: z.enum(['good', 'attention', 'high_risk', 'legal', 'agreement']).optional(),
      format: z.enum(['json', 'pdf', 'excel']).default('json'),
    });

    const parsed = schema.parse(req.query);
    const dateStr = new Date().toISOString().slice(0, 10);

    if (parsed.format === 'pdf') {
      const result = await getDelinquencyScoreData({ search: parsed.search, riskFilter: parsed.riskFilter, limit: 9999 });
      const buffer = await generateDelinquencyScorePdf(result.data);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="score-inadimplencia-${dateStr}.pdf"`);
      return res.send(buffer);
    }

    if (parsed.format === 'excel') {
      const result = await getDelinquencyScoreData({ search: parsed.search, riskFilter: parsed.riskFilter, limit: 9999 });
      const buffer = generateDelinquencyScoreExcel(result.data);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="score-inadimplencia-${dateStr}.xlsx"`);
      return res.send(buffer);
    }

    const result = await getDelinquencyScoreData({
      page: parsed.page,
      limit: parsed.limit,
      search: parsed.search,
      riskFilter: parsed.riskFilter,
    });
    return res.json(result);
  }

  async getMonthlySummary(req: Request, res: Response) {
    const spNow = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const schema = z.object({
      month: z.coerce.number().int().min(1).max(12).default(spNow.getUTCMonth() + 1),
      year:  z.coerce.number().int().min(2020).max(2100).default(spNow.getUTCFullYear()),
    });

    const parsed = schema.parse(req.query);
    const mm = parsed.month.toString().padStart(2, '0');
    const filename = `relatorio-geral-${parsed.year}-${mm}.pdf`;

    const buffer = await generateMonthlySummaryPdf(parsed.month, parsed.year);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buffer);
  }

  async getItemsReport(req: Request, res: Response) {
    const spNow = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const schema = z.object({
      month: z.coerce.number().int().min(1).max(12).default(spNow.getUTCMonth() + 1),
      year:  z.coerce.number().int().min(2020).max(2100).default(spNow.getUTCFullYear()),
    });

    const parsed = schema.parse(req.query);
    const mm = parsed.month.toString().padStart(2, '0');
    const filename = `itens-vendidos-${parsed.year}-${mm}.pdf`;

    const buffer = await generateSalesItemsReportPdf(parsed.month, parsed.year);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buffer);
  }
}
