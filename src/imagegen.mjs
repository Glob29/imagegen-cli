import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADAPTERS, extForImage } from './providers.mjs';
import { ENV_KEYS } from './config.mjs';

function slugifyProject(project) {
  return project
    .toLowerCase()
    .replace(/[^a-zа-я0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '') || 'project';
}

function slugifyPrompt(prompt) {
  return prompt
    .toLowerCase()
    .replace(/[^a-zа-я0-9]+/gi, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'image';
}

export async function saveImages(list, prompt, { dir, project, projectsDir } = {}) {
  const targetDir = project ? join(projectsDir, slugifyProject(project), 'assets') : dir;
  mkdirSync(targetDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const slug = slugifyPrompt(prompt);
  const saved = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    let bytes;
    if (item.base64) {
      bytes = Buffer.from(item.base64, 'base64');
    } else if (item.url) {
      const r = await fetch(item.url, { signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`не скачал картинку ${item.url}: HTTP ${r.status}`);
      bytes = Buffer.from(await r.arrayBuffer());
    } else {
      throw new Error('провайдер вернул элемент без url и base64');
    }
    if (!bytes.length) throw new Error('провайдер вернул пустые данные картинки');
    const ext = extForImage(item, bytes) || 'png';
    const file = join(targetDir, `${stamp}-${slug}${list.length > 1 ? `-${i + 1}` : ''}.${ext}`);
    writeFileSync(file, bytes);
    saved.push({ path: file, bytes: bytes.length, url: item.url ?? null, ext });
  }
  return saved;
}

export function planGeneration({ conf, provider, model }) {
  const chain = provider ? [provider] : conf.order;
  return chain.map((p) => {
    const known = Boolean(ADAPTERS[p]);
    const keyPresent = Boolean(conf.keyFor(p));
    return {
      provider: p,
      model: model || conf.modelFor(p),
      keyPresent,
      usable: known && (p === 'apify' || keyPresent),
      reason: !known ? 'неизвестный провайдер' : p !== 'apify' && !keyPresent ? 'нет API-ключа' : null,
    };
  });
}

/**
 * Генерирует картинки. Явный provider используется ровно один; без него идёт
 * перебор conf.order, и первый успешный провайдер возвращает результат.
 */
export async function generate(
  { prompt, aspect = '1:1', provider, model, n = 1, project, outDir },
  { conf, adapters = ADAPTERS, onAttempt } = {},
) {
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) throw new Error('нужен непустой prompt');
  if (!conf) throw new Error('generate: не передана конфигурация (conf)');
  const count = Math.max(1, Math.min(4, Number(n) || 1));
  const chain = provider ? [provider] : conf.order;
  const errors = [];
  for (const prov of chain) {
    const adapter = adapters[prov];
    if (!adapter) {
      errors.push(`${prov}: неизвестный провайдер`);
      continue;
    }
    const key = conf.keyFor(prov);
    if (!key && prov !== 'apify') {
      errors.push(`${prov}: нет API-ключа (переменная ${ENV_KEYS[prov]} или "keys":{"${prov}":"..."} в конфиге)`);
      continue;
    }
    try {
      if (onAttempt) onAttempt(prov);
      const imgs = await adapter({
        prompt,
        aspect,
        model: model || conf.modelFor(prov),
        key,
        baseUrl: conf.baseUrl,
        n: count,
      });
      if (!imgs.length) throw new Error('провайдер вернул пустой список картинок');
      const files = await saveImages(imgs, prompt, {
        dir: outDir || conf.outDir,
        project,
        projectsDir: conf.projectsDir,
      });
      return files.map((f) => ({ ...f, provider: prov }));
    } catch (err) {
      errors.push(`${prov}: ${err instanceof Error ? err.message : String(err)}`);
      if (provider) break; // явный выбор не подменяем
    }
  }
  throw new Error(`не удалось сгенерировать ни одним провайдером:\n- ${errors.join('\n- ')}`);
}
