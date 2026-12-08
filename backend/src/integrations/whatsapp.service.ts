import axios from 'axios';
import dotenv from 'dotenv';

dotenv.config();

export class WhatsAppService {
  private token: string;
  private apiUrl: string;

  constructor() {
    this.token = process.env.WHATSAPP_API_TOKEN || '';
    this.apiUrl = process.env.WHATSAPP_API_URL || '';
  }

  /**
   * Envia uma mensagem baseada em template oficial.
   */
  private normalizePhone(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    return digits.startsWith('55') ? digits : `55${digits}`;
  }

  async sendTemplateMessage(to: string, templateName: string, components: any[]) {
    try {
      const cleanPhone = this.normalizePhone(to);
      
      const response = await axios.post(
        `${this.apiUrl}/messages`,
        {
          messaging_product: 'whatsapp',
          to: cleanPhone,
          type: 'template',
          template: {
            name: templateName,
            language: { code: 'pt_BR' },
            components,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/json',
          },
        }
      );

      return response.data;
    } catch (error: any) {
      console.error(`Erro ao enviar template ${templateName} para ${to}:`, error.response?.data || error.message);
      // Não lançamos erro aqui para não interromper processos em lote, apenas registramos
      return { error: true, message: error.message };
    }
  }

  /**
   * Envia uma mensagem de texto simples (usada para respostas e relatórios).
   */
  async sendTextMessage(to: string, text: string) {
    const cleanPhone = this.normalizePhone(to);
    const url = `${this.apiUrl}/messages`;
    const body = {
      messaging_product: 'whatsapp',
      to: cleanPhone,
      type: 'text',
      text: { body: text },
    };

    console.log('[WhatsApp] sendTextMessage →', {
      url,
      body: JSON.stringify(body),
      tokenPrefix: this.token ? this.token.slice(0, 10) + '...' : '(vazio)',
    });

    try {
      const response = await axios.post(url, body, {
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
      });

      console.log('[WhatsApp] sendTextMessage ✓ status:', response.status, 'data:', JSON.stringify(response.data));
      return response.data;
    } catch (error: any) {
      console.error('[WhatsApp] sendTextMessage ✗ status:', error.response?.status);
      console.error('[WhatsApp] sendTextMessage ✗ error completo:', JSON.stringify(error.response?.data ?? error.message));
      return { error: true, message: error.message };
    }
  }

  /**
   * Faz upload de um arquivo binário para a WhatsApp Media API.
   * Retorna o media_id que pode ser reutilizado para múltiplos envios.
   */
  async uploadMedia(buffer: Buffer, mimeType: string, filename: string): Promise<string> {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', new Blob([buffer], { type: mimeType }), filename);

    const response = await fetch(`${this.apiUrl}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      body: form,
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(`WhatsApp media upload falhou: ${JSON.stringify(errData)}`);
    }

    const data = await response.json() as any;
    console.log('[WhatsApp] uploadMedia ✓ mediaId:', data.id);
    return data.id;
  }

  /**
   * Resolve a URL de uma mídia recebida pelo webhook e retorna o buffer binário.
   * Usado pelo proxy endpoint para servir imagens, áudios, vídeos e documentos ao frontend.
   */
  async downloadMedia(mediaId: string): Promise<{ buffer: Buffer; mimeType: string }> {
    if (!this.token) {
      throw new Error('[downloadMedia] WHATSAPP_API_TOKEN não configurado');
    }

    console.log(`[downloadMedia] step1 — GET graph.facebook.com/v19.0/${mediaId}`);

    let metaRes: any;
    try {
      metaRes = await axios.get(
        `https://graph.facebook.com/v19.0/${mediaId}`,
        { headers: { Authorization: `Bearer ${this.token}` } }
      );
    } catch (err: any) {
      const detail = JSON.stringify(err.response?.data ?? err.message);
      console.error(`[downloadMedia] step1 ✗ status=${err.response?.status} detail=${detail}`);
      throw err;
    }

    const mediaUrl: string = metaRes.data.url;
    const mimeType: string = metaRes.data.mime_type || 'application/octet-stream';
    console.log(`[downloadMedia] step1 ✓ mimeType=${mimeType} url=${mediaUrl?.slice(0, 80)}...`);

    let dlRes: any;
    try {
      dlRes = await axios.get(mediaUrl, {
        headers: { Authorization: `Bearer ${this.token}` },
        responseType: 'arraybuffer',
      });
    } catch (err: any) {
      const raw = err.response?.data;
      const detail = raw
        ? Buffer.isBuffer(raw)
          ? raw.toString('utf8').slice(0, 200)
          : raw instanceof ArrayBuffer
            ? new TextDecoder().decode(raw).slice(0, 200)
            : JSON.stringify(raw)
        : err.message;
      console.error(`[downloadMedia] step2 ✗ status=${err.response?.status} detail=${detail}`);
      throw err;
    }

    console.log(`[downloadMedia] step2 ✓ bytes=${dlRes.data.byteLength}`);
    return { buffer: Buffer.from(dlRes.data), mimeType };
  }

  // ── Envio manual de mídia (tela de Mensagens) ───────────────────────────────
  // Diferente dos métodos acima, estes LANÇAM WhatsAppApiError com o código da Meta,
  // para a tela mostrar o motivo da recusa e permitir tentar de novo.

  /** Upload para /media com erro estruturado. Retorna o media_id. */
  async uploadMediaOrThrow(buffer: Buffer, mimeType: string, filename: string): Promise<string> {
    console.log(`[WhatsApp] uploadMediaOrThrow → type=${mimeType} filename=${filename} bytes=${buffer.length} head=${buffer.subarray(0, 4).toString('hex').toUpperCase()}`);
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', new Blob([buffer], { type: mimeType }), filename);

    let response: Response;
    try {
      response = await fetch(`${this.apiUrl}/media`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}` },
        body: form,
      });
    } catch (err: any) {
      throw new WhatsAppApiError(`Falha de rede no upload: ${err?.message}`, { httpStatus: 0 });
    }
    const data = await response.json().catch(() => ({})) as any;
    if (!response.ok || !data?.id) {
      console.error('[WhatsApp] uploadMediaOrThrow ✗', response.status, JSON.stringify(data));
      throw WhatsAppApiError.fromMeta(data?.error, response.status);
    }
    console.log('[WhatsApp] uploadMediaOrThrow ✓ mediaId:', data.id, 'bytes:', buffer.length);
    return data.id;
  }

  async sendImageMessage(to: string, mediaId: string, caption?: string | null) {
    const image: Record<string, any> = { id: mediaId };
    if (caption) image.caption = caption;
    return this.postMessageOrThrow(to, 'image', { image });
  }

  /**
   * Envia áudio. Com voice=true o WhatsApp mostra como mensagem de voz (bolinha);
   * exige OGG/Opus. Se a API recusar o parâmetro `voice` (código 100), reenvia sem ele.
   */
  async sendAudioMessage(to: string, mediaId: string, voice = true) {
    try {
      return await this.postMessageOrThrow(to, 'audio', { audio: voice ? { id: mediaId, voice: true } : { id: mediaId } });
    } catch (err) {
      if (voice && err instanceof WhatsAppApiError && err.code === 100 && /voice/i.test(err.details ?? err.message)) {
        console.warn('[WhatsApp] parâmetro voice recusado — reenviando áudio sem voice');
        return this.postMessageOrThrow(to, 'audio', { audio: { id: mediaId } });
      }
      throw err;
    }
  }

  private async postMessageOrThrow(to: string, type: string, payload: Record<string, any>) {
    const cleanPhone = this.normalizePhone(to);
    try {
      const response = await axios.post(
        `${this.apiUrl}/messages`,
        { messaging_product: 'whatsapp', recipient_type: 'individual', to: cleanPhone, type, ...payload },
        { headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' } },
      );
      console.log(`[WhatsApp] send ${type} ✓ para ${cleanPhone}`, JSON.stringify(response.data));
      return response.data as { messages?: { id: string }[] };
    } catch (error: any) {
      console.error(`[WhatsApp] send ${type} ✗ para ${cleanPhone}:`, JSON.stringify(error.response?.data ?? error.message));
      throw WhatsAppApiError.fromMeta(error.response?.data?.error, error.response?.status ?? 0, error.message);
    }
  }

  /**
   * Envia um documento (PDF, etc.) via media_id obtido em uploadMedia.
   */
  async sendDocumentMessage(to: string, mediaId: string, filename: string, caption: string) {
    const cleanPhone = this.normalizePhone(to);
    try {
      const response = await axios.post(
        `${this.apiUrl}/messages`,
        {
          messaging_product: 'whatsapp',
          to: cleanPhone,
          type: 'document',
          document: { id: mediaId, filename, caption },
        },
        {
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/json',
          },
        }
      );
      console.log(`[WhatsApp] sendDocumentMessage ✓ para ${cleanPhone}`);
      return response.data;
    } catch (error: any) {
      console.error(`[WhatsApp] sendDocumentMessage ✗ para ${cleanPhone}:`, error.response?.data || error.message);
      return { error: true, message: error.message };
    }
  }
}

/** Erro da Cloud API com o código da Meta (https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes). */
export class WhatsAppApiError extends Error {
  code?: number;
  subcode?: number;
  details?: string;
  httpStatus: number;

  constructor(message: string, opts: { code?: number; subcode?: number; details?: string; httpStatus: number }) {
    super(message);
    this.code = opts.code;
    this.subcode = opts.subcode;
    this.details = opts.details;
    this.httpStatus = opts.httpStatus;
  }

  static fromMeta(metaError: any, httpStatus: number, fallback = 'Erro desconhecido da Meta') {
    return new WhatsAppApiError(metaError?.message ?? fallback, {
      code: typeof metaError?.code === 'number' ? metaError.code : undefined,
      subcode: metaError?.error_subcode,
      details: metaError?.error_data?.details ?? metaError?.error_user_msg,
      httpStatus,
    });
  }

  /** Motivo em português para mostrar na tela. */
  toUserMessage(): string {
    switch (this.code) {
      case 131047:
        return 'Janela de 24h fechada — o cliente precisa responder antes, ou use um template.';
      case 131053:
        return 'A Meta não aceitou o arquivo (formato ou tamanho). Tente outro arquivo.';
      case 131051:
        return 'Tipo de mensagem não suportado pela Meta.';
      case 131026:
        return 'Não foi possível entregar: o número pode não ter WhatsApp ou não aceitar este tipo de mensagem.';
      case 131056:
      case 130429:
      case 131048:
        return 'Muitas mensagens em pouco tempo. Aguarde um minuto e tente de novo.';
      case 190:
        return 'Token do WhatsApp expirado ou inválido. Avise o administrador.';
      case 131000:
      case 1:
      case 2:
        return 'Instabilidade na Meta. Tente de novo em instantes.';
    }
    if (this.httpStatus === 0) return 'Sem conexão com a Meta. Tente de novo.';
    const detail = this.details || this.message;
    return `A Meta recusou o envio${this.code ? ` (código ${this.code})` : ''}: ${detail}`;
  }
}
