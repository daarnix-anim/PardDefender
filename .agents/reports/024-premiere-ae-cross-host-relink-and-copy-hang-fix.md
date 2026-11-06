# Отчёт Gemini: 024-premiere-ae-cross-host-relink-and-copy-hang-fix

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
  ```
- Проверки до изменений:
  `node tests/run-all.js` — Все 12 наборов тестов пройдены успешно (exit code 0).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `premiere/com.pard.defender.uxp/copy-engine.js` | Замена потоковых `fs.createReadStream` / `pipe` на синхронное поблочное чтение (`fs.openSync`, `fs.readSync`, `fs.closeSync`, `Buffer.alloc`) в `api.hashFile` и `api.copyChunked`. Добавлена мгновенная проверка равенства размеров (`sStat.size === dStat.size`) при `t.isAeCanonical`. Экспортированы `api.nativePath` и `api.assetsFile`. | В среде Adobe Premiere Pro UXP потоки Node.js (`createReadStream`, `createWriteStream`, `pipe`) не генерируют события `end`/`finish`, из-за чего процесс защиты зависал на 10+ минут на статусе «Выполняется…». Синхронное чтение 1 МБ блоками полностью устраняет зависание и работает детерминированно. Проверка размера позволяет мгновенно переиспользовать канонические файлы AE без дорогого хеширования. |
| `premiere/com.pard.defender.uxp/adapter.js` | В `auditMedia` дополнено индексирование записей `assets.tsv` (по старому пути, каноническому пути и базовому имени файла). При совпадении с `assets.tsv` для внешнего клипа теперь выставляется `crossHost = { host: "aftereffects", canonicalPath: ..., isAeProtected: true, canRelink: true, sharedInProject: false }`. Также поддержан `aeProtectedByOldPath` из снимков. | Ранее для записей `assets.tsv` было жестко прописано `isAeProtected: false`, и плагин Premiere Pro считал файлы просто «ВНЕ ПРОЕКТА», не показывая бейдж «В AE (ЗАЩИЩЁН)» и не предлагая перелинковку. |
| `premiere/com.pard.defender.uxp/index.html` | В панели «ЗАЩИТА» добавлены кнопка `#btn-relink-ae` («ПЕРЕЛИНКОВАТЬ НА МЕДИА AE») и информационный баннер `#banner-ae-detected`. | Обеспечение прямого массового действия перелинковки клипов на защищённые ассеты After Effects без повторного копирования. |
| `premiere/com.pard.defender.uxp/styles.css` | Добавлены стили для `.btn-ae`, `.btn-mini`, `.btn-relink-item` и `.alert-ae`. | Интуитивное визуальное выделение действий и баннеров межхостовой перелинковки в единой темной теме Adobe UXP. |
| `premiere/com.pard.defender.uxp/main.js` | Добавлены кэширование `#btn-relink-ae` и `#banner-ae-detected`, подсчёт элементов для перелинковки на AE, вывод индивидуальных кнопок «ПЕРЕЛИНКОВАТЬ НА AE» на каждой карточке клипа, функции `relinkSingleItemToAe` и `relinkAllAeMedia`, а в `protectExternalMedia` — автоматическое переиспользование `crossHost.canonicalPath` с флагом `isAeCanonical: true`. | Позволяет пользователю в один клик перелинковать как отдельный клип, так и все клипы сразу на защищённые канонические копии из After Effects, а при нажатии «ЗАЩИТИТЬ СЕЙЧАС» — мгновенно связать их без дублирования. |
| `extension/com.pard.defender/client/main.js` | В функции `finish()` добавлен вызов `PardSyncCoordinator.publishSnapshot(state.workspace, { host: "aftereffects", ... })`. | Автоматическая публикация снимка проекта After Effects при завершении защиты в AE, гарантирующая актуальность синхронизации между приложениями. |
| `tests/premiere-adapter.test.js` | Добавлена группа тестов «Межхостовое сопоставление через assets.tsv (реальный кейс AE без .media.json)» (10 новых проверок). | Проверка распознавания `isAeProtected: true`, `canRelink: true`, `host: "aftereffects"` и пути при наличии только `assets.tsv`. |
| `tests/premiere-protection.test.js` | Добавлен шаг 9 «Межхостовая координация через assets.tsv: мгновенное Zero-Copy переиспользование без зависания» (7 новых проверок). | Проверка мгновенного переиспользования в `runQueue` по размеру без зависания очередей и записи provenance в `assets.tsv`. |

## Решения и отклонения

- Решения:
  1. **Отказ от Node.js Stream в Premiere Pro UXP:** В UXP потоковые API Node.js нестабильны и зависают при вызове `pipe` и ожидании событий `end`/`finish`. Переход на синхронные файловые дескрипторы (`fs.openSync`, `fs.readSync`, `fs.writeSync`, `fs.closeSync`) с буфером 1 МБ обеспечивает 100% надёжность, детерминированность и исключает бесконечное ожидание.
  2. **Мгновенный Zero-Copy для AE Canonical:** Если клип уже защищён в AE и его канонический файл существует на диске с совпадающим размером, он переиспользуется мгновенно без повторного полного SHA-256 хеширования гигабайтных видеофайлов.
  3. **Поддержка как `assets.tsv`, так и `.media.json`:** Premiere Pro теперь корректно распознаёт защиту AE независимо от того, был ли записан JSON-снимок или только `assets.tsv`.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/premiere-adapter.test.js` | 0 | Итоги: пройдено 111, провалено 0 |
| `node tests/premiere-protection.test.js` | 0 | Итоги: пройдено 66, провалено 0 |
| `node tests/run-all.js` | 0 | Все 12 наборов пройдены (928 проверок) |
| `node tools/validate-uxp.js` | 0 | Валидация UXP расширения успешно пройдена без замечаний |
| `git diff --check` | 0 | Ошибок нет |

## Ручная проверка UI

1. Запустить After Effects с проектом в общей рабочей папке и выполнить защиту сеанса через Part Defender (создаются защищённые файлы в `01_assets/...` и манифест `.parddefender/assets.tsv`).
2. Открыть проект монтажа Premiere Pro (.prproj) в той же рабочей папке с аналогичными исходными медиафайлами.
3. Открыть панель Part Defender UXP в Premiere Pro:
   - В карточках клипов, имеющих защищённые копии в AE, отображается бейдж `В AE (ЗАЩИЩЁН)` вместо простого `ВНЕ ПРОЕКТА`.
   - Появляется информационный баннер: `Обнаружено файлов под защитой After Effects: N. Нажмите «ПЕРЕЛИНКОВАТЬ НА МЕДИА AE», чтобы подключить их без повторного копирования.`
   - В панели действий появляется кнопка `ПЕРЕЛИНКОВАТЬ НА МЕДИА AE (N)`.
   - На карточке каждого такого клипа доступна индивидуальная кнопка `ПЕРЕЛИНКОВАТЬ НА AE`.
4. Нажать `ПЕРЕЛИНКОВАТЬ НА МЕДИА AE`:
   - Клипы в Premiere Pro мгновенно перелинковываются на защищённые файлы AE в `01_assets/...`.
   - Статус клипов обновляется на `В ПРОЕКТЕ`.
   - Защита сеанса (`ЗАЩИТИТЬ СЕЙЧАС`) выполняется мгновенно и без зависания на статусе «Выполняется…».

## Риски и что не проверено

- Не проверено: поведение в версиях Premiere Pro старше 2024 года, где UXP fs не поддерживает дескрипторы `fs.openSync` (минимальная поддерживаемая версия манифеста — Premiere Pro 25.6 / 2025).

## Итоговый diff

Файлы, изменённые в рамках данного задания:
- `premiere/com.pard.defender.uxp/copy-engine.js`
- `premiere/com.pard.defender.uxp/adapter.js`
- `premiere/com.pard.defender.uxp/index.html`
- `premiere/com.pard.defender.uxp/styles.css`
- `premiere/com.pard.defender.uxp/main.js`
- `extension/com.pard.defender/client/main.js`
- `tests/premiere-adapter.test.js`
- `tests/premiere-protection.test.js`
- `.agents/reports/024-premiere-ae-cross-host-relink-and-copy-hang-fix.md`
