import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const DEFAULT_MODELS = {
  apify: 'jindrich.bar/qwen-image-2512',
  openai: 'black-forest-labs/flux.2-pro',
  fal: 'fal-ai/qwen-image',
  replicate: 'qwen/qwen-image',
  dashscope: 'qwen-image',
  openrouter: 'qwen/qwen-image-2512',
};

export const ENV_KEYS = {
  apify: 'APIFY_TOKEN',
  openai: 'OPENAI_API_KEY',
  fal: 'FAL_KEY',
  replicate: 'REPLICATE_API_TOKEN',
  dashscope: 'DASHSCOPE_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

function unique(list) {
  return [...new Set(list)];
}

export function configCandidates({ cwd = process.cwd(), home = homedir(), env = process.env, configPath } = {}) {
  const list = [];
  if (configPath) list.push(resolve(cwd, configPath));
  else if (env.IMAGEGEN_CONFIG) list.push(resolve(cwd, env.IMAGEGEN_CONFIG));
  list.push(
    join(cwd, 'imagegen.json'),
    join(home, '.imagegen.json'),
    join(home, '.config', 'imagegen', 'config.json'),
    // Совместимость с конфигом imagegen-mcp для DeepSeek Harness.
    join(home, '.dsh', 'imagegen.json'),
  );
  return unique(list);
}

export function readConfig({ cwd = process.cwd(), home = homedir(), env = process.env, configPath } = {}) {
  for (const file of configCandidates({ cwd, home, env, configPath })) {
    if (!existsSync(file)) continue;
    try {
      const cfg = JSON.parse(readFileSync(file, 'utf8'));
      return { ...cfg, _source: file };
    } catch (err) {
      return { _error: `не читается ${file}: ${err.message}`, _source: file };
    }
  }
  return {};
}

function legacyApifyToken(home) {
  const file = join(home, '.dsh', 'apify_token.txt');
  if (!existsSync(file)) return undefined;
  try {
    return readFileSync(file, 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Собирает действующую конфигурацию: окружение важнее файла конфига.
 * Возвращает функции keyFor/modelFor и пути вывода.
 */
export function resolveProvider({ cwd = process.cwd(), home = homedir(), env = process.env, providers = Object.keys(DEFAULT_MODELS), configPath } = {}) {
  const cfg = readConfig({ cwd, home, env, configPath });
  const cfgKeys = cfg.keys && typeof cfg.keys === 'object' ? cfg.keys : {};
  const cfgModels = cfg.models && typeof cfg.models === 'object' ? cfg.models : {};
  const legacyToken = legacyApifyToken(home);

  const keyFor = (provider) => {
    const fromEnv = env[ENV_KEYS[provider]];
    if (fromEnv) return fromEnv.trim();
    if (cfgKeys[provider]) return String(cfgKeys[provider]).trim();
    if (provider === 'apify' && legacyToken) return legacyToken;
    if (cfg.provider === provider && cfg.key) return String(cfg.key).trim();
    return undefined;
  };

  const keySourceFor = (provider) => {
    if (env[ENV_KEYS[provider]]) return `env:${ENV_KEYS[provider]}`;
    if (cfgKeys[provider]) return `${cfg._source} (keys.${provider})`;
    if (provider === 'apify' && legacyToken) return join(home, '.dsh', 'apify_token.txt');
    if (cfg.provider === provider && cfg.key) return cfg._source;
    return null;
  };

  const modelFor = (provider) => {
    if (env.IMAGEGEN_MODEL) return env.IMAGEGEN_MODEL;
    if (cfgModels[provider]) return cfgModels[provider];
    if (cfg.provider === provider && cfg.model) return cfg.model;
    return DEFAULT_MODELS[provider];
  };

  const provider =
    env.IMAGEGEN_PROVIDER ||
    cfg.provider ||
    providers.find((p) => keyFor(p)) ||
    'apify';

  const fromEnv = env.IMAGEGEN_ORDER
    ? env.IMAGEGEN_ORDER.split(',').map((s) => s.trim()).filter(Boolean)
    : null;
  const order = fromEnv || (Array.isArray(cfg.order) && cfg.order.length ? cfg.order : [provider]);

  return {
    cfg,
    provider,
    order,
    keyFor,
    keySourceFor,
    modelFor,
    model: modelFor(provider),
    baseUrl: env.IMAGEGEN_BASE_URL || cfg.baseUrl,
    outDir: resolve(cwd, env.IMAGEGEN_OUT || cfg.outDir || 'out'),
    projectsDir: resolve(cwd, env.IMAGEGEN_PROJECTS || cfg.projectsDir || 'projects'),
    configFile: cfg._source || null,
    error: cfg._error || null,
  };
}
