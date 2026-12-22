import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { attachmentKindFromMime, type Attachment } from '@omni/shared';
import { requireUser } from '../auth.ts';
import { HttpError, storage } from '../context.ts';

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.3gp': 'video/3gpp',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
};
const INLINE = /^(image|video|audio)\/|^application\/pdf$/;

export async function fileRoutes(app: FastifyInstance) {
  app.post('/uploads', async (req) => {
    requireUser(req);
    const file = await req.file();
    if (!file) throw new HttpError(400, 'File tidak ada');
    const data = await file.toBuffer();
    const { key, size } = await storage.put(data, { filename: file.filename, mime: file.mimetype });
    const attachment: Attachment = {
      kind: attachmentKindFromMime(file.mimetype),
      key,
      mime: file.mimetype,
      name: file.filename,
      size,
    };
    return attachment;
  });

  app.get('/files/*', async (req, reply) => {
    requireUser(req);
    const key = (req.params as { '*': string })['*'];
    let file;
    try {
      file = await storage.stream(key);
    } catch {
      throw new HttpError(404, 'File tidak ditemukan');
    }
    const mime = MIME_BY_EXT[path.extname(key).toLowerCase()] ?? 'application/octet-stream';
    const name = path.basename(key).replace(/^[0-9a-f-]{36}-/, '');
    reply
      .header('Content-Type', mime)
      .header('Content-Length', file.size)
      .header('Cache-Control', 'private, max-age=86400')
      .header('X-Content-Type-Options', 'nosniff')
      .header(
        'Content-Disposition',
        `${INLINE.test(mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      );
    return reply.send(file.stream);
  });
}
