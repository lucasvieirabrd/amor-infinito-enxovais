import { MessageMediaRepository } from '../repositories/message-media.repository';

/**
 * Armazenamento das mídias do WhatsApp.
 *
 * O resto do sistema só conhece esta interface. Para trocar o armazenamento
 * (S3, R2, volume...) basta escrever outra implementação e mudar a exportação
 * de `mediaStorage` no fim deste arquivo.
 */
export interface StoredMedia {
  buffer: Buffer;
  mimeType: string;
  size: number;
}

export interface MediaUsage {
  files: number;
  bytes: number;
  byKind: { kind: string; files: number; bytes: number }[];
}

export interface MediaStorage {
  /** Guarda a cópia de uma mídia (idempotente por mediaId). */
  save(input: { mediaId: string; messageId: string; mimeType: string; buffer: Buffer }): Promise<void>;
  /** Devolve a cópia guardada ou null se não houver. */
  get(mediaId: string): Promise<StoredMedia | null>;
  has(mediaId: string): Promise<boolean>;
  /** Apaga a cópia (usado no reenvio, quando os mesmos bytes já estão sob outro mediaId). */
  remove(mediaId: string): Promise<void>;
  /** Espaço ocupado. */
  usage(): Promise<MediaUsage>;
}

/** Implementação atual: tabela message_media (LONGBLOB) no MySQL. */
export class MysqlMediaStorage implements MediaStorage {
  private repo = new MessageMediaRepository();

  save(input: { mediaId: string; messageId: string; mimeType: string; buffer: Buffer }) {
    return this.repo.insert(input);
  }

  get(mediaId: string) {
    return this.repo.findByMediaId(mediaId);
  }

  has(mediaId: string) {
    return this.repo.exists(mediaId);
  }

  remove(mediaId: string) {
    return this.repo.deleteByMediaId(mediaId);
  }

  usage() {
    return this.repo.usage();
  }
}

export const mediaStorage: MediaStorage = new MysqlMediaStorage();
