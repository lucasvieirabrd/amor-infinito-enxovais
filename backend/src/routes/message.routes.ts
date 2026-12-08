import { Router } from 'express';
import { MessageController } from '../controllers/message.controller';
import { ensureAuthenticated } from '../middlewares/ensureAuthenticated';
import { ensureTabAccess } from '../middlewares/ensureTabAccess';
import { ensureAuthorized } from '../middlewares/ensureAuthorized';
import { AppError } from '../utils/AppError';
import multer from 'multer';
import { Request, Response, NextFunction } from 'express';

// Upload de mídia para envio: só em memória. 20 MB de folga sobre o arquivo cru
// (o limite da Meta — 5 MB imagem / 16 MB áudio — é conferido depois de processar).
const mediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
});

/** Converte erros do multer em mensagens claras (sem cair no 500 genérico). */
function uploadSingle(field: string) {
  const handler = mediaUpload.single(field);
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, (err: any) => {
      if (!err) return next();
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return next(new AppError('Arquivo muito grande (máx. 20 MB).', 413));
      }
      return next(new AppError('Falha ao receber o arquivo. Tente de novo.', 400));
    });
  };
}

const messageRouter = Router();
const messageController = new MessageController();

// Todas as rotas de mensagens requerem autenticação
messageRouter.use(ensureAuthenticated);
messageRouter.use(ensureTabAccess('mensagens'));

// Busca de contatos para modal Nova Conversa (retorna apenas id, name, phone)
messageRouter.get('/contacts', messageController.getContacts);

// Listar conversas ativas
messageRouter.get('/conversations', messageController.listConversations);

// Estatísticas do dia
messageRouter.get('/stats/today', messageController.getStatsToday);

// Resumo do Funil de Vendas (leads de anúncio na semana e quantos fecharam)
messageRouter.get('/funnel/summary', messageController.getFunnelSummary);

// Histórico de chat por telefone
messageRouter.get('/history/:phone', messageController.getChatHistory);

// Enviar mensagem manual (estilo chat)
messageRouter.post('/send', messageController.sendMessage);

// Enviar imagem ou áudio gravado (multipart, campo "file")
messageRouter.post('/send-media', uploadSingle('file'), messageController.sendMedia);

// Reenviar mídia que a Meta marcou como falha (usa a cópia guardada)
messageRouter.post('/:id/resend-media', messageController.resendMedia);

// Janela de 24h (mensagem livre só se o cliente escreveu nas últimas 24h)
messageRouter.get('/window/:phone', messageController.getWindow);

// Espaço ocupado pelas mídias guardadas — só admin
messageRouter.get('/media-usage', ensureAuthorized(['admin']), messageController.getMediaUsage);

// Atualizar tag/notas de CRM (legado, por id de mensagem)
messageRouter.patch('/:id/crm', messageController.updateCRM);

// Atualizar tag da conversa por telefone
messageRouter.put('/conversations/:phone/tag', messageController.updateConversationTag);

// Excluir conversa e suas mensagens
messageRouter.delete('/conversations/:phone', messageController.deleteConversation);

// Proxy autenticado para mídia recebida via WhatsApp (imagem, áudio, vídeo, documento, sticker)
messageRouter.get('/media/:mediaId', messageController.proxyMedia);

export { messageRouter };
