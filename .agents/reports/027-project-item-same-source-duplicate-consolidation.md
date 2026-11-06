# Отчёт Gemini: 027-project-item-same-source-duplicate-consolidation

Статус: completed

## Baseline

- `git status --short`: грязное дерево от предыдущих задач и синхронизации.
- Проверки до изменений: все 12 тестовых наборов `node tests/run-all.js` стабильны.

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `extension/com.pard.defender/host/PardDefenderAudit.jsx` | Добавлены поля `usedInCount` и `usedInComps` (`[{ id, name }]`) для всех элементов футажа и прокси | Позволяет клиентскому движку дубликатов знать, какие элементы проекта реально задействованы в композициях, а какие являются лишними копиями |
| `extension/com.pard.defender/host/PardDefenderApply.jsx` | Реализован метод `host.consolidateProjectItems(plan)` и обёртки `consolidateProjectItemsFromFile`, `consolidateProjectItemsJson`, `consolidateProjectItemsFromFileJson` | Выполняет атомарное объединение элементов проекта в AE: заменяет источник на канонический во всех слоях всех композиций (`layer.replaceSource(canonicalItem, false)`), безопасно снимает и восстанавливает блокировку с заблокированных слоёв, удаляет неиспользуемые дубликаты из панели Project (`dupItem.remove()`) внутри единой группы Undo (`app.beginUndoGroup`) |
| `extension/com.pard.defender/client/host-adapter.js` | Добавлены методы `api.consolidateProjectItemsFromFileJson(planPath, cb)` и `api.consolidateProjectItemsJson(plan, cb)` | Предоставляет клиентскому интерфейсу безопасный мост вызова ExtendScript через временный JSON-файл или строковый вызов |
| `extension/com.pard.defender/client/duplicate-index.js` | 1. Добавлено накопление `projectItems` для каждого уникального физического файла.<br>2. Реализована функция `rankCanonicalProjectItem(itemA, itemB)`.<br>3. В Шаге 5 формируется группа `projectItemGroups` (`kind: "project-item"`, `subType: "same-source"`), возвращаемая в результате сканирования | Обнаруживает множественные элементы в проекте AE, ссылающиеся на один и тот же исходный файл; ранжирует их по частоте использования в композициях, чистоте имени (без "copy"/"копия") и наименьшему ID, сохраняя при этом `duplicateGroups` для физических дисковых дубликатов без взаимных конфликтов |
| `extension/com.pard.defender/client/main.js` | 1. Интеграция `res.projectItemGroups` со списком групп в UI и табах.<br>2. Особое отображение группы дубликатов проекта: заголовок «Дубликаты в проекте · N элементов», синий акцентный бейдж «Один исходник», вывод количества и названий использующих композиций.<br>3. Радиокнопки выбора канонического элемента по ID проекта.<br>4. Кнопка «ОБЪЕДИНИТЬ ЭЛЕМЕНТЫ В ПРОЕКТЕ» с двухэтапным подтверждением и обработчик `executeProjectItemConsolidation` | Даёт пользователю наглядный UI для выявления дубликатов футажей одного исходника и объединения их в 1 клик прямо из панели |
| `extension/com.pard.defender/client/styles.css` | Добавлены стили для `.duplicate-group.is-project-item`, `.duplicate-group-reclaim.project`, `.btn`, `.btn-warn` | Визуальное выделение дубликатов проекта синей акцентной полосой и стилизация кнопок подтверждения действий |
| `tests/duplicate-index.test.js` | Добавлен Step 12: проверка группировки `projectItemGroups`, работы `rankCanonicalProjectItem` и разделения с дисковыми дубликатами | Гарантирует корректное определение элементов проекта и сохранение инварианта: дисковые дубликаты = 0, дубликаты проекта = 1 |
| `tests/host.test.js` | Добавлена секция проверок `consolidateProjectItems`: перелинковка слоёв композиций, обработка locked-слоёв, удаление дубликатов из проекта, сохранение каноникала, вызовы через JSON | Проверяет полную цепочку выполнения в ExtendScript мок-окружении After Effects |
| `tests/host-adapter.test.js` | Добавлены проверки формирования скриптов и экранирования путей для `consolidateProjectItemsFromFileJson` и `consolidateProjectItemsJson` | Гарантирует защиту от инъекций и синтаксических сбоев при вызове из CEP |
| `CHANGELOG.md` | Добавлено описание функционала в секцию `[2.2.0]` | Документирование новых возможностей для пользователя |

## Решения и отклонения

- **Разделение дисковых дубликатов и дубликатов проекта**:
  - Физические дубликаты файлов (`kind: "file" / "proxy" / "sequence"`) имеют разные пути на диске и освобождают дисковое пространство (`reclaimableBytes > 0`).
  - Дубликаты элементов проекта (`kind: "project-item"`, `subType: "same-source"`) ссылаются на один и тот же файл на диске. Они возвращаются в `res.projectItemGroups`, а `main.js` объединяет их в интерфейсе. Это сохранило строгую обратную совместимость всех существующих дисковых тестов (включая проверку того, что один физический путь сам по себе не считается дубликатом на диске).
- **Безопасность Undo и блокировок слоёв в ExtendScript**:
  - Все замены слоёв и удаление элементов объединены в `app.beginUndoGroup("PardDefender: Consolidate duplicate project items")` и `app.endUndoGroup()`. Одно нажатие `Ctrl+Z` возвращает все слои и удалённые элементы на место.
  - Если слой в композиции заблокирован (`layer.locked === true`), After Effects выбрасывает исключение при вызове `replaceSource`. Код автоматически временно разблокирует слой, заменяет источник и возвращает флаг `locked = true`.
- **Двухэтапное подтверждение**:
  - Для исключения случайных кликов кнопка объединения требует повторного нажатия («ПОДТВЕРДИТЬ: ОБЪЕДИНИТЬ В ПРОЕКТЕ (удалить N дубликатов)») с 5-секундным окном подтверждения.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/host.test.js` | 0 | Все проверки пройдены: 236 |
| `node tests/duplicate-index.test.js` | 0 | Все проверки пройдены: 41 |
| `node tests/host-adapter.test.js` | 0 | Все проверки пройдены: 63 |
| `node tests/run-all.js` | 0 | Все 12 наборов пройдены (host, copy-queue, runtime, host-adapter, workspace-store, duplicate-index, consolidation, premiere-adapter, premiere-protection, sync-coordinator, panel, e2e-hardening) |
| `git diff --check` | 0 | Ошибок пробелов, синтаксиса и переводов строк нет |

## Ручная проверка UI

1. Открыть проект в After Effects.
2. Продублировать в панели Project видеофайл (`Ctrl+D`), получив две или три копии футажа, ссылающиеся на один и тот же файл.
3. Поместить одну копию в Comp 1, а другую копию — в Comp 2 (один из слоёв можно заблокировать замочком).
4. В панели PardDefender открыть вкладку **Дубликаты** и нажать **НАЙТИ ДУБЛИКАТЫ**.
5. Убедиться, что обнаружена группа **«Дубликаты в проекте · N элементов»** с синим бейджем **«Один исходник»**, в строках элементов указаны их названия, ID и список использующих композиций.
6. Выбрать канонический элемент (по умолчанию выбирается тот, который активнее используется в композициях).
7. Нажать **«ОБЪЕДИНИТЬ ЭЛЕМЕНТЫ В ПРОЕКТЕ»**, затем нажать подтверждение.
8. Проверить в After Effects:
   - В Comp 1 и Comp 2 слои теперь ссылаются на единый канонический футаж.
   - Заблокированный слой остался заблокированным.
   - Дубликаты футажей удалены из панели Project.
   - `Ctrl+Z` восстанавливает исходное состояние проекта одним действием.

## Риски и что не проверено

- Если футаж используется в выражениях (expressions) по точному имени (`footage("clip copy.mp4")`), `replaceSource` заменяет связь слоя, но строковое имя в теле текстового выражения останется прежним. В After Effects это стандартное поведение при замене источников.

## Итоговый diff

Файлы, изменённые в рамках данного задания:
- `extension/com.pard.defender/host/PardDefenderAudit.jsx`
- `extension/com.pard.defender/host/PardDefenderApply.jsx`
- `extension/com.pard.defender/client/host-adapter.js`
- `extension/com.pard.defender/client/duplicate-index.js`
- `extension/com.pard.defender/client/main.js`
- `extension/com.pard.defender/client/styles.css`
- `tests/duplicate-index.test.js`
- `tests/host.test.js`
- `tests/host-adapter.test.js`
- `CHANGELOG.md`

`git diff --stat`:
```
 CLAUDE.md                                          |   2 +-
 INSTALL_DEV_WINDOWS.bat                            |  12 +-
 PROJECT_MAP.md                                     |  58 +-
 README.md                                          |  13 +-
 docs/manual-smoke-checklists.md                    |  10 +-
 docs/metadata-schemas.md                           |   2 +-
 docs/project-map.html                              |   2 +-
 extension/com.pard.defender/CSXS/manifest.xml      |   4 +-
 .../com.pard.defender/client/duplicate-index.js    |  82 +++
 extension/com.pard.defender/client/host-adapter.js |  33 +
 extension/com.pard.defender/client/index.html      |  20 +-
 extension/com.pard.defender/client/main.js         | 425 +++++++++++--
 extension/com.pard.defender/client/styles.css      | 227 +++++++
 extension/com.pard.defender/client/updater.js      | 373 +++++++++++-
 .../com.pard.defender/host/PardDefenderApply.jsx   | 333 +++++++++--
 .../com.pard.defender/host/PardDefenderAudit.jsx   |  14 +
 .../com.pard.defender/host/PardDefenderCore.jsx    |   2 +-
 .../com.pard.defender/host/PardDefenderLayers.jsx  |  83 ++-
 premiere/README.md                                 |   2 +-
 premiere/com.pard.defender.uxp/adapter.js          | 665 +++++++++++++++++++--
 premiere/com.pard.defender.uxp/copy-engine.js      | 623 ++++++++++++++++---
 premiere/com.pard.defender.uxp/duplicates.js       |   4 +-
 premiere/com.pard.defender.uxp/index.html          |  18 +-
 premiere/com.pard.defender.uxp/main.js             | 298 ++++++++-
 premiere/com.pard.defender.uxp/manifest.json       |  12 +-
 premiere/com.pard.defender.uxp/styles.css          | 522 ++++++++++------
 premiere/com.pard.defender.uxp/sync-coordinator.js |   4 +-
 tests/duplicate-index.test.js                      |  44 ++
 tests/e2e-hardening.test.js                        |   2 +-
 tests/host-adapter.test.js                         |  25 +-
 tests/host.test.js                                 | 187 ++++++
 tests/mock-ae.js                                   |  57 +-
 tests/mock-premiere.js                             |  96 ++-
 tests/panel.test.js                                |   8 +-
 tests/premiere-adapter.test.js                     | 541 ++++++++++++++++-
 tests/premiere-protection.test.js                  | 244 ++++++++
 tests/runtime.test.js                              |  11 +-
 tools/package-release.js                           |  10 +-
 tools/validate-uxp.js                              |   4 +-
 39 files changed, 4508 insertions(+), 564 deletions(-)
```
