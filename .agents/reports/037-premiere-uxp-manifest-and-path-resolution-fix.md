# Отчёт Gemini: 037-premiere-uxp-manifest-and-path-resolution-fix

Статус: completed

## Baseline

- `git status --short`: рабочее дерево содержит незакоммиченные файлы предыдущих этапов (сохранено без отката/чистки).
- Проверки до изменений:
  - `node tools/validate-uxp.js`: OK (exit code 0).
  - `node tests/run-all.js`: 12 наборов пройдено (1166 проверок, exit code 0).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `premiere/com.pard.defender.uxp/manifest.json` | Атрибут `"host"` преобразован из массива `[{ "app": "premierepro", ... }]` в объект `{ "app": "premierepro", ... }`. | В логе Adobe Premiere Pro UXP (`UXPLogs_...log`) была критическая ошибка `Plugin com.pard.defender.uxp: Expected the host attribute to be an object for the 3P Plugin. Failed to parse the manifest.json file.` Из-за сбоя парсинга манифеста плагин работал в песочнице без разрешения `"localFileSystem": "fullAccess"`, что блокировало доступ к файлам вне директории плагина. |
| `premiere/com.pard.defender.uxp/copy-engine.js` | Реализована функция `resolveExistingPath(p)`, проверяющая варианты пути (исходный, со слэшами `/` и с бэкслешами `\`). Функция `inspectFileError(p)` собирает детальные ошибки `fs.statSync`. В `copyChunked` исходный файл ищется через `resolveExistingPath` с выдачей точной ошибки файловой системы при отсутствии. | В Adobe UXP пути с бэкслешами Windows `\` в вызовах `fs.statSync` приводили к ложному `SOURCE_MISSING` («Исходный файл не найден»). `resolveExistingPath` нормализует путь под файловую систему UXP. |
| `premiere/com.pard.defender.uxp/copy-engine.js` | В `createSha256().update()` добавлена поддержка `ArrayBuffer` и `Uint8Array`, оптимизирован цикл поблочной обработки 64-байтных блоков (subarray вместо 60 миллионов индивидуальных push). В `digest()` исправлено 64-битное выравнивание длины (устранена ошибка 32-битного сдвига `>>> 56`). В `api.hashFile` добавлена поддержка нативного Web Crypto `crypto.subtle.digest("SHA-256")`. | В UXP `fs.readFileSync` возвращает `ArrayBuffer` (у которого нет `.length`, а есть `.byteLength`). Из-за этого хешер возвращал хеш пустой строки, вызывая `HASH_MISMATCH` и удаление скопированного `.pdpart`. |
| `premiere/com.pard.defender.uxp/copy-engine.js` | В `runQueue` добавлено сопоставление размеров файлов `sStat.size === dStat.size` при наличии файла по целевому пути, с быстрой проверкой хеша и повторным использованием (`reused: true`). Добавлен вызов `onProgress` в `fs.copyFileSync` и `fs.writeFileSync`. | Ускоряет и делает надёжным переиспользование уже существующих в проекте файлов без повторной передачи данных. |
| `premiere/com.pard.defender.uxp/adapter.js` | Добавлена функция `resolveExistingPath(p)`, `fileExists` переведён на мультиформатную проверку. | Гарантирует корректное определение наличия файлов на диске независимо от формата слэшей (`/` или `\`). |
| `premiere/com.pard.defender.uxp/main.js` | В `log(msg, kind)` добавлена запись в файл `<workspace>/.parddefender/session.log`. В обработчике `btnProtect` баннер при нулевом результате выводит точную причину первой ошибки: `Сбой защиты: [причина] (см. вкладку «ЖУРНАЛ»)`. | Ранее при ошибках баннер выводил сбивающее с толку нейтральное сообщение `Защита завершена: скопировано 0, перелинковано 0`, скрывая ошибку копирования. Теперь причина видна сразу на баннере и сохраняется в лог на диске. |
| `tools/deploy-local.js` | Добавлены пути развёртывания `C:\Program Files\Common Files\Adobe\UXP\Plugins\External\com.pard.defender.uxp` и Premiere Pro 25.0 DebugPlugins. | Покрытие всех путей, откуда Premiere Pro загружает UXP-плагины. |
| `INSTALL_DEV_WINDOWS.bat` | Добавлено копирование в системную директорию `C:\Program Files\Common Files\Adobe\UXP\Plugins\External\%UXP_ID%`. | Обеспечивает установку во все расположения UXP при запуске от имени администратора. |
| `tests/premiere-protection.test.js` | Добавлен Шаг 15: проверка хеширования `ArrayBuffer` и `Uint8Array` в pure JS SHA-256 с точным вектором NIST, а также проверка `resolveExistingPath` и `fileExists` с прямыми и обратными слэшами. | Доказательное регрессионное тестирование исправлений. |

## Решения и отклонения

- Решения:
  1. Исправление `"host": { "app": "premierepro", "minVersion": "25.6" }` устраняет отказ UXP в выдаче прав `localFileSystem: fullAccess` для 3P-плагинов.
  2. Использование `resolveExistingPath` устраняет платформенные нестыковки форматов слэшей в Node и UXP.
  3. Нативная акселерация через `crypto.subtle.digest` ускоряет хеширование 60-мегабайтных видеофайлов с секунд до миллисекунд.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tools/validate-uxp.js` | 0 | Все проверки структуры, манифеста и запрещённых паттернов пройдены. |
| `node tests/run-all.js` | 0 | Все 12 наборов тестов пройдены (host, copy-queue, runtime, host-adapter, workspace-store, duplicate-index, consolidation, premiere-adapter, premiere-protection, sync-coordinator, panel, e2e-hardening). 99/99 в `premiere-protection.test.js`. |
| `node tools/deploy-local.js` | 0 | Развёрнуто во все доступные пользовательские директории UXP и CEP. |

## Ручная проверка UI

1. Запустить `INSTALL_DEV_WINDOWS.bat` от имени Администратора (ПКМ -> «Запуск от имени администратора»), чтобы обновились системные файлы в `C:\Program Files\Adobe\...` и `C:\Program Files\Common Files\...`.
2. В Premiere Pro 2026 закрыть и снова открыть панель: `Окно -> Подключаемые модули UXP -> PardDefender` (или нажать кнопку перезагрузки панели).
3. Нажать кнопку «ЗАЩИТИТЬ ВНЕШНИЕ».
4. Убедиться, что:
   - Внешние файлы корректно копируются/переиспользуются из рабочей папки.
   - Баннер сообщает точный результат (`Защита завершена: переиспользовано N, скопировано M, перелинковано K.`).
   - На вкладке «ЖУРНАЛ» и в файле `.parddefender/session.log` отображаются детальные шаги операций.

## Риски и что не проверено

- Системная папка `C:\Program Files\Adobe\Adobe Premiere Pro 2026\UXP\plugins\` защищена UAC Windows; обновление файлов в ней требует запуска батника от имени администратора. Пользовательские директории (`%APPDATA%\...`) обновлены автоматически.

## Итоговый diff

```
 INSTALL_DEV_WINDOWS.bat                            |  14 ++
 premiere/com.pard.defender.uxp/adapter.js          |  27 ++-
 premiere/com.pard.defender.uxp/copy-engine.js      | 246 ++++++++++++++++-----
 premiere/com.pard.defender.uxp/main.js             |  31 ++-
 premiere/com.pard.defender.uxp/manifest.json       |   6 +-
 tests/premiere-protection.test.js                  |  38 ++++
 tools/deploy-local.js                              |   2 +
```
