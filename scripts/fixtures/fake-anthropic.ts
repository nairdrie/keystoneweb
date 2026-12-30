/** A stand-in for the Claude Messages API (streaming), so the chatbot can be tested without a key or a bill. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeRequest {
  model: string;
  system: Array<{ text: string; cache_control?: unknown }>;
  messages: Array<{ role: string; content: string }>;
  output_config?: unknown;
  [key: string]: unknown;
}
export interface FakeReply { chunks?: string[]; stop?: string; status?: number; delayMs?: number }

export async function startFakeAnthropic(reply: (req: FakeRequest) => FakeReply, port = 0) {
  const requests: FakeRequest[] = [];
  const server = http.createServer((req, res) => {
    const body: Buffer[] = [];
    req.on('data', (c) => body.push(c));
    req.on('end', async () => {
      const request = JSON.parse(Buffer.concat(body).toString('utf8')) as FakeRequest;
      requests.push(request);
      const { chunks = [], stop = 'end_turn', status = 200, delayMs = 0 } = reply(request);
      if (status !== 200) {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'fake failure' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const usage = { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 };
      send('message_start', { message: { id: 'msg_fake', type: 'message', role: 'assistant', model: request.model, content: [], stop_reason: null, stop_sequence: null, usage } });
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      for (const text of chunks) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
      }
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } });
      send('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
