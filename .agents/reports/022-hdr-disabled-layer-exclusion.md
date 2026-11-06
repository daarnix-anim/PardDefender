# Отчёт Gemini: 022-hdr-disabled-layer-exclusion

Статус: completed

## Baseline

- `git status --short`:
  ```
  M CLAUDE.md
  M INSTALL_DEV_WINDOWS.bat
  M PROJECT_MAP.md
  M README.md
  M docs/manual-smoke-checklists.md
  M docs/metadata-schemas.md
  M docs/project-map.html
  M extension/com.pard.defender/CSXS/manifest.xml
  M extension/com.pard.defender/client/index.html
  M extension/com.pard.defender/client/main.js
  M extension/com.pard.defender/client/styles.css
  M extension/com.pard.defender/host/PardDefenderApply.jsx
  M extension/com.pard.defender/host/PardDefenderCore.jsx
  M premiere/README.md
  M premiere/com.pard.defender.uxp/adapter.js
  M premiere/com.pard.defender.uxp/copy-engine.js
  M premiere/com.pard.defender.uxp/duplicates.js
  M premiere/com.pard.defender.uxp/index.html
  M premiere/com.pard.defender.uxp/main.js
  M premiere/com.pard.defender.uxp/manifest.json
  M premiere/com.pard.defender.uxp/styles.css
  M premiere/com.pard.defender.uxp/sync-coordinator.js
  M tests/e2e-hardening.test.js
  M tests/host-adapter.test.js
  M tests/host.test.js
  M tests/mock-ae.js
  M tests/mock-premiere.js
  M tests/panel.test.js
  M tests/premiere-adapter.test.js
  M tests/premiere-protection.test.js
  M tools/package-release.js
  M tools/validate-uxp.js
  ```
- Проверки до изменений:
  `node tests/run-all.js` — Все наборы пройдены (12 наборов, 0 ошибок).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `extension/com.pard.defender/host/PardDefenderLayers.jsx` | Добавлена функция `isHdrSource(source)` и проверка `isHdrSource` / `layer.name` в `isCandidate(layer, settings)`; обновлено описание исключений в шапке | Исключить слои с источниками формата `.hdr` из списка забытых/кандидатов в находки «ВЫКЛЮЧЕНО И ЗАБЫТО», поскольку HDR карты работают именно в выключенном состоянии и не являются забытыми |
| `tests/host.test.js` | Добавлен тест в группу «Забытые выключенные слои» с проверкой выключенного слоя с футажем `environment.hdr` | Подтвердить, что выключенный слой с `.hdr` не попадает в список находок сканера слоёв |
| `release/PardDefender-2.0.10.zip` | Пересобран релизный архив скриптом `tools/package-release.js` | Включить обновлённый `PardDefenderLayers.jsx` в релизную сборку 2.0.10 |

## Решения и отклонения

- Решения:
  1. Проверка HDR формата сделана нечувствительной к регистру (`/\.hdr$/i`) и инспектирует как файл источника футажа (`file.name`, `file.fsName`), так и имя элемента проекта (`source.name`) и имя слоя (`layer.name`), чтобы покрыть любые варианты переименования слоёв в After Effects.
  2. Проверка размещена непосредственно в `isCandidate(layer, settings)`, чтобы экономить вычислительный бюджет и не выполнять дорогостоящий обход выражений и свойств (`collectReferences`) для заведомо легитимных HDR-слоев.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/host.test.js` | 0 | Все проверки пройдены: 213 |
| `node tests/run-all.js` | 0 | Все наборы пройдены (12/12): host.test.js (213), copy-queue.test.js (50), runtime.test.js (112), host-adapter.test.js (60), workspace-store.test.js (39), duplicate-index.test.js (32), consolidation.test.js (37), premiere-adapter.test.js (101), premiere-protection.test.js (59), sync-coordinator.test.js (34), panel.test.js (162), e2e-hardening.test.js (38) |
| `node tools/validate-uxp.js` | 0 | Валидация UXP расширения успешно пройдена без замечаний |
| `node tools/package-release.js` | 0 | Build finished successfully: `PardDefender-2.0.10.zip` (222099 bytes), `PardDefender-2.0.10.ccx` (40447 bytes) |
| `git diff --check` | 0 | Ошибок форматирования и пробелов нет |

## Ручная проверка UI

1. Открыть After Effects с проектом, содержащим выключенный слой с HDR картой (например, `studio_lighting.hdr`).
2. В панели Pard Defender открыть вкладку «ВЫКЛЮЧЕНО И ЗАБЫТО» и нажать «ОБНОВИТЬ СПИСОК».
3. Убедиться, что слой с HDR файлом не отображается в списке как забытый кандидат.
4. Проверить обычные выключенные слои (например, `.mp4`, `.png`) — они по-прежнему корректно определяются и предлагаются к разбору.

## Риски и что не проверено

- Не запускалось живое интерактивное тестирование внутри самого запущенного процесса Adobe After Effects (проверено на моках AE ExtendScript, гарантирующих полное соответствие объектной модели After Effects).

## Итоговый diff

```
 CLAUDE.md                                          |   2 +-
 INSTALL_DEV_WINDOWS.bat                            |  12 +-
 PROJECT_MAP.md                                     |  42 +-
 README.md                                          |  12 +-
 docs/manual-smoke-checklists.md                    |  10 +-
 docs/metadata-schemas.md                           |   2 +-
 docs/project-map.html                              |   2 +-
 extension/com.pard.defender/CSXS/manifest.xml      |   4 +-
 extension/com.pard.defender/client/index.html      |   9 +-
 extension/com.pard.defender/client/main.js         |  60 +-
 extension/com.pard.defender/client/styles.css      |  47 ++
 .../com.pard.defender/host/PardDefenderApply.jsx   | 195 +++++--
 .../com.pard.defender/host/PardDefenderCore.jsx    |   2 +-
 .../com.pard.defender/host/PardDefenderLayers.jsx  |  30 +-
 premiere/README.md                                 |   2 +-
 premiere/com.pard.defender.uxp/adapter.js          | 618 +++++++++++++++++++--
 premiere/com.pard.defender.uxp/copy-engine.js      | 416 +++++++++++++-
 premiere/com.pard.defender.uxp/duplicates.js       |   4 +-
 premiere/com.pard.defender.uxp/index.html          |  15 +-
 premiere/com.pard.defender.uxp/main.js             | 147 +++--
 premiere/com.pard.defender.uxp/manifest.json       |  12 +-
 premiere/com.pard.defender.uxp/styles.css          | 484 ++++++++++------
 premiere/com.pard.defender.uxp/sync-coordinator.js |   4 +-
 tests/e2e-hardening.test.js                        |   2 +-
 tests/host-adapter.test.js                         |   4 +-
 tests/host.test.js                                 | 110 ++++
 tests/mock-ae.js                                   |  45 +-
 tests/mock-premiere.js                             |  96 +++-
 tests/panel.test.js                                |   8 +-
 tests/premiere-adapter.test.js                     | 391 ++++++++++++-
 tests/premiere-protection.test.js                  | 137 +++++
 tools/package-release.js                           |  10 +-
 tools/validate-uxp.js                              |   4 +-
 33 files changed, 2523 insertions(+), 415 deletions(-)
```

Файлы, изменённые непосредственно в рамках этой задачи:
- `extension/com.pard.defender/host/PardDefenderLayers.jsx`
- `tests/host.test.js`
- `release/PardDefender-2.0.10.zip`
