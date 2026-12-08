import { Router } from 'express';
import { MessageController } from '../controllers/message.controller';
import { ensureAuthenticated } from '../middlewares/ensureAuthenticated';
import { ensureTabAccess } from '../middlewares/ensureTabAccess';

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

// Atualizar tag/notas de CRM (legado, por id de mensagem)
messageRouter.patch('/:id/crm', messageController.updateCRM);

// Atualizar tag da conversa por telefone
messageRouter.put('/conversations/:phone/tag', messageController.updateConversationTag);

// Excluir conversa e suas mensagens
messageRouter.delete('/conversations/:phone', messageController.deleteConversation);

// Proxy autenticado para mídia recebida via WhatsApp (imagem, áudio, vídeo, documento, sticker)
messageRouter.get('/media/:mediaId', messageController.proxyMedia);

export { messageRouter };
