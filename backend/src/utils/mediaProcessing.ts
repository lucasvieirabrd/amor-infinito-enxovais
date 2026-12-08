import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { AppError } from './AppError';

export const MAX_IMAGE_SIDE = 1600;
export const META_IMAGE_MAX_BYTES = 5 * 1024 * 1024;   // limite da Meta para imagem
export const META_AUDIO_MAX_BYTES = 16 * 1024 * 1024;  // limite da Meta para áudio
export const MAX_AUDIO_SECONDS = 300;                   // 5 minutos

/**
 * Reduz a imagem para no máximo 1600px no maior lado e grava em JPEG.
 * Respeita a orientação EXIF (foto de celular "deitada"). Retorna sempre image/jpeg.
 */
export async function compressImageToJpeg(input: Buffer, quality = 80): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sharp = require('sharp');
  return sharp(input, { failOn: 'none' })
    .rotate()
    .resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }) // PNG com transparência → fundo branco no JPEG
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}

/** Formato real do arquivo (não confia no mimetype enviado pelo navegador). */
export async function detectImageFormat(input: Buffer): Promise<string | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sharp = require('sharp');
    const meta = await sharp(input).metadata();
    return meta.format ?? null;
  } catch {
    return null;
  }
}

function runFfmpeg(args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.env.FFMPEG_PATH || 'ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('ffmpeg: tempo esgotado')); }, timeoutMs);
    proc.stderr.on('data', d => { if (stderr.length < 4000) stderr += String(d); });
    proc.on('error', err => { clearTimeout(timer); reject(err); });
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg saiu com código ${code}: ${stderr.trim().slice(-500)}`));
    });
  });
}

/**
 * Converte o áudio gravado no navegador (webm/opus no Chrome/Android, mp4/aac no Safari/iPhone)
 * para OGG/Opus mono — o formato que o WhatsApp exibe como mensagem de voz (bolinha).
 * Corta em 5 minutos por segurança.
 */
export async function convertToVoiceOgg(input: Buffer): Promise<Buffer> {
  const dir = os.tmpdir();
  const base = path.join(dir, `voice-${uuidv4()}`);
  const inPath = `${base}.in`;
  const outPath = `${base}.ogg`;
  try {
    await fs.writeFile(inPath, input);
    await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', inPath,
      '-vn', '-map_metadata', '-1',
      '-t', String(MAX_AUDIO_SECONDS),
      '-ac', '1', '-ar', '48000',
      '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip',
      '-f', 'ogg', outPath,
    ], 120_000);
    return await fs.readFile(outPath);
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      console.error('[mediaProcessing] ffmpeg não encontrado no servidor');
      throw new AppError('Conversor de áudio indisponível no servidor. Avise o administrador.', 500);
    }
    console.error('[mediaProcessing] Falha ao converter áudio:', err?.message);
    throw new AppError('Não foi possível processar o áudio gravado. Grave novamente.', 422);
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}
