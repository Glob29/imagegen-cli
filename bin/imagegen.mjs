#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODELS, ENV_KEYS, resolveProvider } from '../src/config.mjs';
import { ADAPTERS } from '../src/providers.mjs';
import { generate, planGeneration } from '../src/imagegen.mjs';

const VERSION = '1.0.0';
const HERE = fileURLToPath(new URL('..', import.meta.url));
const BOOLEAN_FLAGS = new Set(['json', 'dry-run', 'help', 'version', 'force', 'quiet']);
const VALUE_FLAGS = new Set(['provider', 'model', 'aspect', 'n', 'project', 'out', 'prompt', 'config']);
const COMMANDS = new Set(['generate', 'status', 'check', 'providers', 'init', 'help']);

const HELP = `imagegen ${VERSION} — генерация картинок из командной строки

Использование:
  imagegen "кот в космосе"                    сгенерировать картинку
  imagegen generate --prompt "..." [опции]    то же явной командой
  imagegen status [--json]                    показать провайдеров, модели и наличие ключей
  imagegen providers                          список поддерживаемых провайдеров
  imagegen init [--force]                     создать imagegen.json из примера

Опции generate:
  --prompt <text>       описание картинки (или позиционным аргументом)
  --aspect <r>          1:1 (по умолчанию), 16:9, 9:16, 4:3, 3:4
  --provider <name>     apify | openai | fal | replicate | dashscope | openrouter
  --model <id>          переопределить модель или Apify-актор
  --n <1..4>            сколько вариантов (по умолчанию 1)
  --project <name>      сохранить в projects/<name>/assets/
  --out <dir>           переопределить папку вывода
  --config <file>       путь к imagegen.json
  --dry-run             показать цепочку провайдеров, не вызывать сеть
  --json                машиночитаемый вывод

Переменные окружения: APIFY_TOKEN, OPENAI_API_KEY, FAL_KEY,
REPLICATE_API_TOKEN, DASHSCOPE_API_KEY, OPENROUTER_API_KEY, IMAGEGEN_PROVIDER,
IMAGEGEN_ORDER, IMAGEGEN_MODEL, IMAGEGEN_BASE_URL, IMAGEGEN_OUT,
IMAGEGEN_PROJECTS, IMAGEGEN_CONFIG.

Конфиг ищется в ./imagegen.json, ~/.imagegen.json, ~/.config/imagegen/config.json
и ~/.dsh/imagegen.json (совместимость с imagegen-mcp). Окружение важнее файла.
Токены в вывод не печатаются.
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '--') {
      flags._.push(...argv.slice(i + 1));
      break;
    }
    if (raw === '-h') { flags.help = true; continue; }
    if (raw === '-v') { flags.version = true; continue; }
    if (!raw.startsWith('--')) { flags._.push(raw); continue; }
    const eq = raw.indexOf('=');
    const name = eq >= 0 ? raw.slice(2, eq) : raw.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      if (eq >= 0) throw new UsageError(`флаг --${name} не принимает значение`);
      flags[name] = true;
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw new UsageError(`неизвестный флаг --${name}`);
    let value;
    if (eq >= 0) value = raw.slice(eq + 1);
    else {
      value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`флагу --${name} нужно значение`);
    }
    flags[name] = value;
  }
  return flags;
}

function statusObject(conf) {
  const providers = Object.keys(ADAPTERS);
  const chain = [...new Set([conf.provider, ...conf.order])];
  return {
    provider: conf.provider,
    fallbackOrder: conf.order,
    model: conf.model,
    models: chain.map((p) => ({
      provider: p,
      model: conf.modelFor(p),
      keyPresent: Boolean(conf.keyFor(p)),
      keySource: conf.keySourceFor(p),
    })),
    outputDir: conf.outDir,
    projectsDir: conf.projectsDir,
    configFile: conf.configFile,
    configError: conf.error,
    configuredProviders: providers,
  };
}

function printStatus(conf, asJson, out) {
  const obj = statusObject(conf);
  if (asJson) {
    out(JSON.stringify(obj, null, 2));
    return;
  }
  out(`Провайдер по умолчанию: ${obj.provider}`);
  out(`Цепочка: ${obj.fallbackOrder.join(' → ')}`);
  out(`Конфиг: ${obj.configFile || 'не найден (только окружение)'}`);
  if (obj.configError) out(`Ошибка конфига: ${obj.configError}`);
  out('Провайдеры:');
  for (const m of obj.models) {
    const key = m.provider === 'apify' ? (m.keyPresent ? 'токен есть' : 'НЕТ ТОКЕНА') : m.keyPresent ? 'ключ есть' : 'НЕТ КЛЮЧА';
    out(`  ${m.provider.padEnd(11)} ${key.padEnd(13)} ${m.model}` + (m.keySource ? `  [${m.keySource}]` : ''));
  }
  out(`Вывод: ${obj.outputDir}`);
  out(`Проекты: ${obj.projectsDir}`);
}

function initConfig(cwd, force, out) {
  const dst = join(cwd, 'imagegen.json');
  if (existsSync(dst) && !force) {
    throw new Error(`${dst} уже существует (используйте --force для перезаписи)`);
  }
  const example = readFileSync(join(HERE, 'imagegen.example.json'), 'utf8');
  writeFileSync(dst, example);
  out(`Создан ${dst}. Впишите ключи или задайте переменные окружения; файл в .gitignore.`);
}

/**
 * Точка входа CLI, пригодная для вызова из тестов и скриптов.
 * Возвращает код выхода; ничего не завершает принудительно.
 */
export async function run(
  argv,
  { cwd = process.cwd(), home = homedir(), env = process.env, out = (s) => console.log(s), err = (s) => console.error(s) } = {},
) {
  const flags = parseArgs(argv);
  if (flags.version) {
    out(VERSION);
    return 0;
  }
  if (flags.help) {
    out(HELP);
    return 0;
  }

  let command = 'generate';
  let positional = [...flags._];
  if (positional.length && COMMANDS.has(positional[0])) {
    command = positional[0];
    positional = positional.slice(1);
  }

  if (command === 'help') { out(HELP); return 0; }
  if (command === 'providers') {
    for (const p of Object.keys(ADAPTERS)) {
      out(`${p.padEnd(11)} ${DEFAULT_MODELS[p]}  (ключ: ${ENV_KEYS[p]})`);
    }
    return 0;
  }
  if (command === 'init') {
    initConfig(cwd, Boolean(flags.force), out);
    return 0;
  }

  const conf = resolveProvider({ cwd, home, env, configPath: flags.config });
  if (command === 'status' || command === 'check') {
    printStatus(conf, Boolean(flags.json), out);
    return 0;
  }

  if (flags.help) { out(HELP); return 0; }

  const prompt = flags.prompt ?? positional.join(' ').trim();
  if (!prompt) throw new UsageError('нужен prompt: imagegen "описание картинки"');
  const provider = flags.provider;
  if (provider && !ADAPTERS[provider]) {
    throw new UsageError(`неизвестный провайдер ${provider}; доступны: ${Object.keys(ADAPTERS).join(', ')}`);
  }
  const aspect = flags.aspect || '1:1';
  const n = flags.n === undefined ? 1 : Number(flags.n);
  if (!Number.isFinite(n) || n < 1 || n > 4) throw new UsageError('--n должно быть числом от 1 до 4');

  if (flags['dry-run']) {
    const plan = planGeneration({ conf, provider, model: flags.model });
    if (flags.json) {
      out(JSON.stringify({ ok: true, dryRun: true, prompt, aspect, n, plan }, null, 2));
    } else {
      out(`dry-run: prompt="${prompt}", aspect=${aspect}, n=${n}`);
      for (const step of plan) {
        out(`  ${step.provider.padEnd(11)} ${step.model}  ${step.usable ? 'готов' : `пропуск: ${step.reason}`}`);
      }
    }
    return 0;
  }

  const files = await generate(
    { prompt, aspect, provider, model: flags.model, n, project: flags.project, outDir: flags.out ? resolve(cwd, flags.out) : undefined },
    {
      conf,
      onAttempt: flags.quiet ? undefined : (p) => err(`→ ${p}...`),
    },
  );

  if (flags.json) {
    out(JSON.stringify({ ok: true, provider: files[0]?.provider ?? null, files }, null, 2));
  } else {
    for (const f of files) {
      out(`${f.path} (${Math.round(f.bytes / 1024)} KB, ${f.provider})`);
    }
  }
  return 0;
}

export function formatError(e) {
  const message = e instanceof Error ? e.message : String(e);
  return e instanceof UsageError ? `ошибка: ${message}\nПодсказка: imagegen --help` : `ошибка: ${message}`;
}

let isMain = false;
if (process.argv[1]) {
  try {
    isMain = realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    isMain = false;
  }
}
if (isMain) {
  run(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(formatError(e));
      process.exit(e instanceof UsageError ? 2 : 1);
    });
}
