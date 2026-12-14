import { describe, it, expect, afterEach } from 'bun:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Request as BotRequest } from 'botbuilder';
import { createBotServer, type BotServerOptions } from './server.js';

let server: Server | undefined;

async function start(overrides: Partial<BotServerOptions> = {}): Promise<string> {
  const instance = createBotServer({
    onMessage: async (_req, res) => {
      res.status(200);
      res.end();
    },
    health: () => ({ status: 'ok', name: 'test-bot' }),
    ...overrides,
  });
  server = instance;
  await new Promise<void>(resolve => instance.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(instance.address() as AddressInfo).port}`;
}

function post(base: string, body: string, headers: Record<string, string> = {}) {
  return fetch(`${base}/api/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  });
}

afterEach(async () => {
  const instance = server;
  server = undefined;
  if (instance) {
    await new Promise(resolve => instance.close(resolve));
  }
});

describe('createBotServer', () => {
  describe('GET /health', () => {
    it('returns the health payload as JSON', async () => {
      const base = await start();
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(await res.json()).toEqual({ status: 'ok', name: 'test-bot' });
    });

    it('ignores the query string', async () => {
      const base = await start();
      expect((await fetch(`${base}/health?probe=1`)).status).toBe(200);
    });

    it('rejects other methods with 405', async () => {
      const base = await start();
      expect((await fetch(`${base}/health`, { method: 'POST' })).status).toBe(405);
    });
  });

  describe('POST /api/messages', () => {
    it('passes the parsed body, headers and method to the handler', async () => {
      let seen: BotRequest | undefined;
      const base = await start({
        onMessage: async (req, res) => {
          seen = req;
          res.status(200);
          res.end();
        },
      });
      const res = await post(base, JSON.stringify({ type: 'message', text: 'hint' }), {
        Authorization: 'Bearer abc',
      });
      expect(res.status).toBe(200);
      expect(seen?.method).toBe('POST');
      expect(seen?.body).toEqual({ type: 'message', text: 'hint' });
      expect(seen?.headers.authorization).toBe('Bearer abc');
    });

    it('sends an object body as JSON with the handler status', async () => {
      const base = await start({
        onMessage: async (_req, res) => {
          res.status(201);
          res.send({ id: 'activity-1' });
          res.end();
        },
      });
      const res = await post(base, '{"type":"invoke"}');
      expect(res.status).toBe(201);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(await res.json()).toEqual({ id: 'activity-1' });
    });

    it('sends a string body as text', async () => {
      const base = await start({
        onMessage: async (_req, res) => {
          res.status(401);
          res.send('Unauthorized');
          res.end();
        },
      });
      const res = await post(base, '{"type":"message"}');
      expect(res.status).toBe(401);
      expect(res.headers.get('content-type')).toContain('text/plain');
      expect(await res.text()).toBe('Unauthorized');
    });

    it('applies headers set by the handler', async () => {
      const base = await start({
        onMessage: async (_req, res) => {
          res.header('X-Test', 'yes');
          res.status(200);
          res.end();
        },
      });
      expect((await post(base, '{}')).headers.get('x-test')).toBe('yes');
    });

    it('ends the response when the handler does not', async () => {
      const base = await start({ onMessage: async () => {} });
      expect((await post(base, '{}')).status).toBe(200);
    });

    it('passes an empty body on as undefined', async () => {
      let seen: BotRequest | undefined;
      const base = await start({
        onMessage: async (req, res) => {
          seen = req;
          res.status(400);
          res.end();
        },
      });
      expect((await post(base, '')).status).toBe(400);
      expect(seen).toBeDefined();
      expect(seen?.body).toBeUndefined();
    });

    it('rejects invalid JSON with 400 without calling the handler', async () => {
      let called = false;
      const base = await start({
        onMessage: async () => {
          called = true;
        },
      });
      expect((await post(base, '{not json')).status).toBe(400);
      expect(called).toBe(false);
    });

    it('rejects an oversized body with 413 without calling the handler', async () => {
      let called = false;
      const base = await start({
        maxBodyBytes: 64,
        onMessage: async () => {
          called = true;
        },
      });
      const res = await post(base, JSON.stringify({ text: 'x'.repeat(500) }));
      expect(res.status).toBe(413);
      expect(called).toBe(false);
    });

    it('returns 500 when the handler throws', async () => {
      const originalError = console.error;
      console.error = () => {};
      try {
        const base = await start({
          onMessage: async () => {
            throw new Error('boom');
          },
        });
        expect((await post(base, '{}')).status).toBe(500);
      } finally {
        console.error = originalError;
      }
    });

    it('rejects GET with 405', async () => {
      const base = await start();
      expect((await fetch(`${base}/api/messages`)).status).toBe(405);
    });
  });

  it('returns 404 for unknown paths', async () => {
    const base = await start();
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});
