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

const FFMPEG = () => process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = () => process.env.FFPROBE_PATH || 'ffprobe';

/** Primeiros 4 bytes em hex: webm=1A45DFA3, ogg=4F676753 ("OggS"), mp4=....66747970 ("ftyp" nos bytes 4-7). */
export const headHex = (buf: Buffer, n = 4) => buf.subarray(0, n).toString('hex').toUpperCase();

class ProcessError extends Error {
  constructor(message: string, public stderr: string, public code?: string) { super(message); }
}

function runTool(bin: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new ProcessError(`${bin}: tempo esgotado`, stderr)); }, timeoutMs);
    proc.stdout.on('data', d => { if (stdout.length < 20000) stdout += String(d); });
    proc.stderr.on('data', d => { if (stderr.length < 8000) stderr += String(d); });
    proc.on('error', (err: any) => { clearTimeout(timer); reject(new ProcessError(err.message, stderr, err.code)); });
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new ProcessError(`${bin} saiu com código ${code}`, stderr));
    });
  });
}

/** Startup: registra no log se o ffmpeg/ffprobe existem e qual versão. */
export async function logFfmpegAvailability(): Promise<void> {
  for (const [label, bin] of [['ffmpeg', FFMPEG()], ['ffprobe', FFPROBE()]] as const) {
    try {
      const { stdout } = await runTool(bin, ['-version'], 10_000);
      console.log(`[mediaProcessing] ${label} OK: ${stdout.split('\n')[0].trim()}`);
    } catch (err: any) {
      console.error(`[mediaProcessing] ${label} NÃO encontrado (${err?.code ?? err?.message}) — envio de áudio vai falhar`);
    }
  }
}

/** Extensão do arquivo temporário pelo tipo que o navegador informou (ajuda o ffmpeg a detectar o formato). */
function inputExtension(mimeType: string, head: Buffer): string {
  const m = mimeType.toLowerCase();
  if (m.includes('webm')) return '.webm';
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return '.mp4';
  if (m.includes('ogg')) return '.ogg';
  // Sem tipo confiável: olha a assinatura
  const hex = headHex(head, 8);
  if (hex.startsWith('1A45DFA3')) return '.webm';
  if (hex.startsWith('4F676753')) return '.ogg';
  if (hex.slice(8, 16) === '66747970') return '.mp4';
  return '.bin';
}

interface ProbeResult { formatName: string; codec: string; channels: number; duration: number }

async function probeAudio(file: string): Promise<ProbeResult> {
  const { stdout } = await runTool(FFPROBE(), [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-select_streams', 'a:0', file,
  ], 30_000);
  const data = JSON.parse(stdout || '{}');
  const stream = data.streams?.[0] ?? {};
  const duration = parseFloat(stream.duration ?? data.format?.duration ?? '0');
  return {
    formatName: String(data.format?.format_name ?? ''),
    codec: String(stream.codec_name ?? ''),
    channels: Number(stream.channels ?? 0),
    duration: Number.isFinite(duration) ? duration : 0,
  };
}

/**
 * Converte o áudio gravado no navegador (webm/opus no Chrome/Android, mp4/aac no Safari/iPhone)
 * para OGG/Opus mono — o formato que o WhatsApp exibe como mensagem de voz (bolinha).
 *
 * 1) entrada (arquivo temporário com a extensão certa) → WAV PCM: normaliza os timestamps
 *    (gravações do MediaRecorder costumam vir sem duração / com timestamps quebrados);
 * 2) WAV → OGG/Opus: ffmpeg -y -i entrada -vn -ac 1 -ar 48000 -c:a libopus -b:a 32k -application voip -f ogg saida.ogg
 * 3) valida: começa com "OggS", > 1 KB, codec opus e duração > 0 (ffprobe).
 *
 * Qualquer falha lança AppError — NUNCA devolve o arquivo original.
 */
export async function convertToVoiceOgg(input: Buffer, mimeType: string): Promise<{ buffer: Buffer; duration: number }> {
  const base = path.join(os.tmpdir(), `voice-${uuidv4()}`);
  const inPath = `${base}${inputExtension(mimeType, input)}`;
  const wavPath = `${base}.wav`;
  const outPath = `${base}.ogg`;

  console.log(`[mediaProcessing] áudio recebido: mimetype=${mimeType} bytes=${input.length} head=${headHex(input)} → ${path.basename(inPath)}`);

  try {
    await fs.writeFile(inPath, input);

    await runTool(FFMPEG(), [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-fflags', '+genpts',
      '-i', inPath,
      '-vn', '-map_metadata', '-1',
      '-t', String(MAX_AUDIO_SECONDS),
      '-af', 'aresample=async=1:first_pts=0',
      '-ac', '1', '-ar', '48000',
      '-c:a', 'pcm_s16le', '-f', 'wav', wavPath,
    ], 120_000);

    await runTool(FFMPEG(), [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', wavPath,
      '-vn', '-ac', '1', '-ar', '48000',
      '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip',
      '-f', 'ogg', outPath,
    ], 120_000);

    const out = await fs.readFile(outPath);
    const probe = await probeAudio(outPath);
    console.log(`[mediaProcessing] áudio convertido: bytes=${out.length} head=${headHex(out)} format=${probe.formatName} codec=${probe.codec} channels=${probe.channels} duration=${probe.duration.toFixed(2)}s`);

    const problems: string[] = [];
    if (headHex(out) !== '4F676753') problems.push('não começa com OggS');
    if (out.length <= 1024) problems.push(`muito pequeno (${out.length} bytes)`);
    if (probe.codec !== 'opus') problems.push(`codec ${probe.codec || 'desconhecido'}`);
    if (!(probe.duration > 0)) problems.push('duração 0');
    if (problems.length) {
      console.error(`[mediaProcessing] ✗ áudio convertido inválido: ${problems.join(', ')}`);
      throw new AppError(`O áudio gravado não pôde ser convertido (${problems.join(', ')}). Grave novamente.`, 422);
    }
    return { buffer: out, duration: probe.duration };
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    if (err?.code === 'ENOENT') {
      console.error('[mediaProcessing] ✗ ffmpeg/ffprobe não encontrado no servidor');
      throw new AppError('Conversor de áudio indisponível no servidor. Avise o administrador.', 500);
    }
    console.error(`[mediaProcessing] ✗ falha ao converter áudio: ${err?.message}\n--- stderr ---\n${(err?.stderr ?? '').trim().slice(-3000)}`);
    throw new AppError('Não foi possível converter o áudio gravado. Grave novamente.', 422);
  } finally {
    await Promise.all([inPath, wavPath, outPath].map(p => fs.unlink(p).catch(() => {})));
  }
}
