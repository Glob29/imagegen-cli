# imagegen-cli

Генерация картинок из командной строки и из скриптов. Без MCP-сервера и без
зависимостей: только Node.js 18+ и встроенный `fetch`.

Поддерживаемые провайдеры: **Apify** (Qwen-Image, оплата кредитами Apify),
любой **OpenAI-совместимый шлюз** (ProxyAPI, VseGPT, BotHub, Polza и т.п.),
**fal**, **Replicate**, **DashScope** (Alibaba) и **OpenRouter**.

## Установка

```bash
npm install -g github:Glob29/imagegen-cli
imagegen --version
```

Или без установки:

```bash
git clone https://github.com/Glob29/imagegen-cli.git
cd imagegen-cli
node bin/imagegen.mjs --help
```

## Быстрый старт

Самый простой путь — Apify: выпустите токен в Apify Console → Settings →
Integrations → Personal API tokens и задайте его в окружении.

```bash
# PowerShell
$env:APIFY_TOKEN = "..."

# bash
export APIFY_TOKEN="..."

imagegen "кот в космосе, акварель" --aspect 16:9
```

Картинка сохраняется в `./out/`. Для проекта — в `./projects/<проект>/assets/`:

```bash
imagegen "новогодняя открытка" --project pups
```

Для OpenAI-совместимого шлюза достаточно `OPENAI_API_KEY` и, если шлюз не
ProxyAPI, `--config` с `baseUrl` (см. ниже).

## Команды

```text
imagegen "промпт" [опции]                 сгенерировать картинку
imagegen generate --prompt "..." [опции]  то же явной командой
imagegen status [--json]                  провайдер, модель, наличие ключей
imagegen providers                        список провайдеров и переменных с ключом
imagegen init [--force]                   создать imagegen.json из примера
imagegen --help | --version
```

### Опции генерации

| Опция | Что делает |
|---|---|
| `--prompt <text>` | Описание картинки. Можно передать позиционно. |
| `--aspect <r>` | `1:1` (по умолчанию), `16:9`, `9:16`, `4:3`, `3:4`. У Apify-актора фиксированный 1024×768. |
| `--provider <name>` | `apify`, `openai`, `fal`, `replicate`, `dashscope`, `openrouter`. Явный выбор используется ровно один, без резервной цепочки. |
| `--model <id>` | Переопределить модель или Apify-актор на один вызов. |
| `--n <1..4>` | Сколько вариантов запросить. |
| `--project <name>` | Сохранить в `projects/<name>/assets/`. |
| `--out <dir>` | Переопределить папку вывода. |
| `--config <file>` | Путь к `imagegen.json`. |
| `--dry-run` | Показать цепочку провайдеров и готовность ключей, не обращаясь к сети. |
| `--json` | Машиночитаемый вывод. |

Примеры:

```bash
imagegen "рыжий кот" --provider fal --aspect 4:3
imagegen "рыжий кот" --provider openai --model black-forest-labs/flux.2-pro
imagegen status --json
imagegen "рыжий кот" --dry-run
```

`--json` при генерации возвращает:

```json
{
  "ok": true,
  "provider": "apify",
  "files": [
    { "path": ".../out/2026-01-01T10-00-00-рыжий-кот.png", "bytes": 123456, "url": "...", "ext": "png", "provider": "apify" }
  ]
}
```

## Ключи и конфиг

Ключ каждого провайдера берётся в таком порядке: переменная окружения →
`keys.<provider>` в конфиге → `key` в конфиге (если это провайдер по умолчанию).
Для Apify дополнительно поддерживается старый файл
`~/.dsh/apify_token.txt` из imagegen-mcp.

| Провайдер | Переменная окружения | Модель по умолчанию |
|---|---|---|
| `apify` | `APIFY_TOKEN` | `jindrich.bar/qwen-image-2512` |
| `openai` | `OPENAI_API_KEY` | `black-forest-labs/flux.2-pro` |
| `fal` | `FAL_KEY` | `fal-ai/qwen-image` |
| `replicate` | `REPLICATE_API_TOKEN` | `qwen/qwen-image` |
| `dashscope` | `DASHSCOPE_API_KEY` | `qwen-image` |
| `openrouter` | `OPENROUTER_API_KEY` | `qwen/qwen-image-2512` |

Конфиг ищется в порядке: путь из `IMAGEGEN_CONFIG` или `--config`,
`./imagegen.json`, `~/.imagegen.json`, `~/.config/imagegen/config.json`,
`~/.dsh/imagegen.json` (совместимость с imagegen-mcp). Окружение важнее файла.
Файл `imagegen.json` в репозитории не хранится — он в `.gitignore`.

Пример (полный шаблон — в
[imagegen.example.json](imagegen.example.json)):

```json
{
  "provider": "apify",
  "order": ["apify", "openai", "fal"],
  "models": {
    "apify": "jindrich.bar/qwen-image-2512",
    "openai": "black-forest-labs/flux.2-pro",
    "fal": "fal-ai/qwen-image"
  },
  "baseUrl": "https://api.proxyapi.ru",
  "keys": {
    "openai": "ВАШ_КЛЮЧ",
    "fal": "ВАШ_КЛЮЧ"
  }
}
```

`order` — резервная цепочка: если провайдер недоступен (кончился баланс,
лимит, нет ключа), CLI пробует следующий и сообщает, чем закончились попытки.
Явный `--provider` цепочку не подменяет.

`baseUrl` для `openai` можно задавать как `https://api.proxyapi.ru`, так и
`https://polza.ai/api/v1` — `/v1` добавится при необходимости. Адрес для
DashScope переопределяется `DASHSCOPE_BASE`.

## Переменные окружения

| Переменная | Назначение |
|---|---|
| `IMAGEGEN_PROVIDER` | Провайдер по умолчанию. |
| `IMAGEGEN_ORDER` | Цепочка через запятую, например `apify,openai,fal`. |
| `IMAGEGEN_MODEL` | Модель для всех провайдеров (обычно лучше `--model`). |
| `IMAGEGEN_BASE_URL` | Базовый URL OpenAI-совместимого шлюза. |
| `IMAGEGEN_OUT` | Папка вывода (по умолчанию `./out`). |
| `IMAGEGEN_PROJECTS` | Папка проектов (по умолчанию `./projects`). |
| `IMAGEGEN_CONFIG` | Путь к конфигу. |

Ключи и токены не печатаются в `status`, `--json` и сообщениях об ошибках.

## Отличия от imagegen-mcp

Этот репозиторий — самостоятельный CLI. В нём нет MCP-транспорта, stdio JSON-RPC
и инструментов `mcp__imagegen__*`: те же провайдеры, цепочка резервных
провайдеров, форматы вывода и проектная раскладка перенесены в обычные команды
`imagegen`, которые удобно вызывать из терминала, cron и любых агентов.

## Разработка

```bash
npm test
```

Тесты поднимают локальный mock OpenAI-совместимого шлюза и проверяют генерацию,
резервную цепочку, сохранение в проект, защиту секретов и `--dry-run`;
реальные провайдеры не вызываются.

## Лицензия

[MIT](LICENSE)
