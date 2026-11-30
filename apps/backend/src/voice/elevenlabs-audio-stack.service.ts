import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { ElevenLabsService } from './elevenlabs.service';
import { getFfmpegErrorMessage } from './ffmpeg-check';

/**
 * Produces 8 kHz mulaw audio buffers for Twilio Media Streams.
 * Uses ElevenLabs TTS then converts MP3 → mulaw via ffmpeg.
 * Applies light voice modulation (pauses) so speech doesn't run on continuously.
 */

/**
 * Insert natural pauses so TTS doesn't read continuously. Uses ellipsis so the
 * engine adds a brief breath between phrases (e.g. "Thanks... I want to know the deductible.").
 */
function addSpeechPauses(text: string): string {
  if (!text || text.trim().length === 0) return text;
  let t = text.trim();
  // After a period + space, add ellipsis so the engine breathes between sentences
  t = t.replace(/\.\s+/g, '... ');
  // Light pause after commas (not every comma — avoid choppy numbers)
  t = t.replace(/,\s+(?=[A-Za-z])/g, ', ... ');
  t = t.replace(/,\s+(I want to know)/gi, '... $1');
  return t.replace(/\s+/g, ' ').replace(/\.{4,}/g, '...').trim();
}

@Injectable()
export class ElevenLabsAudioStackService {
  private readonly logger = new Logger(ElevenLabsAudioStackService.name);

  constructor(private readonly elevenLabs: ElevenLabsService) {}

  /**
   * Synthesize text to 8 kHz mulaw mono (Twilio Media Stream format).
   * Returns a Buffer suitable for chunking and sending as base64 payloads.
   * Applies light pauses for more human-like pacing.
   * Uses async ffmpeg piping so parallel calls never block the Node.js event loop.
   */
  async synthesize(text: string): Promise<Buffer> {
    const modulated = addSpeechPauses(text);
    const mp3Buffer = await this.elevenLabs.synthesizeToBuffer(modulated);
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn(
        'ffmpeg',
        ['-i', 'pipe:0', '-f', 'mulaw', '-ar', '8000', '-ac', '1', '-'],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('ffmpeg mulaw conversion timed out'));
      }, 30_000);

      child.on('error', (err) => {
        clearTimeout(timer);
        const errMsg = getFfmpegErrorMessage(err, '');
        this.logger.warn('ffmpeg mulaw conversion failed', {
          stderr: err.message,
        });
        reject(new Error(errMsg));
      });

      child.stdout.on('data', (chunk: Buffer) => {
        if (chunk?.length) stdoutChunks.push(Buffer.from(chunk));
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (chunk?.length) stderrChunks.push(Buffer.from(chunk));
      });
      child.stdin.on('error', () => {});

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          const stderr = Buffer.concat(stderrChunks).toString('utf-8');
          const errMsg = getFfmpegErrorMessage(undefined, stderr);
          this.logger.warn('ffmpeg mulaw conversion failed', { stderr });
          reject(new Error(errMsg));
          return;
        }
        resolve(Buffer.concat(stdoutChunks));
      });

      child.stdin.end(mp3Buffer);
    });
  }

  /**
   * Synthesize text to 8 kHz mulaw and yield chunks as they are ready (streaming).
   * Enables faster time-to-first-audio: playback can start before the full sentence is synthesized.
   * Use this for lower latency; fall back to synthesize() if streaming fails.
   */
  async *synthesizeStream(text: string): AsyncGenerator<Buffer, void, unknown> {
    const modulated = addSpeechPauses(text);
    const mp3Stream = await this.elevenLabs.synthesizeToStream(modulated);
    const child = spawn(
      'ffmpeg',
      ['-i', 'pipe:0', '-f', 'mulaw', '-ar', '8000', '-ac', '1', '-'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    // Without this listener, a missing ffmpeg binary (ENOENT) is an unhandled
    // 'error' event and crashes the whole backend process. Destroying stdout
    // with the error makes the loop below throw, so speak() can fall back.
    child.on('error', (err) => {
      child.stdout?.destroy(new Error(getFfmpegErrorMessage(err, '')));
    });
    mp3Stream.pipe(child.stdin);
    child.stdin.on('error', () => {}); // EPIPE when ffmpeg closes early
    child.stderr?.on('data', () => {}); // discard ffmpeg progress to stderr
    for await (const chunk of child.stdout) {
      if (chunk && (chunk as Buffer).length > 0) {
        yield chunk as Buffer;
      }
    }
  }
}
