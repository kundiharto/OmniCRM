import { spawn } from 'node:child_process';

/** Konversi audio apa pun (mis. rekaman browser webm/opus) ke OGG/Opus — format voice note WhatsApp. Butuh ffmpeg. */
export function toVoiceNote(input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1']);
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 && out.length ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg gagal (${code}): ${err.slice(0, 200)}`))));
    p.stdin.on('error', () => undefined);
    p.stdin.end(input);
  });
}
