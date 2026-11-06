# Отчёт Gemini: 040-premiere-audio-priority-and-relink-reuse

Статус: completed

## Baseline

- `git status --short`:
  ```
   M .agents/AGENTS.md
   M CLAUDE.md
   M INSTALL_DEV_WINDOWS.bat
   M PROJECT_MAP.md
   M README.md
   M docs/manual-smoke-checklists.md
   M docs/metadata-schemas.md
   M docs/project-map.html
   M extension/com.pard.defender/CSXS/manifest.xml
   M extension/com.pard.defender/client/duplicate-index.js
   M extension/com.pard.defender/client/host-adapter.js
   M extension/com.pard.defender/client/index.html
   M extension/com.pard.defender/client/main.js
   M extension/com.pard.defender/client/styles.css
   M extension/com.pard.defender/client/updater.js
   M extension/com.pard.defender/host/PardDefenderApply.jsx
   M extension/com.pard.defender/host/PardDefenderAudit.jsx
   M extension/com.pard.defender/host/PardDefenderCore.jsx
   M extension/com.pard.defender/host/PardDefenderLayers.jsx
   M extension/com.pard.defender/host/PardDefenderPlan.jsx
   M premiere/README.md
   M premiere/com.pard.defender.uxp/adapter.js
   M premiere/com.pard.defender.uxp/copy-engine.js
   M premiere/com.pard.defender.uxp/duplicates.js
   M premiere/com.pard.defender.uxp/index.html
   M premiere/com.pard.defender.uxp/main.js
   M premiere/com.pard.defender.uxp/manifest.json
   M premiere/com.pard.defender.uxp/styles.css
   M premiere/com.pard.defender.uxp/sync-coordinator.js
   M tests/duplicate-index.test.js
   M tests/e2e-hardening.test.js
   M tests/host-adapter.test.js
   M tests/host.test.js
   M tests/mock-ae.js
   M tests/mock-premiere.js
   M tests/panel.test.js
   M tests/premiere-adapter.test.js
   M tests/premiere-protection.test.js
   M tests/runtime.test.js
   M tools/package-release.js
   M tools/validate-uxp.js
  ```
- Проверки до изменений:
  - `node tests/run-all.js`: все 12 наборов пройдены (0 ошибок).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `premiere/com.pard.defender.uxp/main.js` | 1) Устранён дублирующий слушатель `addEventListener("click")` на кнопках `btnProtect` и `btnReloadUi` и добавлен мьютекс `state.protecting`.<br>2) Реализована функция `publishMediaSnapshot(report)` и вызвана при завершении рендера, защиты и перелинковки. | Предотвращение параллельного запуска защиты файлов при одном клике (вызывавшего `no such file or directory` из-за блокировки файла другим потоком) и публикация снимка медиа (`.media.json`) для After Effects. |
| `premiere/com.pard.defender.uxp/sync-coordinator.js` | Экспорт `PardSyncCoordinator` в `window` и `globalThis`. | Доступность координатора синхронизации во всех контекстах UXP. |
| `extension/com.pard.defender/host/PardDefenderAudit.jsx` | 1) Расширены регулярные выражения `audioRouteKey` (с ASCII unicode escape последовательностями для кириллицы) под голос (`ElevenLabs`, `диктор`, `голос` и др.).<br>2) Добавлена функция `isAudioLocation`.<br>3) Файлы в папках `03_audio/`, `sound/`, `audio/` никогда не отмечаются как `misplaced`.<br>4) При аудите внешнего аудио выполняется сверка с кандидатами на диске в `03_audio/voice`, `music`, `sfx`, `sound/...`. | Авторитет Premiere над аудио: правильная классификация файлов диктора и предотвращение ошибочного перемещения аудиофайлов проекта. |
| `extension/com.pard.defender/client/main.js` | 1) Реализована функция `enrichAudioWithPremiereLinks(report)`.<br>2) Индексируются снимки Premiere (`.media.json`), `assets.tsv` и папки проекта на диске.<br>3) Для внешнего аудио при совпадении с Premiere назначается `destPath = premPath`, `allowReuse = true`, `premiereCanonicalPath`.<br>4) В `buildCopyTasks` аудио перенаправляется на ссылку Premiere с флагом `allowReuse: true` (Zero-Copy перелинковка без повторного копирования).<br>5) В `renderQueue` отображается статус `Premiere (перелинковка)`. | Реализация требования: Premiere является приоритетным по аудио. AE сверяется с проектом, перелинковывается на ссылку Premiere без дубликатов, а при отсутствии — копирует к себе. |
| `tests/host.test.js` | Добавлена группа тестов «Приоритет аудио Premiere: классификация, кандидаты на диске и не-misplaced в audio». | Проверка маршрутизации ElevenLabs, сопоставления кандидатов на диске и правила не-misplaced для аудио. |
| `tests/panel.test.js` | Добавлена группа тестов «Приоритет аудио Premiere: сопоставление в AE, Zero-Copy переиспользование и очередь». | Проверка распознавания аудио из снимков Premiere, `assets.tsv`, кандидатов на диске, создания очереди задач без дублирования файлов. |

## Решения и отклонения

- Решения:
  1. Premiere признан главным источником истины для аудиофайлов. При обнаружении аудиофайла в After Effects проверяется его присутствие в папках проекта (`03_audio/...`, `sound/...`). Если он уже там — статус `protected`, и он не считается `misplaced` независимо от длительности.
  2. Если аудиофайл в After Effects внешний, система сверяется с Adobe Premiere по трём уровням:
     - снимки медиа Premiere (`.parddefender/projects/*.media.json`);
     - журнал защищённых медиафайлов (`.parddefender/assets.tsv`);
     - папки аудиопроекта на диске (`03_audio/voice`, `music`, `sfx`, `sound/...`).
  3. При нахождении связи с Premiere в After Effects не создаётся повторная копия и не создаются дубликаты вида `file (2).wav`: задача защиты получает `allowReuse: true` и целевой путь Premiere, перелинковывая футаж After Effects напрямую на файл Premiere.
  4. Если Premiere ещё не копировал и не линковал данный аудиофайл, After Effects копирует его в свою структуру папок проекта (`03_audio/...`) в штатном режиме.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/host.test.js` | 0 | Все проверки пройдены: 264 |
| `node tests/panel.test.js` | 0 | Все проверки пройдены: 225 |
| `node tests/run-all.js` | 0 | Все 12 наборов пройдены (0 ошибок) |
| `git diff --check` | 0 | Ошибок форматирования и пустых строк в EOF нет |
| `node tools/deploy-local.js` | 0 | CEP и Premiere UXP успешно обновлены в целевых директориях |

## Ручная проверка UI

1. **Adobe Premiere Pro:**
   - Импортировать файл диктора (например, `ElevenLabs_...wav`) из внешней папки.
   - Нажать кнопку «ЗАЩИТИТЬ ВНЕШНИЕ».
   - Убедиться, что файл скопирован в `03_audio/voice/ElevenLabs_...wav` и успешно перелинкован. Ошибка `no such file or directory` больше не появляется, статус зелёный: «Защита завершена: скопировано 1, перелинковано 1».
2. **Adobe After Effects:**
   - Открыть проект в той же рабочей директории и импортировать тот же внешний файл диктора `ElevenLabs_...wav`.
   - В панели PardDefender во вкладке очереди элемент отображается с меткой `Premiere (перелинковка)` и тултипом с указанием пути файла Premiere.
   - Нажать «ЗАЩИТИТЬ» (или дождаться автоматической защиты).
   - Убедиться, что After Effects перелинковался напрямую на `03_audio/voice/ElevenLabs_...wav` без создания дубликата `ElevenLabs_... (2).wav`.
   - В панели статус становится защищённым («Внутренний»), файл не помечается как `misplaced`.

## Риски и что не проверено

- Ситуация, когда Premiere скопировал аудиофайл, но After Effects открыт на машине, где у пользователя нет прав на чтение папки проекта (стандартная обработка через `SOURCE_UNREADABLE`).
- В живом After Effects ручная проверка в GUI зависит от фактического запуска пользователем установленного расширения CEP.

## Итоговый diff

Файлы, изменённые в рамках данного задания:
- `premiere/com.pard.defender.uxp/main.js`
- `premiere/com.pard.defender.uxp/sync-coordinator.js`
- `extension/com.pard.defender/host/PardDefenderAudit.jsx`
- `extension/com.pard.defender/client/main.js`
- `tests/host.test.js`
- `tests/panel.test.js`
- `.agents/reports/040-premiere-audio-priority-and-relink-reuse.md`

`git diff --stat`:
```
 .agents/reports/040-premiere-audio-priority-and-relink-reuse.md | 115 +++++
 extension/com.pard.defender/client/main.js                      | 195 +++++++-
 extension/com.pard.defender/host/PardDefenderAudit.jsx          |  43 +-
 premiere/com.pard.defender.uxp/main.js                          |  48 ++
 premiere/com.pard.defender.uxp/sync-coordinator.js              |   6 +
 tests/host.test.js                                              |  41 ++
 tests/panel.test.js                                             | 154 ++++++
```
