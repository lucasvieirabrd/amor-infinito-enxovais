import React, { useEffect, useRef, useState } from 'react';
import { FiSend, FiPaperclip, FiMic, FiSquare, FiTrash2, FiX, FiLock, FiRefreshCw } from 'react-icons/fi';
import { Button } from '../../components/ui';

// ─── Limites ──────────────────────────────────────────────────────────────────

export const IMAGE_MAX_SIDE = 1600;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;   // limite da Meta
export const AUDIO_MAX_BYTES = 16 * 1024 * 1024;  // limite da Meta
export const AUDIO_MAX_SECONDS = 300;             // 5 minutos

export const WINDOW_CLOSED_TEXT = 'Janela de 24h fechada — o cliente precisa responder antes, ou use um template.';

const fmtDuration = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export const formatBytes = (n: number) => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2).replace('.', ',')} GB`;
};

// ─── Imagem: reduz para ≤1600px em JPEG (e ≤5 MB) no navegador ────────────────

async function loadBitmap(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      // imageOrientation 'from-image' respeita o EXIF (foto de celular "deitada")
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch { /* cai no <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode'));
      el.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

const canvasToJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));

export async function prepareImage(file: File): Promise<Blob> {
  if (!['image/jpeg', 'image/png'].includes(file.type)) {
    throw new Error('Formato não aceito. Escolha uma imagem JPEG ou PNG.');
  }
  let bmp;
  try {
    bmp = await loadBitmap(file);
  } catch {
    throw new Error('Não foi possível abrir esta imagem. Tente outra.');
  }
  try {
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Seu navegador não conseguiu processar a imagem.');
    ctx.fillStyle = '#ffffff'; // PNG transparente → fundo branco
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp.source, 0, 0, w, h);
    for (const q of [0.85, 0.75, 0.65, 0.5]) {
      const blob = await canvasToJpeg(canvas, q);
      if (blob && blob.size <= IMAGE_MAX_BYTES) return blob;
    }
    throw new Error('Imagem grande demais mesmo depois de comprimida (máx. 5 MB).');
  } finally {
    bmp.close();
  }
}

// ─── Áudio: gravação (tocar para começar / tocar para parar) ─────────────────

function pickAudioMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
  return candidates.find(t => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } });
}

function micErrorMessage(err: any): string {
  const name = err?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'O navegador bloqueou o microfone. Toque no cadeado ao lado do endereço do site, permita o Microfone e tente de novo.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Nenhum microfone encontrado neste aparelho.';
  if (name === 'NotReadableError') return 'O microfone está sendo usado por outro aplicativo. Feche-o e tente de novo.';
  return 'Não foi possível acessar o microfone.';
}

type RecState =
  | { phase: 'idle' }
  | { phase: 'recording'; startedAt: number }
  | { phase: 'review'; blob: Blob; url: string; seconds: number };

// ─── Componente ───────────────────────────────────────────────────────────────

export interface ChatComposerProps {
  /** false = fora da janela de 24h: bloqueia texto, anexo e microfone */
  windowOpen: boolean;
  newMessage: string;
  setNewMessage: React.Dispatch<React.SetStateAction<string>>;
  handleSend: (e: React.FormEvent) => void;
  sendIsPending: boolean;
  sendError: string | null;
  onSendImage: (blob: Blob, caption: string) => void;
  onSendAudio: (blob: Blob, seconds: number) => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  windowOpen, newMessage, setNewMessage, handleSend, sendIsPending, sendError, onSendImage, onSendAudio,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [imageDraft, setImageDraft] = useState<{ blob: Blob; url: string; caption: string } | null>(null);
  const [processing, setProcessing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const [rec, setRec] = useState<RecState>({ phase: 'idle' });
  const [elapsed, setElapsed] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const discardRef = useRef(false);

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
  };

  // Limpeza ao sair da conversa
  useEffect(() => () => {
    discardRef.current = true;
    try { recorderRef.current?.state !== 'inactive' && recorderRef.current?.stop(); } catch { /* ignore */ }
    stopTracks();
  }, []);

  // Libera as URLs de prévia quando deixam de ser usadas (dependem só da URL, não da legenda)
  const draftUrl = imageDraft?.url ?? null;
  useEffect(() => () => { if (draftUrl) URL.revokeObjectURL(draftUrl); }, [draftUrl]);
  const reviewUrl = rec.phase === 'review' ? rec.url : null;
  useEffect(() => () => { if (reviewUrl) URL.revokeObjectURL(reviewUrl); }, [reviewUrl]);

  // Cronômetro + parada automática aos 5 minutos
  useEffect(() => {
    if (rec.phase !== 'recording') return;
    const tick = () => {
      const s = (Date.now() - rec.startedAt) / 1000;
      setElapsed(s);
      if (s >= AUDIO_MAX_SECONDS) stopRecording();
    };
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec]);

  // Janela fechou no meio do caminho: descarta rascunhos
  useEffect(() => {
    if (windowOpen) return;
    if (rec.phase === 'recording') cancelRecording();
    if (rec.phase === 'review') setRec({ phase: 'idle' });
    setImageDraft(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowOpen]);

  // ── Imagem ──────────────────────────────────────────────────────────────────
  const handlePickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite escolher o mesmo arquivo de novo
    if (!file) return;
    setLocalError(null);
    setProcessing(true);
    try {
      const blob = await prepareImage(file);
      setImageDraft({ blob, url: URL.createObjectURL(blob), caption: '' });
    } catch (err: any) {
      setLocalError(err?.message ?? 'Não foi possível preparar a imagem.');
    } finally {
      setProcessing(false);
    }
  };

  const confirmImage = () => {
    if (!imageDraft) return;
    onSendImage(imageDraft.blob, imageDraft.caption.trim());
    setImageDraft(null);
  };

  // ── Áudio ───────────────────────────────────────────────────────────────────
  const startRecording = async () => {
    setLocalError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setLocalError('Este navegador não permite gravar áudio aqui. Use o Chrome ou o Safari atualizados.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      setLocalError(micErrorMessage(err));
      return;
    }
    streamRef.current = stream;
    const mimeType = pickAudioMime();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 }) : new MediaRecorder(stream);
    } catch {
      stopTracks();
      setLocalError('Não foi possível iniciar a gravação neste navegador.');
      return;
    }
    chunksRef.current = [];
    discardRef.current = false;
    const startedAt = Date.now();
    recorder.ondataavailable = ev => { if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data); };
    recorder.onstop = () => {
      stopTracks();
      if (discardRef.current) { setRec({ phase: 'idle' }); return; }
      const blob = new Blob(chunksRef.current, { type: recorder.mimeType || mimeType || 'audio/webm' });
      const seconds = Math.min(AUDIO_MAX_SECONDS, (Date.now() - startedAt) / 1000);
      if (blob.size === 0 || seconds < 0.5) {
        setRec({ phase: 'idle' });
        setLocalError('Gravação muito curta. Toque no microfone, fale e toque de novo para parar.');
        return;
      }
      if (blob.size > AUDIO_MAX_BYTES) {
        setRec({ phase: 'idle' });
        setLocalError('Áudio grande demais (máx. 16 MB). Grave uma mensagem mais curta.');
        return;
      }
      setRec({ phase: 'review', blob, url: URL.createObjectURL(blob), seconds });
    };
    recorderRef.current = recorder;
    recorder.start(1000);
    setElapsed(0);
    setRec({ phase: 'recording', startedAt });
  };

  const stopRecording = () => {
    const r = recorderRef.current;
    if (r && r.state !== 'inactive') r.stop();
  };

  const cancelRecording = () => {
    discardRef.current = true;
    const r = recorderRef.current;
    if (r && r.state !== 'inactive') r.stop();
    else { stopTracks(); setRec({ phase: 'idle' }); }
  };

  const confirmAudio = () => {
    if (rec.phase !== 'review') return;
    onSendAudio(rec.blob, rec.seconds);
    setRec({ phase: 'idle' });
  };

  const error = localError ?? sendError;

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="flex-shrink-0 border-t border-gray-200 p-3 space-y-2">
      {!windowOpen && (
        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">
          <FiLock size={14} className="flex-shrink-0 mt-0.5" />
          <span>{WINDOW_CLOSED_TEXT}</span>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-xs text-red-700">
          <span className="flex-1">{error}</span>
          {localError && (
            <button type="button" onClick={() => setLocalError(null)} className="text-red-400 hover:text-red-600" aria-label="Fechar aviso">
              <FiX size={14} />
            </button>
          )}
        </div>
      )}

      {/* Prévia da imagem antes de enviar */}
      {imageDraft && (
        <div className="border border-gray-200 rounded-xl p-3 bg-gray-50 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-gray-600">Prévia da imagem</p>
            <button type="button" onClick={() => setImageDraft(null)} className="text-gray-400 hover:text-gray-600" aria-label="Cancelar imagem">
              <FiX size={18} />
            </button>
          </div>
          <img src={imageDraft.url} alt="Prévia" className="max-h-56 max-w-full rounded-lg object-contain mx-auto bg-white" />
          <p className="text-[11px] text-gray-400 text-center">{formatBytes(imageDraft.blob.size)}</p>
          <div className="flex gap-2">
            <input
              type="text"
              value={imageDraft.caption}
              onChange={e => setImageDraft(d => d ? { ...d, caption: e.target.value } : d)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); confirmImage(); } }}
              placeholder="Legenda (opcional)"
              maxLength={1024}
              className="input-base flex-1 text-sm"
              autoFocus
            />
            <Button variant="primary" type="button" onClick={confirmImage} className="flex items-center gap-1.5">
              <FiSend size={16} /> <span className="hidden sm:inline">Enviar</span>
            </Button>
          </div>
        </div>
      )}

      {/* Gravando */}
      {rec.phase === 'recording' && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={cancelRecording}
            className="p-3 rounded-full text-gray-500 hover:bg-gray-100" aria-label="Cancelar gravação" title="Cancelar">
            <FiTrash2 size={20} />
          </button>
          <div className="flex-1 flex items-center gap-2 bg-red-50 border border-red-200 rounded-full px-4 py-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
            <span className="text-sm font-mono text-red-700">{fmtDuration(elapsed)}</span>
            <span className="text-xs text-red-500 truncate">Gravando… toque em ■ para parar (máx. 5:00)</span>
          </div>
          <button type="button" onClick={stopRecording}
            className="p-3 rounded-full bg-red-500 text-white hover:bg-red-600" aria-label="Parar gravação" title="Parar">
            <FiSquare size={18} />
          </button>
        </div>
      )}

      {/* Revisão do áudio gravado */}
      {rec.phase === 'review' && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setRec({ phase: 'idle' })}
            className="p-3 rounded-full text-gray-500 hover:bg-gray-100" aria-label="Descartar áudio" title="Descartar">
            <FiTrash2 size={20} />
          </button>
          <audio controls src={rec.url} className="h-10 flex-1 min-w-0" />
          <span className="text-xs text-gray-500 font-mono">{fmtDuration(rec.seconds)}</span>
          <Button variant="primary" type="button" onClick={confirmAudio} className="flex items-center gap-1.5" title="Enviar áudio">
            <FiSend size={16} />
          </Button>
        </div>
      )}

      {/* Barra normal */}
      {rec.phase === 'idle' && !imageDraft && (
        <form onSubmit={handleSend} className="flex gap-2 items-center">
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png"
            className="hidden"
            onChange={handlePickFile}
          />
          <button type="button"
            onClick={() => fileRef.current?.click()}
            disabled={!windowOpen || processing}
            className="p-2.5 rounded-full text-gray-500 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed"
            aria-label="Anexar imagem" title={windowOpen ? 'Anexar imagem (JPEG/PNG)' : WINDOW_CLOSED_TEXT}>
            {processing ? <FiRefreshCw size={20} className="animate-spin" /> : <FiPaperclip size={20} />}
          </button>
          <input
            type="text"
            placeholder={windowOpen ? 'Digite uma mensagem...' : 'Janela de 24h fechada'}
            value={newMessage}
            onChange={e => setNewMessage(e.target.value)}
            disabled={!windowOpen}
            className="input-base flex-1 text-sm disabled:bg-gray-100 disabled:cursor-not-allowed"
          />
          {newMessage.trim() ? (
            <Button variant="primary" type="submit"
              loading={sendIsPending} disabled={!windowOpen}
              className="flex items-center gap-1.5"
            >
              <FiSend size={16} />
            </Button>
          ) : (
            <button type="button"
              onClick={startRecording}
              disabled={!windowOpen}
              className="p-2.5 rounded-full bg-primary text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
              aria-label="Gravar áudio" title={windowOpen ? 'Toque para gravar áudio' : WINDOW_CLOSED_TEXT}>
              <FiMic size={20} />
            </button>
          )}
        </form>
      )}
    </div>
  );
};
