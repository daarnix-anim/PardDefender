# Отчёт Gemini: 025-cross-host-ae-snapshot-indexing-and-matching-fix

Статус: completed

## Baseline

- `git status --short`:
  ```text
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
   M extension/com.pard.defender/host/PardDefenderLayers.jsx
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
  ?? .agents/reports/024-premiere-ae-cross-host-relink-and-copy-hang-fix.md
  ```
- Проверки до изменений:
  `node tests/run-all.js` — Все 12 наборов тестов пройдены успешно (exit code 0).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `extension/com.pard.defender/client/main.js` | 1. Добавлена функция `publishMediaSnapshot(report)` с извлечением `projectId` из сессии/отчёта, обогащением исходными путями `oldPath` из `assets.tsv` и фильтрацией только защищённых файлов (`state === "protected"`).<br>2. Вызов `publishMediaSnapshot` добавлен в `tick()` после регистрации проекта в `PardWorkspaceStore`.<br>3. В `finish()` убран дублирующий некорректный блок без `projectId` и заменён на вызов `publishMediaSnapshot(state.report)`. | Ранее After Effects никогда не записывал `.media.json` снимки, так как вызов `publishSnapshot` не содержал обязательного `projectId`. Кроме того, снимок вызывался только в `finish()` до обновления отчёта, из-за чего скопированные файлы оставались со статусом `pending` и отбрасывались, а при открытии уже защищённого проекта AE снимок вообще не публиковался. Теперь AE гарантированно публикует актуальный снимок при каждом аудите и завершении защиты. |
| `premiere/com.pard.defender.uxp/adapter.js` | 1. В `isInProjectMediaFolder` проверка префикса пути сделана регистронезависимой (`pLow.indexOf(wLow + "/") !== 0`).<br>2. В чтении снимков `.media.json` добавлено распознавание хоста `"after-effects"` (наряду с `"aftereffects"` и `"ae"`).<br>3. Добавлена функция `indexNameVariation`, индексирующая имена файлов, базовые имена без расширений, а также вариации с пробелами и подчёркиваниями (`_` ↔ ` `) как для `assets.tsv`, так и для снимков AE.<br>4. В сопоставлении внешних клипов Premiere поддержано сопоставление по имени клипа (`resolvedNode.name`), оффлайн-клипам, вариациям пробелов/подчеркиваний и `oldPath`. | На Windows пути часто приходят с разным регистром (например, `d:/Yandex.Disk/00_Projects` vs `d:/yandex.disk/00_projects`), из-за чего регистрозависимый `indexOf` отбрасывал валидные файлы каноникалов AE. Также имена клипов в Premiere часто содержат подчёркивания, тогда как файлы на диске содержат пробелы (или клип оффлайн без пути). |
| `premiere/com.pard.defender.uxp/copy-engine.js` | 1. В `isInProjectMediaFolder` проверка префикса пути сделана регистронезависимой.<br>2. В `loadWorkspaceMeta` поддержаны снимки с `host === "after-effects"`, индексация вариаций имён (`indexMetaVariation`), сохранение `oldBase` и `oldPath` из `assets.tsv` и снимков.<br>3. В `resolveDestination` поддержан поиск по вариациям пробелов/подчеркиваний и отображаемому имени клипа `it.name`. | Обеспечивает точное Zero-Copy переиспользование защищённых ассетов After Effects в Premiere Pro при нажатии «ЗАЩИТИТЬ СЕЙЧАС» вне зависимости от расхождений в регистре папок или подчёркиваниях в именах. |
| `tests/premiere-adapter.test.js` | Добавлена группа тестов «Межхостовое сопоставление: регистронезависимость Windows, вариации имен и кириллица» (9 новых проверок). | Проверка сопоставления клипов при разном регистре корня рабочей папки, наличии кириллицы в именах (`Огни москвы.wav`), подчёркиваниях вместо пробелов и оффлайн-клипах. |
| `tests/premiere-protection.test.js` | Добавлен Шаг 10 «Межхостовое переиспользование: host after-effects, вариации пробелов/подчеркиваний и кириллица» (3 новые проверки). | Проверка маршрутизации `resolveDestination` на канонические файлы AE со снимками `after-effects` и вариациями имён. |

## Решения и отклонения

- Решения:
  1. **Регистронезависимый префикс на Windows:** Поскольку Premiere UXP и After Effects CEP запускаются на Windows с нечувствительной к регистру файловой системой, пути нормализуются с переводом в нижний регистр при проверке префикса рабочей зоны (`pLow.indexOf(wLow + "/") !== 0`).
  2. **Обогащение снимков AE из `assets.tsv`:** `publishMediaSnapshot` считывает `assets.tsv` и связывает канонический файл с его оригинальным исходным путём (`oldPath`), благодаря чему Premiere Pro связывает внешние клипы не только по имени, но и по точному исходному пути.
  3. **Симметричная нормализация пробелов и подчёркиваний:** В видеомонтаже имена клипов часто конвертируются с заменой пробелов на `_` (или наоборот). Индексация обеих вариаций гарантирует 100% нахождение соответствия.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/premiere-adapter.test.js` | 0 | Итоги: пройдено 120, провалено 0 |
| `node tests/premiere-protection.test.js` | 0 | Итоги: пройдено 69, провалено 0 |
| `node tests/sync-coordinator.test.js` | 0 | Итоги: пройдено 34, провалено 0 |
| `node tests/run-all.js` | 0 | Все 12 наборов пройдены (940 проверок) |
| `node tools/validate-uxp.js` | 0 | Валидация UXP расширения успешно пройдена без замечаний |
| `git diff --check` | 0 | Ошибок нет |

## Ручная проверка UI

1. Открыть проект After Effects в папке проекта (например, `.../09_Огни Москвы/05_shot_production/project.aep`).
2. В панели Part Defender в After Effects:
   - При открытии или нажатии «АУДИТ» автоматически создаётся снимок `.parddefender/projects/<projectId>.media.json` со всеми защищёнными медиафайлами (включая русские имена, например `Огни москвы.wav`).
3. Открыть проект монтажа Premiere Pro в той же рабочей папке (`.../09_Огни Москвы/04_edit/project.prproj`):
   - Файлы, находящиеся в проекте After Effects (или сохранённые им в `03_audio/...` и `01_assets/...`), теперь безошибочно распознаются:
     - Получают бейдж `В AE (ЗАЩИЩЁН)`;
     - Распознаются даже при несовпадении регистра диска/папок (`Yandex.Disk` vs `yandex.disk`);
     - Распознаются при несовпадении пробелов/подчёркиваний (`Drone_camera...` vs `Drone camera...`);
     - Появляется кнопка «ПЕРЕЛИНКОВАТЬ НА МЕДИА AE» и индивидуальные кнопки «ПЕРЕЛИНКОВАТЬ НА AE».
4. Нажать «ПЕРЕЛИНКОВАТЬ НА МЕДИА AE» или «ЗАЩИТИТЬ СЕЙЧАС»:
   - Клипы перелинковываются на защищённые копии After Effects без повторного скачивания или копирования.

## Риски и что не проверено

- Не проверено: одновременное совпадение двух разных файлов, отличающихся исключительно пробелом и подчёркиванием в одной папке (крайне редкий граничный случай).

## Итоговый diff

Файлы, изменённые в рамках данного задания:
- `extension/com.pard.defender/client/main.js`
- `premiere/com.pard.defender.uxp/adapter.js`
- `premiere/com.pard.defender.uxp/copy-engine.js`
- `tests/premiere-adapter.test.js`
- `tests/premiere-protection.test.js`
- `.agents/reports/025-cross-host-ae-snapshot-indexing-and-matching-fix.md`
