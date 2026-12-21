// Vercel Serverless Function entrypoint for all /api/* routes.
import { handleApi } from '../scripts/api-handler.mjs';

export const config = {
  maxDuration: 60,
  api: {
    bodyParser: false,
  },
};

export default async function handler(req, res) {
  const parsed = new URL(req.url, 'http://localhost');
  const rewrittenPath = parsed.searchParams.get('__path');
  if (rewrittenPath !== null) {
    parsed.searchParams.delete('__path');
    req.url = '/api/' + rewrittenPath.replace(/^\/+/, '') + (parsed.search || '');
  }
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  try {
    const handled = await handleApi(req, res, urlPath);
    if (!handled && !res.headersSent) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Not found' }));
    }
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Server error' }));
    } else {
      try { res.end(); } catch { /* closed */ }
    }
    console.error(err);
  }
}
