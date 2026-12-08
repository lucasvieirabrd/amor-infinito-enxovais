import React, { useState, useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '../../services/api';
import socket from '../../services/socket';
import {
  FiSearch, FiSend, FiCheck, FiCheckCircle, FiTag, FiX, FiPlus, FiTrash2,
  FiMessageSquare, FiArrowUp, FiArrowDown, FiList, FiGrid,
  FiFile, FiDownload, FiVolume2, FiVideo, FiImage, FiZap, FiClock, FiUserPlus,
} from 'react-icons/fi';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui';
import { formatInTimeZone } from 'date-fns-tz';
import { useAuth } from '../../hooks/useAuth';

// ─── Types ────────────────────────────────────────────────────────────────────

interface Customer { id: string; name: string; phone: string; }

interface Conversation {
  id: string;
  fromPhone: string;
  toPhone?: string;
  contactPhone?: string;
  lastMessage: string;
  lastMessageAt: string;
  customerId?: string | null;
  customerName?: string;
  profileName?: string | null;
  tag: string;
  conversationTag: string;
  notes?: string;
  tagChangedAt?: string | null;
  tagChangedRecently?: boolean;
  lostReason?: string | null;
  closedSaleId?: string | null;
  closedSaleNumber?: string | null;
  closedSaleTotal?: number | null;
  adSourceId?: string | null;
  adHeadline?: string | null;
  adArrivedAt?: string | null;
  waitingSince?: string | null;
}

interface FunnelSummary {
  weekStart: string;
  weekEnd: string;
  leads: number;
  closed: number;
}

interface Message {
  id: string;
  fromPhone: string;
  toPhone: string;
  type?: string;
  content: string | null;
  mediaId?: string | null;
  mediaFilename?: string | null;
  direction: 'inbound' | 'outbound';
  status: 'sent' | 'delivered' | 'read' | 'received';
  timestamp: string;
}

interface StatsToday {
  outboundToday: number;
  inboundToday: number;
  inboundByTag: Record<string, number>;
}

type ViewMode = 'list' | 'kanban';
type Board = 'funil' | 'cobranca';

// ─── Etapas (conversations.tag) ──────────────────────────────────────────────
// O quadro é derivado da etapa: Funil de vendas × Cobrança.

interface StageDef {
  value: string;
  label: string;
  board: Board;
  color: string;   // badge
  header: string;  // cabeçalho da coluna
}

const STAGES: StageDef[] = [
  { value: 'Anúncios',       label: 'Anúncios',       board: 'funil',    color: 'bg-purple-100 text-purple-800',   header: 'bg-purple-50 border-purple-200'   },
  { value: 'Em atendimento', label: 'Em atendimento', board: 'funil',    color: 'bg-green-100 text-green-800',     header: 'bg-green-50 border-green-200'     },
  { value: 'Follow-up',      label: 'Follow-up',      board: 'funil',    color: 'bg-blue-100 text-blue-800',       header: 'bg-blue-50 border-blue-200'       },
  { value: 'Fechou',         label: 'Fechou',         board: 'funil',    color: 'bg-teal-100 text-teal-800',       header: 'bg-teal-50 border-teal-200'       },
  { value: 'Perdido',        label: 'Perdido',        board: 'funil',    color: 'bg-slate-200 text-slate-700',     header: 'bg-slate-50 border-slate-200'     },
  { value: 'Cobrança',       label: 'Cobrança',       board: 'cobranca', color: 'bg-red-100 text-red-800',         header: 'bg-red-50 border-red-200'         },
  { value: 'Pago',           label: 'Pago',           board: 'cobranca', color: 'bg-emerald-100 text-emerald-800', header: 'bg-emerald-50 border-emerald-200' },
  { value: 'none',           label: 'Sem tag',        board: 'cobranca', color: 'bg-gray-100 text-gray-500',       header: 'bg-gray-50 border-gray-200'       },
];

const KNOWN_STAGE_VALUES = new Set(STAGES.map(s => s.value));
const boardStages = (board: Board) => STAGES.filter(s => s.board === board);

/** Etapa efetiva: valores desconhecidos/legados caem em "Sem tag" (nenhuma conversa some). */
const stageOf = (conv: Conversation) => {
  const tag = conv.conversationTag || 'none';
  return KNOWN_STAGE_VALUES.has(tag) ? tag : 'none';
};

const TAB_ALL = 'Todas';
const TABS = [{ value: TAB_ALL, label: TAB_ALL }, ...STAGES.map(s => ({ value: s.value, label: s.label }))];

const tagColor = (tag: string) => STAGES.find(s => s.value === tag)?.color ?? 'bg-gray-100 text-gray-500';
const tagLabel = (tag: string) => STAGES.find(s => s.value === tag)?.label ?? tag;

const LOST_REASONS = ['Preço', 'Sumiu', 'Comprou em outro lugar', 'Sem interesse'];

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

// ─── Preferência de quadro (por usuário) ─────────────────────────────────────

const boardStorageKey = (userId?: string) => `messages-kanban-board:${userId ?? 'anon'}`;

const readBoardPref = (userId?: string): Board | null => {
  try {
    const v = localStorage.getItem(boardStorageKey(userId));
    return v === 'funil' || v === 'cobranca' ? v : null;
  } catch {
    return null;
  }
};

const saveBoardPref = (userId: string | undefined, board: Board) => {
  try {
    localStorage.setItem(boardStorageKey(userId), board);
  } catch {
    // storage indisponível (modo privado etc.) — só não lembra a escolha
  }
};

// ─── Date helpers ─────────────────────────────────────────────────────────────

const TZ = 'America/Sao_Paulo';

const parseDate = (val: any): Date | null => {
  if (!val) return null;
  const str =
    typeof val === 'string'
      ? val.replace(' ', 'T') + (val.includes('T') || val.endsWith('Z') ? '' : 'Z')
      : val;
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
};

const formatRelativeTime = (val: any): string => {
  const d = parseDate(val);
  if (!d) return '';
  const timeStr = formatInTimeZone(d, TZ, 'HH:mm');
  const today = formatInTimeZone(new Date(), TZ, 'yyyy-MM-dd');
  const yesterday = formatInTimeZone(new Date(Date.now() - 86_400_000), TZ, 'yyyy-MM-dd');
  const msgDay = formatInTimeZone(d, TZ, 'yyyy-MM-dd');
  if (msgDay === today) return timeStr;
  if (msgDay === yesterday) return `Ontem ${timeStr}`;
  return `${formatInTimeZone(d, TZ, 'dd/MM')} ${timeStr}`;
};

const formatDateTimeSP = (val: any): string => {
  const d = parseDate(val);
  return d ? formatInTimeZone(d, TZ, 'dd/MM/yyyy HH:mm') : '';
};

/** Minutos desde a 1ª mensagem do cliente ainda sem resposta manual da loja. */
const waitingMinutes = (conv: Conversation, nowMs: number): number | null => {
  const d = parseDate(conv.waitingSince);
  if (!d) return null;
  return Math.max(0, Math.floor((nowMs - d.getTime()) / 60_000));
};

const formatWaiting = (min: number): string => {
  if (min < 60) return `${min}min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
};

// ─── Selos e indicadores ─────────────────────────────────────────────────────

const AdBadge: React.FC<{ conv: Conversation; compact?: boolean }> = ({ conv, compact }) => {
  if (!conv.adArrivedAt) return null;
  const tooltip = [
    `Veio de anúncio${conv.adHeadline ? `: ${conv.adHeadline}` : ''}`,
    `ID do anúncio: ${conv.adSourceId || '—'}`,
    `Chegada: ${formatDateTimeSP(conv.adArrivedAt)}`,
  ].join('\n');
  return (
    <span
      title={tooltip}
      className={`inline-flex items-center gap-1 max-w-full rounded-full bg-fuchsia-100 text-fuchsia-800 font-medium ${compact ? 'text-[11px] px-1.5 py-0.5' : 'text-xs px-2 py-0.5'}`}
    >
      <FiZap size={compact ? 10 : 12} className="flex-shrink-0" />
      <span className="truncate">Anúncio{conv.adHeadline ? ` · ${conv.adHeadline}` : ''}</span>
    </span>
  );
};

const UrgencyBadge: React.FC<{ conv: Conversation; nowMs: number }> = ({ conv, nowMs }) => {
  const min = waitingMinutes(conv, nowMs);
  if (min === null || min < 15) return null;
  const red = min >= 60;
  return (
    <span
      title={`Última mensagem do cliente sem resposta desde ${formatDateTimeSP(conv.waitingSince)}`}
      className={`inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded-full ${
        red ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'
      }`}
    >
      <FiClock size={10} /> sem resposta há {formatWaiting(min)}
    </span>
  );
};

// ─── Media URL helper ─────────────────────────────────────────────────────────

function getMediaUrl(mediaId: string | null | undefined): string | null {
  if (!mediaId) return null;
  const token = localStorage.getItem('token') ?? '';
  const base  = (api.defaults.baseURL ?? '').replace(/\/$/, '');
  return `${base}/messages/media/${encodeURIComponent(mediaId)}?token=${encodeURIComponent(token)}`;
}

// ─── Per-type media bubble ────────────────────────────────────────────────────

const MediaBubble: React.FC<{
  msg: Message;
  isOutbound: boolean;
  onImageClick: (src: string) => void;
}> = ({ msg, isOutbound, onImageClick }) => {
  const src    = getMediaUrl(msg.mediaId);
  const dimBg  = isOutbound ? 'bg-white bg-opacity-20' : 'bg-gray-100';
  const subText = isOutbound ? 'text-white opacity-75' : 'text-gray-500';

  if (msg.type === 'image' || msg.type === 'sticker') {
    const cls = msg.type === 'sticker' ? 'w-24 h-24' : 'w-52 h-40';
    if (!src) {
      return (
        <div className={`${cls} rounded-xl ${dimBg} flex items-center justify-center`}>
          <FiImage size={24} className="opacity-30" />
        </div>
      );
    }
    return (
      <div className="space-y-1">
        <img
          src={src}
          alt={msg.type === 'sticker' ? 'Sticker' : 'Imagem'}
          onClick={() => onImageClick(src)}
          className={`${cls} object-cover rounded-xl cursor-zoom-in hover:opacity-90 transition-opacity`}
          onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
        />
        {msg.content && <p className="text-sm">{msg.content}</p>}
      </div>
    );
  }

  if (msg.type === 'audio') {
    if (!src) {
      return (
        <div className="flex items-center gap-2 min-w-[200px]">
          <FiVolume2 size={18} className="opacity-40" />
          <p className={`text-xs italic ${subText}`}>⚠ Áudio indisponível</p>
        </div>
      );
    }
    return (
      <div className="flex items-center gap-2 min-w-[200px]">
        <FiVolume2 size={18} className="flex-shrink-0 opacity-70" />
        <audio
          controls
          src={src}
          className="h-8 flex-1"
          style={{ filter: isOutbound ? 'invert(1) brightness(1.8)' : 'none' }}
        />
      </div>
    );
  }

  if (msg.type === 'video') {
    if (!src) {
      return (
        <div className="w-56 h-20 rounded-xl flex items-center justify-center bg-black bg-opacity-10">
          <FiVideo size={24} className="opacity-30" />
        </div>
      );
    }
    return (
      <div className="space-y-1">
        <video controls src={src} className="w-56 max-h-44 rounded-xl object-cover" />
        {msg.content && <p className="text-sm">{msg.content}</p>}
      </div>
    );
  }

  if (msg.type === 'document') {
    return (
      <div className="flex items-center gap-3 min-w-[220px] max-w-xs">
        <div className={`flex-shrink-0 p-2 rounded-lg ${dimBg}`}>
          <FiFile size={22} className="opacity-80" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium truncate">{msg.mediaFilename || 'Documento'}</p>
          {msg.content && <p className={`text-xs mt-0.5 ${subText}`}>{msg.content}</p>}
        </div>
        {src ? (
          <a
            href={src}
            download={msg.mediaFilename || 'documento'}
            onClick={e => e.stopPropagation()}
            className={`flex-shrink-0 p-2 rounded-lg transition-colors ${isOutbound ? 'hover:bg-white hover:bg-opacity-20' : 'hover:bg-gray-100'}`}
          >
            <FiDownload size={18} className="opacity-80" />
          </a>
        ) : (
          <p className={`text-xs italic ${subText}`}>⚠ Indisponível</p>
        )}
      </div>
    );
  }

  return (
    <p className="text-sm italic opacity-70">📎 Mídia não suportada ({msg.type})</p>
  );
};

// ─── ChatPanel props ──────────────────────────────────────────────────────────

interface ChatPanelProps {
  selectedConversation: Conversation | null;
  contactPhone: string | undefined;
  tagMenuRef: React.RefObject<HTMLDivElement>;
  showTagMenu: boolean;
  setShowTagMenu: React.Dispatch<React.SetStateAction<boolean>>;
  handleTag: (tag: string) => void;
  setShowDeleteConfirm: React.Dispatch<React.SetStateAction<boolean>>;
  messages: Message[] | undefined;
  chatEndRef: React.RefObject<HTMLDivElement>;
  setLightboxSrc: React.Dispatch<React.SetStateAction<string | null>>;
  newMessage: string;
  setNewMessage: React.Dispatch<React.SetStateAction<string>>;
  handleSend: (e: React.FormEvent) => void;
  sendIsPending: boolean;
  displayName: (conv: Conversation) => string;
  activeTag: (conv: Conversation) => string | null;
  menuStages: StageDef[];
  onRegisterCustomer?: () => void;
  onClose?: () => void;
}

// ─── ChatPanel ────────────────────────────────────────────────────────────────
// Defined at module level (NOT inside Messages) so React never recreates its
// component type on re-render, which would unmount the input and lose focus.

const ChatPanel: React.FC<ChatPanelProps> = React.memo(({
  selectedConversation, contactPhone, tagMenuRef, showTagMenu, setShowTagMenu,
  handleTag, setShowDeleteConfirm, messages, chatEndRef, setLightboxSrc,
  newMessage, setNewMessage, handleSend, sendIsPending, displayName, activeTag,
  menuStages, onRegisterCustomer, onClose,
}) => (
  <>
    {/* Chat header */}
    <div className="flex-shrink-0 flex items-center justify-between gap-3 px-5 py-3 border-b border-gray-200">
      <div className="min-w-0">
        <h2 className="text-base font-bold text-gray-900 truncate">{selectedConversation ? displayName(selectedConversation) : ''}</h2>
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-xs text-gray-500">{contactPhone}</p>
          {selectedConversation && <AdBadge conv={selectedConversation} />}
        </div>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        {/* Cadastrar cliente (contato que ainda não é cliente) */}
        {onRegisterCustomer && (
          <Button variant="secondary" size="sm" onClick={onRegisterCustomer}
            className="flex items-center gap-1.5 text-sm" title="Cadastrar este contato como cliente">
            <FiUserPlus size={14} />
            <span className="hidden sm:inline">Cadastrar cliente</span>
          </Button>
        )}
        {/* Tag button */}
        <div className="relative" ref={tagMenuRef}>
          <Button variant="secondary" size="sm"
            onClick={() => setShowTagMenu(v => !v)}
            className="flex items-center gap-1.5 text-sm"
          >
            <FiTag size={14} />
            {selectedConversation && activeTag(selectedConversation)
              ? <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${tagColor(selectedConversation.conversationTag)}`}>{tagLabel(selectedConversation.conversationTag)}</span>
              : 'Tag'
            }
          </Button>
          {showTagMenu && (
            <div className="absolute right-0 mt-1 w-52 bg-white rounded-lg shadow-xl border border-gray-200 z-20 py-1">
              {(['funil', 'cobranca'] as Board[]).map(board => {
                const items = menuStages.filter(s => s.board === board);
                if (items.length === 0) return null;
                return (
                  <div key={board}>
                    <p className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                      {board === 'funil' ? 'Funil de vendas' : 'Cobrança'}
                    </p>
                    {items.map(t => (
                      <button key={t.value}
                        onClick={() => handleTag(t.value)}
                        className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 flex items-center justify-between transition-colors"
                      >
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${t.color}`}>{t.label}</span>
                        {selectedConversation?.conversationTag === t.value && <span className="text-primary text-xs">✓</span>}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Delete button */}
        <Button variant="secondary" size="sm"
          onClick={() => setShowDeleteConfirm(true)}
          className="text-red-500 hover:bg-red-50 border-red-200"
        >
          <FiTrash2 size={15} />
        </Button>

        {/* Close button (kanban modal only) */}
        {onClose && (
          <button onClick={onClose} className="ml-1 text-gray-400 hover:text-gray-600 transition-colors">
            <FiX size={20} />
          </button>
        )}
      </div>
    </div>

    {/* Messages */}
    <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-gray-50">
      {!messages || messages.length === 0 ? (
        <div className="flex items-center justify-center h-full">
          <div className="text-center text-gray-400">
            <FiMessageSquare size={40} className="mx-auto mb-2 opacity-40" />
            <p className="text-sm">Nenhuma mensagem ainda</p>
          </div>
        </div>
      ) : messages.map(msg => (
        <div key={msg.id} className={`flex ${msg.direction === 'outbound' ? 'justify-end' : 'justify-start'}`}>
          <div className={`max-w-sm px-4 py-2 rounded-2xl ${
            msg.direction === 'outbound'
              ? 'bg-primary text-white rounded-br-sm'
              : 'bg-white border border-gray-200 text-gray-900 rounded-bl-sm shadow-sm'
          }`}>
            {(!msg.type || msg.type === 'text' || msg.type === 'template') ? (
              <p className="text-sm">{msg.content}</p>
            ) : (msg.type === 'unsupported' || msg.type === 'unknown') ? (
              <p className="text-sm italic opacity-70">📎 Mídia não suportada</p>
            ) : (
              <MediaBubble msg={msg} isOutbound={msg.direction === 'outbound'} onImageClick={setLightboxSrc} />
            )}
            <div className={`flex items-center gap-1 mt-1 text-xs ${
              msg.direction === 'outbound' ? 'text-white opacity-70 justify-end' : 'text-gray-400'
            }`}>
              <span>{formatRelativeTime(msg.timestamp)}</span>
              {msg.direction === 'outbound' && (
                msg.status === 'read' ? <FiCheckCircle size={12} /> : <FiCheck size={12} />
              )}
            </div>
          </div>
        </div>
      ))}
      <div ref={chatEndRef} />
    </div>

    {/* Input */}
    <div className="flex-shrink-0 border-t border-gray-200 p-3">
      <form onSubmit={handleSend} className="flex gap-2">
        <input
          type="text"
          placeholder="Digite uma mensagem..."
          value={newMessage}
          onChange={e => setNewMessage(e.target.value)}
          className="input-base flex-1 text-sm"
        />
        <Button variant="primary" type="submit"
          loading={sendIsPending} disabled={!newMessage.trim()}
          className="flex items-center gap-1.5"
        >
          <FiSend size={16} />
        </Button>
      </form>
    </div>
  </>
));

// ─── Component ────────────────────────────────────────────────────────────────

export const Messages: React.FC = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const userTabs = user?.allowedTabs ?? [];
  // Só cobrança: não admin, tem "cobranca" e não tem "vendas" → vê apenas o quadro Cobrança
  const billingOnly = !isAdmin && userTabs.includes('cobranca') && !userTabs.includes('vendas');
  const canRegisterCustomer = isAdmin || userTabs.includes('clientes');
  const menuStages = billingOnly ? boardStages('cobranca') : STAGES;

  const [boardPref, setBoardPref] = useState<Board | null>(() => readBoardPref(user?.id));
  // useAuth pode carregar depois do primeiro render — relê a preferência do usuário certo
  useEffect(() => { setBoardPref(readBoardPref(user?.id)); }, [user?.id]);
  const board: Board = billingOnly ? 'cobranca' : (boardPref ?? 'funil');
  const switchBoard = (b: Board) => {
    setBoardPref(b);
    saveBoardPref(user?.id, b);
  };

  const [adsOnly, setAdsOnly] = useState(false);
  const [lostPrompt, setLostPrompt] = useState<{ phone: string; reason: string } | null>(null);

  // Relógio para o indicador "sem resposta há X" (atualiza a cada minuto)
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    (localStorage.getItem('messages-view-mode') as ViewMode) ?? 'list'
  );
  const [selectedConversation, setSelectedConversation] = useState<Conversation | null>(null);
  const [newMessage,    setNewMessage]    = useState('');
  const [chatSearch,    setChatSearch]    = useState('');
  const [activeTab,     setActiveTab]     = useState(TAB_ALL);
  const [showTagMenu,   setShowTagMenu]   = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showNewConvModal,  setShowNewConvModal]  = useState(false);
  const [newConvSearch,    setNewConvSearch]    = useState('');
  const [newConvSelected,  setNewConvSelected]  = useState<Customer | null>(null);
  const [newConvMessage,   setNewConvMessage]   = useState('');

  // Kanban DnD state
  const [dragConv,    setDragConv]    = useState<Conversation | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const tagMenuRef = useRef<HTMLDivElement>(null);

  const switchView = (mode: ViewMode) => {
    setViewMode(mode);
    localStorage.setItem('messages-view-mode', mode);
    setSelectedConversation(null);
  };

  // Close tag menu on outside click
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (tagMenuRef.current && !tagMenuRef.current.contains(e.target as Node))
        setShowTagMenu(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  // ── Contact phone ───────────────────────────────────────────────────────────
  const contactPhone = selectedConversation
    ? (selectedConversation.contactPhone ||
       (selectedConversation.fromPhone !== 'SISTEMA'
         ? selectedConversation.fromPhone
         : selectedConversation.toPhone))
    : undefined;

  // ── Queries ─────────────────────────────────────────────────────────────────

  const { data: conversations, isLoading } = useQuery({
    queryKey: ['conversations'],
    queryFn: async () => {
      const res = await api.get('/messages/conversations');
      return res.data as Conversation[];
    },
  });

  const { data: stats } = useQuery<StatsToday>({
    queryKey: ['messages-stats-today'],
    queryFn: async () => {
      const res = await api.get('/messages/stats/today');
      return res.data;
    },
    refetchInterval: 60_000,
  });

  const { data: funnelSummary } = useQuery<FunnelSummary>({
    queryKey: ['messages-funnel-summary'],
    queryFn: async () => (await api.get('/messages/funnel/summary')).data,
    enabled: viewMode === 'kanban' && board === 'funil',
    refetchInterval: 5 * 60_000,
  });

  const { data: messages } = useQuery({
    queryKey: ['chat-history', contactPhone],
    queryFn: async () => {
      if (!contactPhone) return [];
      const res = await api.get(`/messages/history/${contactPhone}`);
      return res.data.data as Message[];
    },
    enabled: !!contactPhone,
    // Sort ASC (oldest → newest) so the most recent message appears at the bottom
    select: (data) =>
      [...data].sort((a, b) => {
        const ta = parseDate(a.timestamp)?.getTime() ?? 0;
        const tb = parseDate(b.timestamp)?.getTime() ?? 0;
        return ta - tb;
      }),
  });

  const { data: customerResults } = useQuery({
    queryKey: ['customer-search', newConvSearch],
    queryFn: async () => {
      if (!newConvSearch.trim()) return [];
      const res = await api.get('/messages/contacts', { params: { search: newConvSearch } });
      return res.data as { id: string; name: string; phone: string }[];
    },
    enabled: !!newConvSearch.trim(),
  });

  // ── Mutations ───────────────────────────────────────────────────────────────

  const sendMutation = useMutation({
    mutationFn: (data: { to: string; content: string }) => api.post('/messages/send', data),
    onSuccess: () => {
      setNewMessage('');
      queryClient.invalidateQueries({ queryKey: ['chat-history', contactPhone] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['messages-stats-today'] });
    },
  });

  const newConvMutation = useMutation({
    mutationFn: (data: { to: string; content: string }) => api.post('/messages/send', data),
    onSuccess: () => {
      setShowNewConvModal(false); setNewConvSearch(''); setNewConvSelected(null); setNewConvMessage('');
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['messages-stats-today'] });
    },
  });

  const tagMutation = useMutation({
    mutationFn: ({ phone, tag, lostReason }: { phone: string; tag: string; lostReason?: string | null }) =>
      api.put(`/messages/conversations/${encodeURIComponent(phone)}/tag`, { tag, lostReason: lostReason ?? null }),
    onSuccess: (_, vars) => {
      setShowTagMenu(false);
      setLostPrompt(null);
      setSelectedConversation(prev => prev ? { ...prev, conversationTag: vars.tag, lostReason: vars.lostReason ?? null } : prev);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['messages-funnel-summary'] });
    },
  });

  /** Mover para "Perdido" pede um motivo curto (opcional); demais etapas movem direto. */
  const requestMove = (phone: string, tag: string) => {
    if (!phone) return;
    if (tag === 'Perdido') {
      setShowTagMenu(false);
      setLostPrompt({ phone, reason: '' });
      return;
    }
    tagMutation.mutate({ phone, tag });
  };

  const deleteMutation = useMutation({
    mutationFn: (phone: string) =>
      api.delete(`/messages/conversations/${encodeURIComponent(phone)}`),
    onSuccess: () => {
      setSelectedConversation(null); setShowDeleteConfirm(false);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  // ── WebSocket ────────────────────────────────────────────────────────────────

  useEffect(() => {
    socket.connect();
    socket.on('new_message', () => {
      queryClient.invalidateQueries({ queryKey: ['chat-history'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['messages-stats-today'] });
    });
    socket.on('conversation_updated', () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    });
    return () => { socket.disconnect(); };
  }, [queryClient]);

  // Instant scroll when switching conversations (before messages load)
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'instant' });
  }, [contactPhone]);

  // Smooth scroll when messages update (new message sent or received)
  useEffect(() => {
    if (messages && messages.length > 0)
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // ── Handlers ─────────────────────────────────────────────────────────────────

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactPhone || !newMessage.trim()) return;
    sendMutation.mutate({ to: contactPhone, content: newMessage });
  };

  const handleTag = (tag: string) => {
    if (!contactPhone) return;
    requestMove(contactPhone, tag);
  };

  const handleDelete = () => {
    if (!contactPhone) return;
    deleteMutation.mutate(contactPhone);
  };

  // ── Kanban DnD handlers ───────────────────────────────────────────────────

  const handleDragStart = (conv: Conversation) => setDragConv(conv);

  const handleDragOver = (e: React.DragEvent, colValue: string) => {
    e.preventDefault();
    setDragOverCol(colValue);
  };

  const handleDrop = (colValue: string) => {
    if (dragConv && stageOf(dragConv) !== colValue) {
      requestMove(convPhone(dragConv), colValue);
    }
    setDragConv(null);
    setDragOverCol(null);
  };

  const handleDragEnd = () => {
    setDragConv(null);
    setDragOverCol(null);
  };

  // ── Filtered conversations (list mode) ──────────────────────────────

  const filtered = (conversations ?? []).filter(conv => {
    const name  = (conv.customerName ?? conv.profileName ?? '').toLowerCase();
    const phone = (conv.contactPhone ?? conv.fromPhone ?? '').toLowerCase();
    const q     = chatSearch.toLowerCase();
    const matchSearch = name.includes(q) || phone.includes(q);
    if (!matchSearch) return false;
    if (adsOnly && !conv.adArrivedAt) return false;
    if (activeTab === TAB_ALL) return true;
    return stageOf(conv) === activeTab;
  });

  // ── Helpers ──────────────────────────────────────────────────────────────────

  const displayName = (conv: Conversation) =>
    conv.customerName ||
    conv.profileName ||
    conv.contactPhone ||
    (conv.fromPhone !== 'SISTEMA' ? conv.fromPhone : conv.toPhone) ||
    '—';

  const activeTag = (conv: Conversation) =>
    conv.conversationTag && conv.conversationTag !== 'none' ? conv.conversationTag : null;

  const convPhone = (conv: Conversation) =>
    conv.contactPhone || (conv.fromPhone !== 'SISTEMA' ? conv.fromPhone : conv.toPhone) || '';

  /** Conversas de uma coluna do Kanban (Pago: só os últimos 7 dias; funil: urgentes no topo). */
  const columnConversations = (stage: string): Conversation[] => {
    const list = (conversations ?? []).filter(c => {
      if (stageOf(c) !== stage) return false;
      if (stage === 'Pago') return !!c.tagChangedRecently;
      return true;
    });
    if (board !== 'funil') return list;
    return [...list].sort((a, b) => {
      const wa = waitingMinutes(a, nowMs);
      const wb = waitingMinutes(b, nowMs);
      if (wa !== null && wb !== null) return wb - wa;   // espera mais longa primeiro
      if (wa !== null) return -1;
      if (wb !== null) return 1;
      return (parseDate(b.lastMessageAt)?.getTime() ?? 0) - (parseDate(a.lastMessageAt)?.getTime() ?? 0);
    });
  };

  const openRegisterCustomer = (conv: Conversation) => {
    const params = new URLSearchParams({ novo: '1', phone: convPhone(conv) });
    if (conv.profileName) params.set('name', conv.profileName);
    navigate(`/customers?${params.toString()}`);
  };

  // ── Shared ChatPanel props ────────────────────────────────────────────────
  // Collected here so both the list-mode panel and kanban modal share them.

  const chatPanelProps = {
    selectedConversation,
    contactPhone,
    tagMenuRef,
    showTagMenu,
    setShowTagMenu,
    handleTag,
    setShowDeleteConfirm,
    messages,
    chatEndRef,
    setLightboxSrc,
    newMessage,
    setNewMessage,
    handleSend,
    sendIsPending: sendMutation.isPending,
    displayName,
    activeTag,
    menuStages,
    onRegisterCustomer:
      canRegisterCustomer && selectedConversation && !selectedConversation.customerId && convPhone(selectedConversation)
        ? () => openRegisterCustomer(selectedConversation)
        : undefined,
  };

  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-[calc(100vh-80px)] space-y-4 overflow-hidden">

      {/* ── Page header + stats bar ── */}
      <div className="flex-shrink-0 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Mensagens</h1>
          <p className="text-gray-600 mt-1">Gerencie conversas com clientes via WhatsApp</p>
        </div>

        <div className="flex items-center gap-3 flex-wrap mt-1">
          {/* Seletor de quadro (Kanban) — usuário só de cobrança vê apenas o quadro Cobrança */}
          {viewMode === 'kanban' && !billingOnly && (
            <div className="flex items-center bg-white border border-gray-300 rounded-lg p-1 gap-0.5 shadow-sm" role="tablist" aria-label="Quadro do Kanban">
              {([['funil', 'Funil de vendas'], ['cobranca', 'Cobrança']] as [Board, string][]).map(([b, label]) => (
                <button
                  key={b}
                  role="tab"
                  aria-selected={board === b}
                  onClick={() => switchBoard(b)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    board === b ? 'bg-primary text-white shadow-sm' : 'text-gray-500 hover:text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {/* Stats today */}
          {stats && (
            <>
              <div className="flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-3 py-2 text-sm">
                <FiArrowUp size={14} className="text-green-600" />
                <span className="font-semibold text-green-700">{stats.outboundToday}</span>
                <span className="text-green-600">enviadas hoje</span>
              </div>
              <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 text-sm">
                <FiArrowDown size={14} className="text-blue-600" />
                <span className="font-semibold text-blue-700">{stats.inboundToday}</span>
                <span className="text-blue-600">recebidas hoje</span>
              </div>
            </>
          )}

          {/* View toggle */}
          <div className="flex items-center bg-white border border-gray-300 rounded-lg p-1 gap-0.5 shadow-sm">
            <button
              onClick={() => switchView('list')}
              title="Modo lista"
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                viewMode === 'list'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-gray-100'
              }`}
            >
              <FiList size={14} />
              Lista
            </button>
            <button
              onClick={() => switchView('kanban')}
              title="Modo kanban"
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                viewMode === 'kanban'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-gray-100'
              }`}
            >
              <FiGrid size={14} />
              Kanban
            </button>
          </div>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════════════ */}
      {/* ── LIST MODE ── */}
      {/* ══════════════════════════════════════════════════════════════════════ */}
      {viewMode === 'list' && (
        <div className="flex gap-6 flex-1 min-h-0">

          {/* ── Left panel: list ── */}
          <div className="w-full lg:w-80 flex-shrink-0 flex flex-col bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">

            {/* Search + new button */}
            <div className="flex-shrink-0 p-3 border-b border-gray-200 space-y-2">
              <button
                onClick={() => setShowNewConvModal(true)}
                className="w-full flex items-center justify-center gap-2 bg-primary text-white rounded-lg py-2 px-3 text-sm font-medium hover:opacity-90 transition-opacity"
              >
                <FiPlus size={15} /> Nova Conversa
              </button>
              <div className="relative">
                <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                <input
                  type="text"
                  placeholder="Buscar..."
                  value={chatSearch}
                  onChange={e => setChatSearch(e.target.value)}
                  className="input-base pl-9 w-full text-sm"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={adsOnly}
                  onChange={e => setAdsOnly(e.target.checked)}
                  className="rounded border-gray-300 text-primary focus:ring-primary"
                />
                <FiZap size={12} className="text-fuchsia-600" /> Veio de anúncio
              </label>
            </div>

            {/* ── Tag tabs ── */}
            <div className="flex-shrink-0 flex gap-0 overflow-x-auto border-b border-gray-200 bg-gray-50">
              {TABS.map(({ value: tab, label }) => {
                const count  = tab !== TAB_ALL && stats?.inboundByTag
                  ? (stats.inboundByTag[tab] ?? 0)
                  : 0;
                const isActive = activeTab === tab;
                return (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`flex-shrink-0 flex items-center gap-1 px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                      isActive
                        ? 'border-primary text-primary bg-white'
                        : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    {label}
                    {count > 0 && (
                      <span className="bg-red-500 text-white text-xs rounded-full min-w-[16px] h-4 flex items-center justify-center px-1 leading-none">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* ── Conversation list (scrollable) ── */}
            <div className="flex-1 overflow-y-auto">
              {isLoading ? (
                <p className="text-center text-gray-500 py-8 text-sm">Carregando...</p>
              ) : filtered.length === 0 ? (
                <p className="text-center text-gray-500 py-8 text-sm">Nenhuma conversa encontrada</p>
              ) : (
                <div className="divide-y divide-gray-100">
                  {filtered.map(conv => (
                    <button
                      key={conv.id}
                      onClick={() => setSelectedConversation(conv)}
                      className={`w-full text-left px-4 py-3 transition-colors ${
                        selectedConversation?.id === conv.id
                          ? 'bg-primary bg-opacity-10'
                          : 'hover:bg-gray-50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <p className="font-medium text-gray-900 truncate text-sm">{displayName(conv)}</p>
                          <p className="text-xs text-gray-500 truncate mt-0.5">{conv.lastMessage || '—'}</p>
                          {conv.adArrivedAt && (
                            <div className="mt-1 max-w-full"><AdBadge conv={conv} compact /></div>
                          )}
                        </div>
                        <div className="flex-shrink-0 flex flex-col items-end gap-1">
                          <span className="text-xs text-gray-400">{formatRelativeTime(conv.lastMessageAt)}</span>
                          {activeTag(conv) && (
                            <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${tagColor(stageOf(conv))}`}>
                              {tagLabel(stageOf(conv))}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* ── Right panel: chat ── */}
          {selectedConversation ? (
            <div className="flex-1 min-w-0 flex flex-col bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <ChatPanel {...chatPanelProps} />
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center bg-white rounded-xl border-2 border-dashed border-gray-200">
              <div className="text-center text-gray-400">
                <FiMessageSquare size={48} className="mx-auto mb-3 opacity-30" />
                <p className="text-base font-medium">Selecione uma conversa</p>
                <p className="text-sm mt-1">ou inicie uma nova</p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════ */}
      {/* ── KANBAN MODE ── */}
      {/* ══════════════════════════════════════════════════════════════════════ */}
      {viewMode === 'kanban' && (
        <div className="flex-1 min-h-0 flex flex-col gap-3">
          {/* Linha-resumo do Funil: leads de anúncio na semana e quantos fecharam */}
          {board === 'funil' && funnelSummary && (
            <div className="flex-shrink-0 flex items-center gap-4 flex-wrap text-sm bg-white border border-gray-200 rounded-lg px-4 py-2 shadow-sm">
              <span className="flex items-center gap-1.5 text-gray-700">
                <FiZap size={14} className="text-fuchsia-600" />
                Leads de anúncio nesta semana: <strong className="text-gray-900">{funnelSummary.leads}</strong>
              </span>
              <span className="text-gray-300">|</span>
              <span className="text-gray-700">
                Fecharam: <strong className="text-teal-700">{funnelSummary.closed}</strong>
                {funnelSummary.leads > 0 && (
                  <span className="text-gray-500"> ({Math.round((funnelSummary.closed / funnelSummary.leads) * 100)}%)</span>
                )}
              </span>
            </div>
          )}

          <div className="flex-1 min-h-0 flex gap-4 overflow-x-auto pb-4">
            {boardStages(board).map(col => {
              const colConvs = columnConversations(col.value);
              const isOver = dragOverCol === col.value;

              return (
                <div
                  key={col.value}
                  className={`flex-1 min-w-[260px] max-w-[360px] flex flex-col rounded-xl border-2 transition-colors ${
                    isOver ? 'border-primary bg-primary bg-opacity-5' : `border ${col.header}`
                  }`}
                  style={{ minHeight: '520px' }}
                  onDragOver={e => handleDragOver(e, col.value)}
                  onDragLeave={() => setDragOverCol(null)}
                  onDrop={() => handleDrop(col.value)}
                >
                  {/* Column header */}
                  <div className={`flex-shrink-0 flex items-center justify-between px-3 py-2.5 rounded-t-xl border-b ${col.header}`}>
                    <span className={`text-xs font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full ${col.color}`}>
                      {col.label}
                    </span>
                    <span
                      className="text-xs font-bold text-gray-500 bg-white rounded-full px-2 py-0.5 border border-gray-200"
                      title={col.value === 'Pago' ? 'Pagos nos últimos 7 dias' : undefined}
                    >
                      {colConvs.length}
                    </span>
                  </div>
                  {col.value === 'Pago' && (
                    <p className="px-3 pt-1.5 text-[11px] text-gray-400">Últimos 7 dias — os anteriores seguem na lista e na busca.</p>
                  )}

                  {/* Cards (scrollable) */}
                  <div className="flex-1 overflow-y-auto p-2 space-y-2">
                    {colConvs.length === 0 ? (
                      <p className="text-center text-gray-400 text-xs py-6">Nenhuma conversa</p>
                    ) : colConvs.map(conv => (
                      <div
                        key={conv.id}
                        draggable
                        onDragStart={() => handleDragStart(conv)}
                        onDragEnd={handleDragEnd}
                        onClick={() => setSelectedConversation(conv)}
                        className="bg-white rounded-lg border border-gray-200 p-3 shadow-sm cursor-pointer hover:shadow-md hover:border-primary transition-all select-none space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-1">
                          <p className="font-medium text-gray-900 text-sm truncate flex-1">{displayName(conv)}</p>
                          <span className="text-xs text-gray-400 flex-shrink-0">{formatRelativeTime(conv.lastMessageAt)}</span>
                        </div>
                        <p className="text-xs text-gray-500 truncate">{conv.lastMessage || '—'}</p>

                        {(conv.adArrivedAt || board === 'funil') && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {conv.adArrivedAt && <AdBadge conv={conv} compact />}
                            {board === 'funil' && <UrgencyBadge conv={conv} nowMs={nowMs} />}
                          </div>
                        )}

                        {col.value === 'Fechou' && conv.closedSaleNumber && (
                          <p className="text-xs font-medium text-teal-700">
                            {conv.closedSaleNumber}
                            {conv.closedSaleTotal != null && ` · ${BRL.format(conv.closedSaleTotal)}`}
                          </p>
                        )}
                        {col.value === 'Perdido' && conv.lostReason && (
                          <p className="text-xs text-slate-600 truncate" title={conv.lostReason}>Motivo: {conv.lostReason}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Motivo da perda (opcional) ── */}
      {lostPrompt && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black bg-opacity-40 p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-900">Mover para Perdido</h2>
              <button onClick={() => setLostPrompt(null)} className="text-gray-400 hover:text-gray-600"><FiX size={20} /></button>
            </div>
            <div>
              <p className="text-sm text-gray-600 mb-2">Motivo (opcional):</p>
              <div className="flex flex-wrap gap-2 mb-3">
                {LOST_REASONS.map(r => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setLostPrompt(p => p ? { ...p, reason: r } : p)}
                    className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                      lostPrompt.reason === r ? 'bg-primary text-white border-primary' : 'border-gray-300 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <input
                type="text"
                maxLength={255}
                placeholder="Ou escreva o motivo..."
                value={lostPrompt.reason}
                onChange={e => setLostPrompt(p => p ? { ...p, reason: e.target.value } : p)}
                className="input-base w-full text-sm"
                autoFocus
              />
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="secondary" onClick={() => setLostPrompt(null)}>Cancelar</Button>
              <Button
                variant="primary"
                loading={tagMutation.isPending}
                onClick={() => tagMutation.mutate({ phone: lostPrompt.phone, tag: 'Perdido', lostReason: lostPrompt.reason.trim() || null })}
              >
                Mover
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Kanban chat modal ── */}
      {viewMode === 'kanban' && selectedConversation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl h-[80vh] flex flex-col overflow-hidden">
            <ChatPanel
              {...chatPanelProps}
              onClose={() => { setSelectedConversation(null); setShowTagMenu(false); }}
            />
          </div>
        </div>
      )}

      {/* ── Nova Conversa modal ── */}
      {showNewConvModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-40">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-900">Nova Conversa</h2>
              <button onClick={() => { setShowNewConvModal(false); setNewConvSearch(''); setNewConvSelected(null); setNewConvMessage(''); }}
                className="text-gray-400 hover:text-gray-600"><FiX size={20} /></button>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Cliente</label>
              {newConvSelected ? (
                <div className="flex items-center justify-between p-3 border border-primary rounded-lg bg-primary bg-opacity-5">
                  <div>
                    <p className="font-medium text-gray-900">{newConvSelected.name}</p>
                    <p className="text-sm text-gray-500">{newConvSelected.phone}</p>
                  </div>
                  <button onClick={() => setNewConvSelected(null)} className="text-gray-400 hover:text-gray-600"><FiX size={16} /></button>
                </div>
              ) : (
                <div className="relative">
                  <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                  <input type="text" placeholder="Buscar por nome ou telefone..."
                    value={newConvSearch} onChange={e => setNewConvSearch(e.target.value)}
                    className="input-base pl-9 w-full" autoFocus />
                  {customerResults && customerResults.length > 0 && (
                    <div className="absolute z-10 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                      {customerResults.map(c => (
                        <button key={c.id} onClick={() => { setNewConvSelected(c); setNewConvSearch(''); }}
                          className="w-full text-left px-4 py-2 hover:bg-gray-50 transition-colors">
                          <p className="font-medium text-gray-900">{c.name}</p>
                          <p className="text-xs text-gray-500">{c.phone}</p>
                        </button>
                      ))}
                    </div>
                  )}
                  {newConvSearch.trim() && customerResults?.length === 0 && (
                    <div className="absolute z-10 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg px-4 py-3 text-sm text-gray-500">
                      Nenhum cliente encontrado
                    </div>
                  )}
                </div>
              )}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Mensagem</label>
              <textarea placeholder="Digite a mensagem..." value={newConvMessage}
                onChange={e => setNewConvMessage(e.target.value)}
                rows={4} className="input-base w-full resize-none" />
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="secondary" onClick={() => { setShowNewConvModal(false); setNewConvSearch(''); setNewConvSelected(null); setNewConvMessage(''); }}>
                Cancelar
              </Button>
              <Button variant="primary" loading={newConvMutation.isPending}
                disabled={!newConvSelected || !newConvMessage.trim()}
                onClick={() => { if (newConvSelected && newConvMessage.trim()) newConvMutation.mutate({ to: newConvSelected.phone, content: newConvMessage.trim() }); }}
                className="flex items-center gap-2">
                <FiSend size={16} /> Enviar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Image lightbox ── */}
      {lightboxSrc && (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center bg-black bg-opacity-90 cursor-zoom-out"
          onClick={() => setLightboxSrc(null)}
        >
          <img src={lightboxSrc} alt="Imagem ampliada"
            className="max-w-[90vw] max-h-[90vh] object-contain rounded-lg shadow-2xl" />
        </div>
      )}

      {/* ── Delete confirmation modal ── */}
      {showDeleteConfirm && selectedConversation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-40">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-sm p-6 space-y-4">
            <h2 className="text-lg font-bold text-gray-900">Excluir conversa</h2>
            <p className="text-gray-600 text-sm">
              Tem certeza que deseja excluir a conversa com{' '}
              <span className="font-semibold">{displayName(selectedConversation)}</span>?
              Todas as mensagens serão removidas permanentemente.
            </p>
            <div className="flex gap-3 justify-end">
              <Button variant="secondary" onClick={() => setShowDeleteConfirm(false)}>Cancelar</Button>
              <Button loading={deleteMutation.isPending} onClick={handleDelete}
                className="bg-red-600 hover:bg-red-700 text-white border-red-600 flex items-center gap-2">
                <FiTrash2 size={15} /> Excluir
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
