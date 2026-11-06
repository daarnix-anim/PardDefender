# Отчёт Gemini: 016-move-duplicates-button-release-2.0.6

Статус: completed

## Baseline

- На момент старта:
  - Релиз `2.0.5` с быстрым обнаружением сохранения, прогресс-баром и кнопкой ручной проверки сохранения.
  - Проблема владельца: кнопка «НАЙТИ ДУБЛИКАТЫ» находилась внутри скрытой по умолчанию вкладки «ДУБЛИКАТЫ» и в настройках, что требовало лишних кликов.
  - Требование владельца: перенести кнопку «НАЙТИ ДУБЛИКАТЫ» под кнопку «РАЗЛОЖИТЬ СЕЙЧАС» (в постоянную верхнюю зону панели), каждую новую проверку и правку индексировать новой версией (`2.0.6`).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `extension/com.pard.defender/client/index.html` | 1. Кнопка `#duplicates-scan` («НАЙТИ ДУБЛИКАТЫ») перенесена из скрытой вкладки `#pane-duplicates` в постоянную верхнюю часть интерфейса непосредственно под кнопку `#run-now` («РАЗЛОЖИТЬ СЕЙЧАС»).<br>2. Заголовок версии обновлён до `v2.0.6`. | Постоянная доступность двух ключевых действий проекта (раскладка и поиск дубликатов) на любой вкладке панели. |
| `extension/com.pard.defender/client/main.js` | 1. Обработчик `el.duplicatesScan.onclick` обновлён: при клике автоматически переключает активную вкладку на `duplicates` (`showTab("duplicates")`) и запускает `scanDuplicates()`.<br>2. Версия в стейте обновлена до `2.0.6`. | Пользователь сразу видит прогресс сканирования, список дубликатов и элементы консолидации. |
| `extension/com.pard.defender/host/PardDefenderCore.jsx` | `host.version` обновлён до `2.0.6` (строгий ASCII <= 127). | Идентификация релиза 2.0.6 в ExtendScript. |
| `extension/com.pard.defender/CSXS/manifest.xml` | `ExtensionBundleVersion` и версия расширения обновлены до `2.0.6`. | Манифест CEP After Effects. |
| `premiere/com.pard.defender.uxp/manifest.json` | `version` обновлена до `2.0.6`. | Манифест UXP Premiere Pro. |
| `tools/validate-uxp.js`, `tools/package-release.js` | Ожидаемая и релизная версия обновлены до `2.0.6`. | Валидация пакета UXP и сборка релизов. |
| `tests/host-adapter.test.js`, `tests/e2e-hardening.test.js` | Версия обновлена до `2.0.6`. | Соответствие тестов новому релизу. |
| `INSTALL_DEV_WINDOWS.bat`, `README.md`, `CLAUDE.md`, `premiere/README.md`, `docs/*` | Актуализированы версии, ссылки на пакеты релиза и документация. | Полная согласованность проекта. |

## Решения и отклонения

- **Решения:**
  1. *Расположение кнопки:* Кнопка `<button class="primary" id="duplicates-scan" disabled>НАЙТИ ДУБЛИКАТЫ</button>` размещена сразу под `#run-now` перед индикатором `#busy` и панелью вкладок `#tabs`. Благодаря этому обе основные операции (раскладка проекта и поиск дубликатов) находятся рядом в верхней части панели и видны независимо от переключения вкладок.
  2. *Поведение по клику:* Клик по `#duplicates-scan` вызывает `showTab("duplicates")` и `scanDuplicates()`. Если пользователь находился на главной вкладке, панель немедленно открывает вкладку «ДУБЛИКАТЫ», отображая анимированный прогресс и результаты.
  3. *Синхронизация состояния:* Кнопка использует существующую логику `renderDuplicates()`: блокируется, когда проект не сохранён или идёт аудит/сканирование, и меняет текст на «ОБНОВИТЬ ДУБЛИКАТЫ», если состав файлов в проекте изменился.
- **Отклонения от задания:** нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tools/validate-uxp.js` | 0 | Валидация UXP расширения успешно пройдена без замечаний (Version === 2.0.6) |
| `node tests/run-all.js` | 0 | Все 12 наборов пройдены (724+ проверок, 0 провалов) |
| `node -e "..."` (ASCII check JSX) | 0 | Все JSX файлы в `extension/com.pard.defender/host` строго ASCII (<= 127) |
| `node tools/package-release.js` | 0 | Собраны `release/PardDefender-2.0.6.zip` (212 317 байт) и `release/PardDefender-2.0.6.ccx` (30 956 байт) |
| `node tools/build-map.js` | 0 | Карта проекта собрана: 59 файлов, 144 связей (`PROJECT_MAP.md`, `docs/project-map.html`) |
| `git diff --check` | 0 | Нет конфликтов слияния и пробельных ошибок |

## Ручная проверка UI

1. Открыть After Effects с сохранённым проектом.
2. Открыть панель PardDefender (`Окно` -> `Расширения` -> `PardDefender`):
   - Под кнопкой «РАЗЛОЖИТЬ СЕЙЧАС» отображается кнопка «НАЙТИ ДУБЛИКАТЫ».
   - Кнопка активна, оформлена в едином стиле `.primary` с отступом `gap: 8px`.
3. Нажать «НАЙТИ ДУБЛИКАТЫ»:
   - Панель автоматически переключается на вкладку «ДУБЛИКАТЫ».
   - Запускается побайтовое хеширование файлов, отображается прогресс и статистика.
   - По завершении выводятся найденные группы дубликатов (если они есть) либо сообщение «Точных дубликатов не обнаружено».
4. При изменении проекта текст кнопки меняется на «ОБНОВИТЬ ДУБЛИКАТЫ».

## Итоговый diff

```
 CLAUDE.md                                          |   2 +-
 INSTALL_DEV_WINDOWS.bat                            |   4 +-
 PROJECT_MAP.md                                     |  18 +-
 README.md                                          |  12 +-
 docs/manual-smoke-checklists.md                    |   8 +-
 docs/metadata-schemas.md                           |   2 +-
 docs/project-map.html                              |   2 +-
 extension/com.pard.defender/CSXS/manifest.xml      |   4 +-
 extension/com.pard.defender/client/index.html      |   9 +-
 extension/com.pard.defender/client/main.js         |  60 ++++++-
 extension/com.pard.defender/client/styles.css      |  47 +++++
 .../com.pard.defender/host/PardDefenderApply.jsx   | 195 +++++++++++++++++----
 .../com.pard.defender/host/PardDefenderCore.jsx    |   2 +-
 premiere/README.md                                 |   2 +-
 premiere/com.pard.defender.uxp/manifest.json       |   2 +-
 tests/e2e-hardening.test.js                        |   2 +-
 tests/host-adapter.test.js                         |   4 +-
 tests/host.test.js                                 | 105 +++++++++++
 tests/mock-ae.js                                   |  45 +++--
 tests/panel.test.js                                |   8 +-
 tools/package-release.js                           |   2 +-
 tools/validate-uxp.js                              |   4 +-
 22 files changed, 439 insertions(+), 100 deletions(-)
```

## Артефакты релиза

- `release/PardDefender-2.0.6.zip` (212 317 байт) — All-in-one архив для CEP и UXP.
- `release/PardDefender-2.0.6.ccx` (30 956 байт) — UXP-пакет для Premiere Pro 25.6+.
