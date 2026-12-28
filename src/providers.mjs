/** Провайдеры генерации. Каждый возвращает [{ url } | { base64, contentType }]. */

const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

export function aspectToSize(aspect) {
  const map = { '1:1': [1024, 1024], '16:9': [1344, 768], '9:16': [768, 1344], '4:3': [1152, 864], '3:4': [864, 1152] };
  return map[aspect] || map['1:1'];
}

// Провайдеры часто врут про content-type: определяем формат по сигнатуре байтов.
export function sniffExt(buf) {
  if (buf.length > 3 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 11 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.length > 3 && buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  return null;
}

export function extForImage(item, bytes) {
  return sniffExt(bytes) || MIME_EXT[item.contentType] || 'png';
}

async function readError(r, text) {
  return text.slice(0, 400);
}

export const ADAPTERS = {
  // Apify-актор генерации: оплата идёт кредитами Apify, отдельный ключ провайдера не нужен.
  async apify({ prompt, model, key }) {
    if (!key) throw new Error('нет Apify-токена (APIFY_TOKEN или keys.apify)');
    const actor = (model || DEFAULT_APIFY_MODEL).replace('/', '~');
    const base = 'https://api.apify.com/v2';
    const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
    const runRes = await fetch(`${base}/acts/${actor}/runs?waitForFinish=180`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt }),
      signal: AbortSignal.timeout(300_000),
    });
    const runText = await runRes.text();
    if (!runRes.ok) throw new Error(`apify HTTP ${runRes.status}: ${await readError(runRes, runText)}`);
    let run = JSON.parse(runText).data;
    for (let i = 0; i < 90 && run.status !== 'SUCCEEDED'; i++) {
      if (['FAILED', 'ABORTED', 'TIMED-OUT'].includes(run.status)) throw new Error(`apify run ${run.status}`);
      await new Promise((r) => setTimeout(r, 2000));
      const poll = await fetch(`${base}/actor-runs/${run.id}`, { headers });
      if (!poll.ok) throw new Error(`apify poll HTTP ${poll.status}`);
      run = (await poll.json()).data;
    }
    if (run.status !== 'SUCCEEDED') throw new Error(`apify run не завершился: ${run.status}`);
    const itemsRes = await fetch(`${base}/datasets/${run.defaultDatasetId}/items`, { headers });
    if (!itemsRes.ok) throw new Error(`apify dataset HTTP ${itemsRes.status}`);
    const items = await itemsRes.json();
    const urls = items.flatMap((it) => [it.imageUrl, it.image, it.url]).filter(Boolean);
    if (!urls.length) throw new Error(`apify: в датасете нет картинок: ${JSON.stringify(items).slice(0, 300)}`);
    return urls.map((u) => ({ url: u }));
  },

  async fal({ prompt, aspect, model, key, n = 1 }) {
    const [w, h] = aspectToSize(aspect);
    const r = await fetch(`https://fal.run/${model}`, {
      method: 'POST',
      headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, image_size: { width: w, height: h }, num_images: n, enable_safety_checker: true }),
      signal: AbortSignal.timeout(300_000),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`fal HTTP ${r.status}: ${text.slice(0, 400)}`);
    const data = JSON.parse(text);
    return (data.images || []).map((im) => ({ url: im.url, contentType: im.content_type }));
  },

  async replicate({ prompt, aspect, model, key }) {
    const [w, h] = aspectToSize(aspect);
    const [owner, name] = model.split('/');
    const r = await fetch(`https://api.replicate.com/v1/models/${owner}/${name}/predictions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'wait=120' },
      body: JSON.stringify({ input: { prompt, aspect_ratio: aspect, width: w, height: h } }),
      signal: AbortSignal.timeout(300_000),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`replicate HTTP ${r.status}: ${text.slice(0, 400)}`);
    let data = JSON.parse(text);
    if (data.status && data.status !== 'succeeded') {
      const poll = data.urls?.get;
      for (let i = 0; i < 60 && poll; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const p = await fetch(poll, { headers: { Authorization: `Bearer ${key}` } });
        data = await p.json();
        if (data.status === 'succeeded' || data.status === 'failed') break;
      }
    }
    if (data.status === 'failed') throw new Error(`replicate failed: ${data.error}`);
    const out = Array.isArray(data.output) ? data.output : [data.output];
    return out.filter(Boolean).map((u) => (typeof u === 'string' ? { url: u } : u));
  },

  async dashscope({ prompt, aspect, model, key, n = 1 }) {
    const [w, h] = aspectToSize(aspect);
    const base = process.env.DASHSCOPE_BASE || 'https://dashscope-intl.aliyuncs.com';
    const create = await fetch(`${base}/api/v1/services/aigc/text2image/image-synthesis`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' },
      body: JSON.stringify({ model, input: { prompt }, parameters: { size: `${w}*${h}`, n, prompt_extend: true } }),
      signal: AbortSignal.timeout(60_000),
    });
    const ctext = await create.text();
    if (!create.ok) throw new Error(`dashscope HTTP ${create.status}: ${ctext.slice(0, 400)}`);
    const taskId = JSON.parse(ctext).output?.task_id;
    if (!taskId) throw new Error(`dashscope: нет task_id в ${ctext.slice(0, 300)}`);
    for (let i = 0; i < 90; i++) {
      await new Promise((res) => setTimeout(res, 2000));
      const t = await (
        await fetch(`${base}/api/v1/tasks/${taskId}`, { headers: { Authorization: `Bearer ${key}` } })
      ).json();
      const st = t.output?.task_status;
      if (st === 'SUCCEEDED') return (t.output.results || []).map((x) => ({ url: x.url, contentType: 'image/png' }));
      if (st === 'FAILED' || st === 'CANCELED') throw new Error(`dashscope ${st}: ${t.output?.message || ''}`);
    }
    throw new Error('dashscope: таймаут ожидания задачи');
  },

  // Любой OpenAI-совместимый шлюз (ProxyAPI, VseGPT, BotHub, Polza и т.п.):
  // POST {baseUrl}/v1/images/generations.
  async openai({ prompt, aspect, model, key, n = 1, baseUrl }) {
    const raw = (baseUrl || 'https://api.proxyapi.ru').replace(/\/+$/, '');
    // Шлюзы дают baseUrl по-разному: https://api.proxyapi.ru и https://polza.ai/api/v1.
    const base = /\/v\d+$/.test(raw) ? raw : `${raw}/v1`;
    const sizeMap = { '1:1': '1024x1024', '16:9': '1792x1024', '9:16': '1024x1792', '4:3': '1024x1024', '3:4': '1024x1024' };
    const r = await fetch(`${base}/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, size: sizeMap[aspect] || '1024x1024', n, response_format: 'b64_json' }),
      signal: AbortSignal.timeout(300_000),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`openai-compat HTTP ${r.status}: ${text.slice(0, 400)}`);
    const data = JSON.parse(text);
    const list = data.data || data.images || [];
    if (!list.length) throw new Error(`openai-compat: пустой ответ: ${text.slice(0, 300)}`);
    return list.map((im) => (im.b64_json ? { base64: im.b64_json, contentType: 'image/png' } : { url: im.url }));
  },

  async openrouter({ prompt, aspect, model, key }) {
    // OpenRouter отдаёт картинки через chat/completions с modalities=image (экспериментально).
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        modalities: ['image', 'text'],
        messages: [{ role: 'user', content: `${prompt} (aspect ratio ${aspect})` }],
      }),
      signal: AbortSignal.timeout(300_000),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`openrouter HTTP ${r.status}: ${text.slice(0, 400)}`);
    const data = JSON.parse(text);
    const images = data.choices?.[0]?.message?.images || [];
    if (!images.length) throw new Error(`openrouter: в ответе нет картинок: ${text.slice(0, 300)}`);
    return images.map((im) => {
      const url = im.image_url?.url || im.url || '';
      return url.startsWith('data:') ? { base64: url.split(',')[1], contentType: 'image/png' } : { url };
    });
  },
};

const DEFAULT_APIFY_MODEL = 'jindrich.bar/qwen-image-2512';
