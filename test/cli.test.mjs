import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveProvider } from '../src/config.mjs';
import { sniffExt, aspectToSize } from '../src/providers.mjs';
import { run } from '../bin/imagegen.mjs';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function sandboxEnv(home, extra = {}) {
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    IMAGEGEN_CONFIG: join(home, 'missing.json'),
    APIFY_TOKEN: '',
    OPENAI_API_KEY: '',
    FAL_KEY: '',
    REPLICATE_API_TOKEN: '',
    DASHSCOPE_API_KEY: '',
    OPENROUTER_API_KEY: '',
    IMAGEGEN_PROVIDER: '',
    IMAGEGEN_ORDER: '',
    IMAGEGEN_MODEL: '',
    IMAGEGEN_BASE_URL: '',
    ...extra,
  };
}

async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

async function cli(argv, dir, extraEnv = {}) {
  const stdout = [];
  const stderr = [];
  const code = await run(argv, {
    cwd: dir,
    home: dir,
    env: sandboxEnv(dir, extraEnv),
    out: (line) => stdout.push(String(line)),
    err: (line) => stderr.push(String(line)),
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

test('sniffExt определяет PNG/JPEG/WEBP по байтам', () => {
  assert.equal(sniffExt(Buffer.from(PNG_1X1, 'base64')), 'png');
  assert.equal(sniffExt(Buffer.from([0xff, 0xd8, 0xff, 0x00])), 'jpg');
  assert.equal(sniffExt(Buffer.from('RIFF0000WEBP', 'ascii')), 'webp');
  assert.equal(sniffExt(Buffer.from('nope')), null);
});

test('aspectToSize знает все соотношения и фолбэк', () => {
  assert.deepEqual(aspectToSize('16:9'), [1344, 768]);
  assert.deepEqual(aspectToSize('нечто'), [1024, 1024]);
});

test('окружение важнее конфига, секреты не попадают в keySource', () => {
  const dir = mkdtempSync(join(tmpdir(), 'imagegen-cfg-'));
  try {
    const conf = resolveProvider({
      cwd: dir,
      home: dir,
      env: { OPENAI_API_KEY: 'sk-secret', IMAGEGEN_PROVIDER: 'openai', IMAGEGEN_MODEL: 'm-test', IMAGEGEN_BASE_URL: 'http://x' },
    });
    assert.equal(conf.provider, 'openai');
    assert.equal(conf.model, 'm-test');
    assert.equal(conf.keyFor('openai'), 'sk-secret');
    assert.equal(conf.keySourceFor('openai'), 'env:OPENAI_API_KEY');
    assert.ok(!conf.keySourceFor('openai').includes('sk-secret'));
    assert.equal(conf.keyFor('fal'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI генерирует картинку через OpenAI-совместимый шлюз', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'imagegen-run-'));
  let received;
  try {
    await withServer(
      (req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          received = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ b64_json: PNG_1X1 }] }));
        });
      },
      async (baseUrl) => {
        const { code, stdout } = await cli(
          ['generate', '--provider', 'openai', '--model', 'mock-image', '--aspect', '16:9', '--prompt', 'кот в космосе', '--json'],
          dir,
          { OPENAI_API_KEY: 'test-key', IMAGEGEN_BASE_URL: baseUrl },
        );
        assert.equal(code, 0);
        const out = JSON.parse(stdout);
        assert.equal(out.ok, true);
        assert.equal(out.provider, 'openai');
        assert.equal(out.files.length, 1);
        assert.ok(existsSync(out.files[0].path));
        assert.equal(readFileSync(out.files[0].path).subarray(0, 4).toString('hex'), '89504e47');
        assert.equal(received.url, '/v1/images/generations');
        assert.equal(received.auth, 'Bearer test-key');
        assert.equal(received.body.prompt, 'кот в космосе');
        assert.equal(received.body.size, '1792x1024');
        assert.equal(received.body.model, 'mock-image');
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI перебирает цепочку провайдеров и сохраняет в проект', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'imagegen-chain-'));
  try {
    await withServer(
      (req, res) => {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ b64_json: PNG_1X1 }] }));
        });
      },
      async (baseUrl) => {
        const { code, stdout } = await cli(['Мой проект', '--project', 'Demo Project', '--json'], dir, {
          OPENAI_API_KEY: 'test-key',
          IMAGEGEN_PROVIDER: 'openai',
          IMAGEGEN_ORDER: 'fal,openai',
          IMAGEGEN_BASE_URL: baseUrl,
        });
        assert.equal(code, 0);
        const out = JSON.parse(stdout);
        assert.equal(out.provider, 'openai');
        assert.match(out.files[0].path, /projects[\\/]demo-project[\\/]assets[\\/].*\.png$/);
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('status показывает ключи, но не сами секреты', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'imagegen-status-'));
  try {
    const { code, stdout } = await cli(['status', '--json'], dir, {
      OPENAI_API_KEY: 'very-secret-value',
      IMAGEGEN_PROVIDER: 'openai',
    });
    assert.equal(code, 0);
    const out = JSON.parse(stdout);
    assert.equal(out.provider, 'openai');
    assert.equal(out.models.find((m) => m.provider === 'openai').keyPresent, true);
    assert.ok(!stdout.includes('very-secret-value'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dry-run не обращается к сети и показывает цепочку', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'imagegen-dry-'));
  try {
    const { code, stdout } = await cli(['котик', '--dry-run', '--json'], dir, {
      IMAGEGEN_PROVIDER: 'openai',
      IMAGEGEN_ORDER: 'fal,openai',
      IMAGEGEN_BASE_URL: 'http://127.0.0.1:1',
    });
    assert.equal(code, 0);
    const out = JSON.parse(stdout);
    assert.equal(out.dryRun, true);
    assert.deepEqual(out.plan.map((p) => p.provider), ['fal', 'openai']);
    assert.equal(out.plan[0].usable, false);
    assert.equal(out.plan[0].reason, 'нет API-ключа');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
