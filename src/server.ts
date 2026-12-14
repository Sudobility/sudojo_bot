/**
 * HTTP server for the bot, on node:http.
 *
 * This replaces restify, which cannot load under Bun: restify imports spdy,
 * whose handle-thing dependency calls process.binding('stream_wrap') at import
 * time, and Bun does not implement that binding.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Request as BotRequest, Response as BotResponse } from 'botbuilder';

/** Largest request body accepted, in bytes. */
export const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;

export interface BotServerOptions {
  /** Handles POST /api/messages; normally `adapter.process(req, res, logic)`. */
  onMessage: (req: BotRequest, res: BotResponse) => Promise<void>;
  /** Body of the GET /health response. */
  health: () => Record<string, unknown>;
  maxBodyBytes?: number;
}

class BodyTooLargeError extends Error {}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > maxBytes) {
      throw new BodyTooLargeError();
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Wraps a node:http response in the restify/express-style object that
 * CloudAdapter.process() drives: status(code), then send(body), then end().
 */
export function toBotResponse(res: ServerResponse): BotResponse {
  return {
    socket: res.socket,
    status(code: number) {
      res.statusCode = code;
    },
    header(name: string, value: unknown) {
      res.setHeader(name, value as string | number | readonly string[]);
    },
    send(body?: unknown) {
      if (res.writableEnded) {
        return;
      }
      if (body === undefined || body === null) {
        res.end();
      } else if (typeof body === 'string' || Buffer.isBuffer(body)) {
        if (!res.hasHeader('Content-Type')) {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        }
        res.end(body);
      } else {
        if (!res.hasHeader('Content-Type')) {
          res.setHeader('Content-Type', 'application/json');
        }
        res.end(JSON.stringify(body));
      }
    },
    end() {
      if (!res.writableEnded) {
        res.end();
      }
    },
  };
}

async function handleMessage(
  req: IncomingMessage,
  res: ServerResponse,
  options: BotServerOptions
): Promise<void> {
  let raw: string;
  try {
    raw = await readBody(req, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      // The rest of the body is unread, so the connection cannot be reused.
      res.setHeader('Connection', 'close');
      sendJson(res, 413, { error: 'Request body too large' });
      return;
    }
    throw error;
  }

  // An empty body is passed on as undefined; the adapter answers that with 400.
  let body: unknown;
  if (raw.trim() !== '') {
    try {
      body = JSON.parse(raw);
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON body' });
      return;
    }
  }

  const botRequest: BotRequest = {
    body: body as BotRequest['body'],
    headers: req.headers,
    method: req.method,
  };
  await options.onMessage(botRequest, toBotResponse(res));
  if (!res.writableEnded) {
    res.end();
  }
}

/** Creates the bot's HTTP server. Call `.listen()` on the result to start it. */
export function createBotServer(options: BotServerOptions): Server {
  return createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    const run = async (): Promise<void> => {
      if (path === '/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('Allow', 'GET, HEAD');
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        sendJson(res, 200, options.health());
        return;
      }
      if (path === '/api/messages') {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        await handleMessage(req, res, options);
        return;
      }
      sendJson(res, 404, { error: 'Not found' });
    };

    run().catch((error: unknown) => {
      console.error('[server] unhandled request error:', error);
      if (res.headersSent) {
        res.end();
      } else {
        sendJson(res, 500, { error: 'Internal server error' });
      }
    });
  });
}
