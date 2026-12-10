import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import worker from '../cloudflare/traffic-news-content-api/worker.mjs';

const generator = fs.readFileSync(new URL('../patches/prepared-generator.js', import.meta.url), 'utf8');
test('valid calendar dates are accepted for automatic generation', () => {
  const section = generator.slice(generator.indexOf('function dateFromDateKey'), generator.indexOf('function dateKeyForDate'));
  const parse = new Function(section + ';return dateFromDateKey;')();
  assert.equal(parse('2027-01-06').toISOString(), '2027-01-06T12:00:00.000Z');
  assert.throws(() => parse('bad'));
});
function env(enabled, output) {
  const calls = [];
  return { calls, API_KEY: 'test-secret',
    DB: { prepare: () => ({ first: async () => ({ enabled: enabled ? 1 : 0, model: '@cf/qwen/qwen3.8-27b', editorial_prompt: '' }) }) },
    AI: { run: async (model, input) => { calls.push({ model, input }); return output; } },
  };
}
function request(auth = true) {
  return new Request('https://example.test/ai/generate', { method: 'POST', headers: auth ? { authorization: 'Bearer test-secret' } : {},
    body: JSON.stringify({ purpose:'review', messages:[{role:'system',content:'JSON'},{role:'user',content:'Test'}] }) });
}
test('AI is authenticated and disabled setting prevents model invocation', async () => {
  const e = env(false, {});
  assert.equal((await worker.fetch(request(false), e)).status, 401);
  assert.equal((await worker.fetch(request(), e)).status, 409);
  assert.equal(e.calls.length, 0);
});
test('AI semantic review accepts only valid boolean result and disables reasoning', async () => {
  const e = env(true, {choices:[{message:{content:'{"duplicate":false}'},finish_reason:'stop'}]});
  const response = await worker.fetch(request(), e);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).result, {duplicate:false});
  assert.equal(e.calls[0].input.chat_template_kwargs.enable_thinking, false);
  assert.equal((await worker.fetch(request(), env(true, {response:'{}'}))).status, 502);
});
test('automatic insert cannot replace an occupied date', () => {
  const source = fs.readFileSync(new URL('../cloudflare/traffic-news-content-api/worker.mjs', import.meta.url), 'utf8');
  assert.match(source, /ON CONFLICT\(date_key\) DO NOTHING/);
  assert.match(generator, /insertQueuePost\(item\)/);
});
