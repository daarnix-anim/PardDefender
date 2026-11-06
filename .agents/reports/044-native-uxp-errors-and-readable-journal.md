# Отчёт Codex: 044 — нативные ошибки UXP и читаемый журнал

Статус: partial — исправления и установка завершены; повторное нажатие защиты
в живом Premiere после перезапуска пока не проверено.

## Baseline и доказательства

- Начальное дерево грязное: 42 modified tracked-файла, предыдущие отчёты
  014–043 и дополнительные untracked-файлы. Исходные изменения сохранены.
- Baseline: `node tests/run-all.js`, exit 0, 14 наборов, 1273 проверки.
- Прочитан только журнал и служебный каталог указанного владельцем проекта:
  `D:/Yandex.Disk/00_Projects/ЧАСТНЫЕ/Prorec/2026/10_Родной/.parddefender/session.log`.
- В журнале 2026-10-06: четыре ошибки копирования `no such file or directory`
  и повторные ошибки снимка `file already exists`.
- Все четыре показанных источника существуют: Untitled.mp3 (685491 байт),
  Rodnoy_Zubenel_R_01.wav (768044), Rodnoy_Zubenel_21.wav (526124),
  2026-08-13 15.03.56.mp4 (18775722).
- В метаданных не было pending.tsv и новых снимков Premiere. Интервалы ошибок
  согласуются с проверкой отсутствующего назначения после хеширования исходника.
  Старый журнал не сохранял операцию и код, поэтому точное место в живом API
  выводится из кода и воспроизведения, а не из стека живого Premiere.
- Обновлённый тест с bare Error от UXP воспроизвёл прежний сбой до исправления:
  `COPY_FAILED: no such file or directory`, exit 1.

## Изменённые в этой задаче файлы

| Файл | Изменение |
|---|---|
| premiere/com.pard.defender.uxp/copy-engine.js | Нормализация ошибок UXP, сохранение операции/пути, создание папок по уровням с проверкой существования |
| premiere/com.pard.defender.uxp/main.js | Ограничение видимого журнала, устранение повторной диагностики, очистка экрана, исходник и назначение в сообщении задачи |
| premiere/com.pard.defender.uxp/styles.css | Блочный журнал вместо сжимающейся flex-колонки; размер 12px, высота строки 18px, переносы, разделители |
| premiere/com.pard.defender.uxp/index.html | Кнопка «Очистить экран журнала» |
| tests/premiere-uxp-io.test.js | Нативные числовые/bare ошибки, существующий mkdir, отсутствие оригинала, доступ, конфликты и гонка папок |
| tests/premiere-panel-protection.test.js | Длинный журнал, очистка, повторные диагностики, CSS-регрессия сжатия строк |
| premiere/README.md | Описание исправления 044 |
| tools/deploy-protection-044.ps1 | Backup + замена шести файлов шести известных установок; проверка хешей |
| .agents/reports/044-native-uxp-errors-and-readable-journal.md | Этот отчёт |

## Решения и отклонения

- Отсутствие нового назначения ENOENT нормально; отсутствие оригинала остаётся
  ошибкой. EACCES/EPERM и неизвестные ошибки не превращаются в «файл отсутствует».
- mkdir выполняется для каждого отсутствующего уровня. EEXIST в гонке принимается
  только после подтверждения, что появившийся объект действительно папка.
- Существующая служебная папка не создаётся повторно. Это исправляет также
  публикацию снимков и реестра из исправления 043.
- Код ошибки принимается из code, errno или number. Числа Windows libuv сверены
  через Node util.getSystemErrorName: -4058 ENOENT, -4075 EEXIST, -4092 EACCES,
  -4048 EPERM, -4052 ENOTDIR, -4068 EISDIR.
- Ограниченное отклонение от правила CLAUDE.md «ошибки по кодам»: когда UXP
  полностью убирает код, адаптер распознаёт только пять точных libuv strerror
  на границе I/O. Остальные сообщения сохраняют IO_ERROR. При наличии кода
  текст не используется для принятия решения.
- Журнал показывает последние 300 записей; полный session.log сохраняется.
  Повторные неизменившиеся per-clip диагностики не заполняют экран.
- Форматы медиа и metadata schema, версия 2.3.1, AE, release-файлы и generated-карты
  не менялись. Пользовательские проекты и источники читались без модификации.

## Проверки

| Проверка | Exit | Результат |
|---|---:|---|
| node tests/run-all.js | 0 | 14 наборов, 1284 проверки |
| node tests/premiere-uxp-io.test.js | 0 | 40 проверок |
| node tests/premiere-panel-protection.test.js | 0 | 32 проверки |
| node tools/validate-uxp.js | 0 | Манифест и файлы корректны |
| git -c core.safecrlf=false diff --check | 0 | Замечаний нет |

Полный набор: 264 + 50 + 119 + 63 + 39 + 41 + 37 + 181 + 111 +
40 + 34 + 235 + 32 + 38 = 1284.

Копирование тестовых MP4 выполняется настоящим движком над временными файлами;
relink/save и SourceMonitor — макеты Adobe API. Promise-only UXP mock требует
ArrayBuffer, возвращает ошибки без Node code и отклоняет mkdir существующей
папки даже при recursive:true. Чтение/запись, хеши и исходники проверяются реально.

## Установка

- Обновлены External, extensions, DebugPlugins 25.0/26.0, две копии Program Files.
- Последний пользовательский и системный запуск: exit 0. Независимая проверка
  после установки: все 36 файлов совпадают с окончательными исходниками.
- Резервные копии сохранены в Temp/PardDefender-backup-044-*;
  самые первые экземпляры содержат состояние до исправления 044:
  `aafc6565-7ff3-4376-9d65-85783ac70bb1` (пользовательские) и
  `0f99cbd0-0058-4062-9f98-6a584f305348` (системные).
- Второй короткий прогон установки учитывает окончательное ограничение обхода
  недоступного корня; промежуточные резервные копии тоже сохранены.
- Никакие оригиналы, проекты, установленные каталоги или журналы не удалялись.

## Ручная проверка

1. Полностью закрыть и запустить Premiere для загрузки новых JS и CSS.
2. Открыть Rodnoy, сканировать, нажать «Защитить внешние (4)».
3. Проверить результат: музыка в 03_audio/music, диктор в 03_audio/voice,
   обычный MP4 в 01_assets; пути клипов должны измениться, проект сохраниться.
   Внешние оригиналы по требованиям продолжают существовать.
4. Вкладка «Журнал»: отдельные читаемые строки, переносы длинных путей и прокрутка.
   При сбое виден конкретный путь и операция.
5. Повторное сканирование подтверждает внутренние ссылки. Очищение экрана
   удаляет только видимые записи.

## Что пока не подтверждено

- Результат нового нажатия защиты внутри живого Premiere. Доступные инструменты
  в этой сессии не предоставляют управления нативным Premiere.
- Реальные медиа не копировались агентом напрямую: копирование и relink должны
  происходить через установленный Defender в Premiere.
- Если конкретная сборка UXP выдаёт иной необозначенный формат ошибки, он не
  маскируется; новый журнал сохранит её операцию, код и путь.
- Публикация нового релиза остаётся отдельным действием владельца после живой
  проверки; архивы не собирались, commit/push/tag не выполнялись.

## Общий diff (включает исходное грязное дерево)

```text
 .agents/AGENTS.md                                  |    5 +
 CLAUDE.md                                          |    2 +-
 INSTALL_DEV_WINDOWS.bat                            |   22 +-
 PROJECT_MAP.md                                     |   68 +-
 README.md                                          |   13 +-
 docs/manual-smoke-checklists.md                    |   10 +-
 docs/metadata-schemas.md                           |   16 +-
 docs/project-map.html                              |    2 +-
 extension/com.pard.defender/CSXS/manifest.xml      |    4 +-
 .../com.pard.defender/client/duplicate-index.js    |   82 +
 extension/com.pard.defender/client/host-adapter.js |   33 +
 extension/com.pard.defender/client/index.html      |   38 +-
 extension/com.pard.defender/client/main.js         | 1248 +++++++++++++--
 extension/com.pard.defender/client/styles.css      |  457 +++++-
 extension/com.pard.defender/client/updater.js      |  373 ++++-
 .../com.pard.defender/host/PardDefenderApply.jsx   |  333 +++-
 .../com.pard.defender/host/PardDefenderAudit.jsx   |  151 +-
 .../com.pard.defender/host/PardDefenderCore.jsx    |    6 +-
 .../com.pard.defender/host/PardDefenderLayers.jsx  |  125 +-
 .../com.pard.defender/host/PardDefenderPlan.jsx    |   11 +-
 premiere/README.md                                 |   57 +-
 premiere/com.pard.defender.uxp/adapter.js          | 1622 +++++++++++++++++--
 premiere/com.pard.defender.uxp/copy-engine.js      | 1658 ++++++++++++++++----
 premiere/com.pard.defender.uxp/duplicates.js       |   43 +-
 premiere/com.pard.defender.uxp/index.html          |   26 +-
 premiere/com.pard.defender.uxp/main.js             | 1124 +++++++++++--
 premiere/com.pard.defender.uxp/manifest.json       |    2 +-
 premiere/com.pard.defender.uxp/styles.css          |  653 +++++---
 premiere/com.pard.defender.uxp/sync-coordinator.js |  134 +-
 tests/duplicate-index.test.js                      |   44 +
 tests/e2e-hardening.test.js                        |    2 +-
 tests/host-adapter.test.js                         |   25 +-
 tests/host.test.js                                 |  299 ++++
 tests/mock-ae.js                                   |   57 +-
 tests/mock-premiere.js                             |  194 ++-
 tests/panel.test.js                                |  386 ++++-
 tests/premiere-adapter.test.js                     |  993 +++++++++++-
 tests/premiere-protection.test.js                  |  509 ++++++
 tests/run-all.js                                   |    4 +-
 tests/runtime.test.js                              |   11 +-
 tools/package-release.js                           |   10 +-
 tools/validate-uxp.js                              |    4 +-
 42 files changed, 9833 insertions(+), 1023 deletions(-)
```

Untracked-файлы не входят в git diff --stat. Файлы этой правки перечислены выше.
