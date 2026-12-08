import { Router } from 'express';
import { ReportController } from '../controllers/report.controller';
import { ensureAuthenticated } from '../middlewares/ensureAuthenticated';
import { ensureAuthorized } from '../middlewares/ensureAuthorized';
import { ensureTabAccess } from '../middlewares/ensureTabAccess';

const reportRouter = Router();
const reportController = new ReportController();

reportRouter.use(ensureAuthenticated);

reportRouter.get('/credit', ensureTabAccess('crediario'), reportController.getCreditReport);
reportRouter.get('/sellers', ensureAuthorized(['admin']), reportController.getSellerReport);
reportRouter.get('/ads', ensureAuthorized(['admin']), reportController.getAdsReport);
reportRouter.get('/delinquency-score', ensureAuthorized(['admin']), reportController.getDelinquencyScore);
reportRouter.get('/items-report/pdf', ensureAuthorized(['admin']), reportController.getItemsReport);
reportRouter.get('/monthly-summary/pdf', ensureAuthorized(['admin']), reportController.getMonthlySummary);

export { reportRouter };
