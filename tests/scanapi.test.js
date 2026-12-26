// api/scan.js — the scanning route, run as a plain function with a stubbed fetch.
// Nothing here calls a real model: the point is what the route does with each answer, each bad
// request, and each failure of the service behind it.
import { test } from 'node:test';
import assert from 'node:assert';

import handler, { resetRateLimit, rateLimited, clientIp, readImage, providerBody, answerText } from '../api/scan.js';
import { SCAN_LIMITS } from '../src/scanparse.js';

const KEY = 'test-key-not-a-real-one';
const b64 = (n) => Buffer.from('x'.repeat(n)).toString('base64');
const dataUrl = (bytes = 2000, type = 'image/jpeg') => `data:${type};base64,${b64(bytes)}`;

const goodAnswer = {
  items: [{ name: 'Paneer Tikka', qty: 2, lineTotal: 240 }, { name: 'Butter Naan', qty: 4, lineTotal: 240 }],
  charges: [{ label: 'GST 5%', amount: 39 }],
  billTotal: 819,
};

function fakeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { this.ended = true; return this; },
  };
  return res;
}

function req({ method = 'POST', body = { image: dataUrl() }, ip = '1.2.3.4', headers } = {}) {
  return { method, body, headers: headers || { 'x-forwarded-for': ip } };
}

// every test sets its own environment, so one test's key cannot leak into the next
function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; }
  return Promise.resolve().then(fn).finally(() => {
    for (const k of Object.keys(saved)) { if (saved[k] == null) delete process.env[k]; else process.env[k] = saved[k]; }
  });
}

// a stubbed fetch that answers with a chat-completions style payload
function stubFetch(answer, { status = 200, throwIt = null, inspect } = {}) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    if (inspect) inspect(calls[calls.length - 1]);
    if (throwIt) throw throwIt;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => ({ choices: [{ message: { content: typeof answer === 'string' ? answer : JSON.stringify(answer) } }] }),
      text: async () => (typeof answer === 'string' ? answer : JSON.stringify(answer)),
    };
  };
  impl.calls = calls;
  return impl;
}

const realFetch = globalThis.fetch;
function withFetch(impl, fn) {
  globalThis.fetch = impl;
  return Promise.resolve().then(fn).finally(() => { globalThis.fetch = realFetch; });
}

test('scan api: only POST is answered', async () => {
  await withEnv({ VISION_API_KEY: KEY }, async () => {
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const res = fakeRes();
      await handler(req({ method }), res);
      assert.equal(res.statusCode, 405);
      assert.equal(res.body.code, 'method');
    }
    const preflight = fakeRes();
    await handler({ method: 'OPTIONS', headers: {} }, preflight);
    assert.equal(preflight.statusCode, 204);
  });
});

test('scan api: without a key in the environment the route says so and does nothing', async () => {
  await withEnv({ VISION_API_KEY: null, OPENAI_API_KEY: null }, async () => {
    let called = 0;
    await withFetch(async () => { called += 1; return { ok: true, status: 200, json: async () => ({}) }; }, async () => {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 503);
      assert.equal(res.body.code, 'unconfigured');
      assert.equal(called, 0, 'no call is made without a key');
      assert.doesNotMatch(JSON.stringify(res.body), /api[_ ]?key/i, 'the reply never mentions a key');
    });
  });
});

test('scan api: a bad photo is refused before any call is made', async () => {
  await withEnv({ VISION_API_KEY: KEY }, async () => {
    let called = 0;
    await withFetch(async () => { called += 1; return { ok: true, status: 200, json: async () => ({}) }; }, async () => {
      const cases = [
        [{}, /No photo/],
        [{ image: '' }, /No photo/],
        [{ image: dataUrl(1000, 'image/gif') }, /JPEG, PNG or WebP/],
        [{ image: 'data:image/jpeg;base64,!!!!not base64!!!!' }, /not valid base64/],
        [{ image: dataUrl(Math.ceil(SCAN_LIMITS.maxImageBytes * 1.2)) }, /limit for scanning is 4 MB/],
      ];
      for (const [body, why] of cases) {
        const res = fakeRes();
        await handler(req({ body }), res);
        assert.equal(res.statusCode, 400, JSON.stringify(body).slice(0, 60));
        assert.match(res.body.error, why);
      }
      assert.equal(called, 0, 'none of these reached the model');
      const notJson = fakeRes();
      await handler({ method: 'POST', body: '{oops', headers: {} }, notJson);
      assert.equal(notJson.statusCode, 400);
    });
  });
});

test('scan api: a good photo is sent as a JSON-only question and the answer comes back checked', async () => {
  await withEnv({ VISION_API_KEY: KEY, VISION_MODEL: 'vision-test' }, async () => {
    const fetchImpl = stubFetch(goodAnswer, {
      inspect: (call) => {
        assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
        assert.equal(call.opts.method, 'POST');
        assert.match(call.opts.headers.Authorization, /^Bearer /);
        assert.equal(call.body.model, 'vision-test');
        assert.equal(call.body.temperature, 0);
        assert.deepEqual(call.body.response_format, { type: 'json_object' });
        const [, user] = call.body.messages;
        assert.match(user.content[1].image_url.url, /^data:image\/jpeg;base64,/);
        assert.match(call.body.messages[0].content, /lineTotal/);
      },
    });
    await withFetch(fetchImpl, async () => {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.ok, true);
      assert.equal(res.body.source, 'ai');
      assert.equal(res.body.items.length, 2);
      assert.equal(res.body.items[0].unitPrice, 120);
      assert.equal(res.body.sum, 519);
      assert.equal(res.body.billTotal, 819);
      assert.equal(res.body.mismatch, true, 'the total mismatch is reported, not hidden');
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.doesNotMatch(JSON.stringify(res.body), new RegExp(KEY), 'the key is never in the reply');
    });
  });
});

test('scan api: an answer that is not a bill is a refusal the browser can fall back from', async () => {
  await withEnv({ VISION_API_KEY: KEY }, async () => {
    for (const [answer, status, code] of [
      ['I could not read this photo.', 422, 'unreadable'],
      [{ items: [] }, 422, 'no-items'],
      ['', 502, 'empty'],
    ]) {
      await withFetch(stubFetch(answer), async () => {
        const res = fakeRes();
        await handler(req(), res);
        assert.equal(res.statusCode, status, String(answer).slice(0, 30));
        assert.equal(res.body.code, code);
        assert.equal(res.body.ok, false);
      });
    }
  });
});

test('scan api: a service that fails, times out or is unreachable never leaks its own error', async () => {
  await withEnv({ VISION_API_KEY: KEY }, async () => {
    // the provider rejects the key and prints it in the body
    await withFetch(async () => ({
      ok: false, status: 401,
      text: async () => `Incorrect API key provided: ${KEY}`,
      json: async () => ({}),
    }), async () => {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 502);
      assert.equal(res.body.code, 'upstream');
      assert.doesNotMatch(JSON.stringify(res.body), new RegExp(KEY), 'the provider’s message stays in the log');
    });

    // the network is down
    await withFetch(async () => { throw new Error('ENOTFOUND'); }, async () => {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 504);
      assert.equal(res.body.code, 'network');
    });

    // the request was aborted by the timeout
    await withFetch(async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }, async () => {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 504);
      assert.equal(res.body.code, 'timeout');
    });
  });
});

test('scan api: too many scans from one address are turned away with a retry time', async () => {
  await withEnv({ VISION_API_KEY: KEY, SCAN_MAX_PER_WINDOW: '2', SCAN_WINDOW_MS: '60000' }, async () => {
    resetRateLimit();
    await withFetch(stubFetch(goodAnswer), async () => {
      const first = fakeRes();
      await handler(req({ ip: '9.9.9.9' }), first);
      assert.equal(first.statusCode, 200);
      const second = fakeRes();
      await handler(req({ ip: '9.9.9.9' }), second);
      assert.equal(second.statusCode, 200);
      const third = fakeRes();
      await handler(req({ ip: '9.9.9.9' }), third);
      assert.equal(third.statusCode, 429);
      assert.equal(third.body.code, 'rate');
      assert.match(third.body.error, /Too many scans/);
      assert.ok(Number(third.headers['retry-after']) > 0);
      // another address is unaffected
      const other = fakeRes();
      await handler(req({ ip: '8.8.8.8' }), other);
      assert.equal(other.statusCode, 200);
    });
    resetRateLimit();
  });
});

test('scan api: the rate window forgets old scans', () => {
  resetRateLimit();
  const cfg = { maxPerWindow: 1, windowMs: 1000 };
  assert.equal(rateLimited('ip', cfg, 1000), 0, 'first scan allowed');
  assert.ok(rateLimited('ip', cfg, 1200) > 0, 'second one inside the window is refused');
  assert.equal(rateLimited('ip', cfg, 2600), 0, 'after the window it is allowed again');
  resetRateLimit();
});

test('scan api: the address comes from the proxy header, and a missing one is not a crash', () => {
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '10.1.1.1, 10.2.2.2' } }), '10.1.1.1');
  assert.equal(clientIp({ headers: { 'x-real-ip': '10.3.3.3' } }), '10.3.3.3');
  assert.equal(clientIp({ headers: {} }), 'unknown');
  assert.equal(clientIp({}), 'unknown');
});

test('scan api: the image reader understands a data URL and a bare base64 body', () => {
  const fromUrl = readImage({ image: dataUrl(1200, 'image/png') });
  assert.equal(fromUrl.mediaType, 'image/png');
  assert.ok(fromUrl.bytes > 1000);
  const bare = readImage({ base64: b64(800), mediaType: 'image/webp' });
  assert.equal(bare.mediaType, 'image/webp');
  assert.ok(bare.bytes > 500);
  assert.match(readImage({ image: 'hello world' }).error, /No photo|Only JPEG/);
});

test('scan api: the provider request carries the photo and asks for nothing else', () => {
  const body = providerBody({ model: 'm' }, { mediaType: 'image/jpeg', base64: 'AAA' });
  assert.equal(body.model, 'm');
  assert.equal(body.messages.length, 2);
  assert.deepEqual(body.messages[1].content[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } });
  assert.equal(answerText({ choices: [{ message: { content: 'x' } }] }), 'x');
  assert.equal(answerText({ choices: [{ message: { content: [{ text: 'a' }, { text: 'b' }] } }] }), 'ab');
  assert.equal(answerText({}), '');
  assert.equal(answerText(null), '');
});

// One scan in ten used to come back with nothing at all from the provider and then answer in a
// second when asked again. The function now asks twice itself, so the person never sees it.
test('scan api: a provider that fails once is asked again, silently', async () => {
  await withEnv({ VISION_API_KEY: KEY, SCAN_MAX_PER_WINDOW: '9', SCAN_WINDOW_MS: '60000' }, async () => {
    resetRateLimit();
    let n = 0;
    const flaky = async () => {
      n += 1;
      if (n === 1) throw new Error('socket hang up');
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(goodAnswer) } }] }), text: async () => '' };
    };
    await withFetch(flaky, async () => {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 200, 'the second try answered');
      assert.equal(n, 2, 'the provider was asked exactly twice');
    });

    let m = 0;
    resetRateLimit();
    const downOnce = async () => {
      m += 1;
      if (m === 1) return { ok: false, status: 503, text: async () => 'overloaded', json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(goodAnswer) } }] }), text: async () => '' };
    };
    await withFetch(downOnce, async () => {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 200, 'a 503 is worth one more ask');
    });

    let k = 0;
    resetRateLimit();
    const badKey = async () => {
      k += 1;
      return { ok: false, status: 400, text: async () => 'bad key', json: async () => ({}) };
    };
    await withFetch(badKey, async () => {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 502);
      assert.equal(k, 1, 'a 400 is not worth asking again');
    });
  });
});

// The route refuses work it never agreed to do: the wrong content type, a body bigger than the
// photo limit allows, and it says so in one short line without naming anything internal.
test('the scan route refuses a non-JSON request and an oversized body', async () => {
  await withEnv({ VISION_API_KEY: KEY }, async () => {
    resetRateLimit();

    const wrongType = fakeRes();
    await handler(req({ headers: { 'x-forwarded-for': '9.9.9.9', 'content-type': 'text/plain' } }), wrongType);
    assert.equal(wrongType.statusCode, 415);
    assert.equal(wrongType.body.ok, false);
    assert.match(wrongType.body.error, /JSON/);

    const tooBigHeader = fakeRes();
    await handler(req({ headers: { 'x-forwarded-for': '9.9.9.9', 'content-type': 'application/json', 'content-length': String(7 * 1024 * 1024) } }), tooBigHeader);
    assert.equal(tooBigHeader.statusCode, 413);

    const tooBigBody = fakeRes();
    await handler({ method: 'POST', body: 'x'.repeat(7 * 1024 * 1024), headers: { 'x-forwarded-for': '9.9.9.9' } }, tooBigBody);
    assert.equal(tooBigBody.statusCode, 413);
  });
});

// Whatever the provider said — a key name, an account id, a stack of JSON — the reply to the browser
// is one sentence, and the detail stays in the server log.
test('a provider failure is reported without the provider’s own words', async () => {
  await withEnv({ VISION_API_KEY: KEY }, async () => {
    resetRateLimit();
    const realFetch = global.fetch;
    global.fetch = async () => ({
      ok: false, status: 400,
      text: async () => 'invalid api key: sk-secret-looking-thing for project 12345',
    });
    const realError = console.error;
    const logged = [];
    console.error = (...a) => logged.push(a.join(' '));
    try {
      const res = fakeRes();
      await handler(req(), res);
      assert.equal(res.statusCode, 502);
      const asText = JSON.stringify(res.body);
      assert.equal(/sk-secret-looking-thing|project 12345|invalid api key/i.test(asText), false, 'the provider text is not echoed');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.ok(logged.join(' ').includes('400'), 'the detail is in the log instead');
    } finally {
      global.fetch = realFetch;
      console.error = realError;
    }
  });
});
