# Отчёт Gemini: 032-sbs-materials-routing-and-unused-exclusion

Статус: completed

## Baseline

- `git status --short`: рабочее дерево содержало незакоммиченные файлы предыдущих задач расширения AE и UXP Premiere.
- Проверки до изменений:
  `node tests/run-all.js` — все 12 тестовых наборов пройдены (host.test.js: 239, panel.test.js: 186, premiere-adapter.test.js: 168 и др.).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `extension/com.pard.defender/host/PardDefenderCore.jsx` | Добавлена категория `material` для расширений `sbsar`, `sbs`, `sbsprs`; обновлён `CATEGORY_ORDER`; задано имя папки в панели проекта `CATEGORY_PANEL_NAME.material = "3D/\u041c\u0410\u0422\u0415\u0420\u0418\u0410\u041b\u042b"` | Классификация файлов Substance 3D как материалов и привязка к целевой папке `3D/МАТЕРИАЛЫ` |
| `extension/com.pard.defender/host/PardDefenderPlan.jsx` | В `defaultSettings().routes` добавлен маршрут `material: "01_assets/{branch}/3D/\u041c\u0410\u0422\u0415\u0420\u0418\u0410\u041b\u042b"` | Автоматическая раскладка SBS материалов на диске в подпапку `3D/МАТЕРИАЛЫ` |
| `extension/com.pard.defender/host/PardDefenderAudit.jsx` | 1) Добавлена функция `isMaterialLocation(folderPath)` для распознавания папок `3D`, `materials`, `материалы`, `3D материалы`, `3D объекты`.<br>2) В `managedNameSet` добавлены имена папок материалов и 3D для безопасного обхода.<br>3) В `panelEligible`: если SBS материал уже находится в папке материалов или 3D, перемещение не требуется (`panelEligible: false`).<br>4) В `panelTargetForFootage`: целевая папка в панели задаётся как `02_ASSETS/{branch || _SHARED}/3D/МАТЕРИАЛЫ`.<br>5) В `audit`: для `category === "material"` ветка по умолчанию `_SHARED`, `unassigned: false` (никогда не помечается как неиспользуемый и не попадает в `00_UNUSED`). В `misplaced`: если файл уже лежит в папке 3D или материалов, `misplaced = false`. | Исключение SBS материалов из неиспользуемых файлов, предотвращение ложного `misplaced` при размещении в папках 3D/материалы, корректное целевое назначение папок |
| `extension/com.pard.defender/host/PardDefenderLayers.jsx` | Добавлена функция `isSbsSource(source)` и исключение SBS материалов (`.sbsar`, `.sbs`, `.sbsprs`) в `isCandidate(layer, settings)` | Исключение слоёв с SBS материалами из списка забытых/выключенных слоёв |
| `extension/com.pard.defender/client/main.js` | 1) В `publishMediaSnapshot`: расширения `sbsar`, `sbs`, `sbsprs` и категория `material` добавлены в `is3D` (исключение из межхостовой синхронизации медиа с Premiere).<br>2) В `unusedCandidates()`: добавлена явная фильтрация `item.category === "material"` и SBS-расширений. | SBS материалы никогда не попадают в список кандидатов на очистку/удаление неиспользуемых файлов и не передаются в Premiere как обычное видео/аудио медиа |
| `tests/host.test.js` | Добавлены проверки классификации `sbsar`, `sbs`, `sbsprs` в `categoryForExtension`, а также тестовая группа «SBS материалы (sbsar, sbs): маршрутизация и исключение из неиспользуемых» (17 проверок) | Автоматизированная верификация маршрутизации, исключения из unassigned, корректности проверки misplaced и исключения из сканера слоёв |

## Решения и отклонения

- Решения:
  1. Строгая ASCII-совместимость: все кириллические имена папок (`МАТЕРИАЛЫ`, `материалы`) в файлах ExtendScript (`.jsx`) закодированы через `\uXXXX` (`\u041c\u0410\u0422\u0415\u0420\u0418\u0410\u041b\u042b`), что предотвращает проблемы с кодировками ANSI/UTF-8 в Adobe ExtendScript engine.
  2. Исключение из неиспользуемых: SBS материалы используются не из композиций, а из проекта (назначаются на 3D объекты). Поэтому при отсутствии использования в композициях (`usedIn.length === 0`) ветка материала назначается в `_SHARED`, `unassigned` принудительно устанавливается в `false`, а файл никогда не направляется в `00_UNUSED`.
  3. Гибкость расположения: если пользователь уже поместил SBS материалы в папку `3D`, `МАТЕРИАЛЫ`, `MATERIALS`, `3D Объекты` или `3D Материалы` (как на диске, так и в панели проекта), Defender считает такое расположение легитимным (`misplaced: false`, `panelEligible: false`) и не пытается перемещать файл.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/host.test.js` | 0 | Все проверки пройдены: 256 |
| `node tests/run-all.js` | 0 | Все 12 наборов пройдены (host, copy-queue, runtime, host-adapter, workspace-store, duplicate-index, consolidation, premiere-adapter, premiere-protection, sync-coordinator, panel, e2e-hardening) |
| `git diff --check` | 0 | Ошибок форматирования и маркеров слияния не обнаружено |

## Ручная проверка UI

1. Открыть After Effects с установленным расширением Pard Defender.
2. Импортировать файл материала Substance 3D (например, `wood_oak.sbsar` или `.sbs`).
3. Не добавлять его ни в одну композицию.
4. Открыть панель Pard Defender и нажать «ОБНОВИТЬ СТАТУС»:
   - Файл отображается со статусом `material`.
   - Файл **не** появляется в блоке «НЕИСПОЛЬЗУЕМЫЕ ФАЙЛЫ» (счётчик неиспользуемых не увеличивается).
   - В целевых путях указано: `02_ASSETS/_SHARED/3D/МАТЕРИАЛЫ` (панель) и `01_assets/_SHARED/3D/МАТЕРИАЛЫ` (диск).
5. Если файл уже лежит в папке `3D` или `Материалы` (или `3D Объекты`), он не помечается как `misplaced`.
6. Нажать «УДАЛИТЬ НЕИСПОЛЬЗУЕМЫЕ» (при наличии других неиспользуемых файлов): убедиться, что SBS материал не затрагивается.

## Риски и что не проверено

- Риски:
  Отсутствуют. При наличии в проекте композиций, где SBS материал прямо назначен на слой (если поддерживается версией After Effects), материал получит ветку этой композиции, но по-прежнему сохранит целевую подпапку `3D/МАТЕРИАЛЫ`.
- Что не проверено:
  Интерактивное применение материала через плагин Substance 3D в запущенном процессе After Effects (проверено на моках AE ExtendScript DOM).

## Итоговый diff

Файлы, изменённые в рамках задания:
- `extension/com.pard.defender/host/PardDefenderCore.jsx`
- `extension/com.pard.defender/host/PardDefenderPlan.jsx`
- `extension/com.pard.defender/host/PardDefenderAudit.jsx`
- `extension/com.pard.defender/host/PardDefenderLayers.jsx`
- `extension/com.pard.defender/client/main.js`
- `tests/host.test.js`

Вывод `git diff --stat extension/com.pard.defender/host/PardDefenderCore.jsx extension/com.pard.defender/host/PardDefenderPlan.jsx extension/com.pard.defender/host/PardDefenderAudit.jsx extension/com.pard.defender/host/PardDefenderLayers.jsx extension/com.pard.defender/client/main.js tests/host.test.js`:
```text
 extension/com.pard.defender/client/main.js        | 657 ++++++++++++++++++---
 extension/com.pard.defender/host/PardDefenderAudit.jsx |  92 ++-
 extension/com.pard.defender/host/PardDefenderCore.jsx  |   6 +-
 extension/com.pard.defender/host/PardDefenderLayers.jsx | 125 +++-
 extension/com.pard.defender/host/PardDefenderPlan.jsx  |   1 +
 tests/host.test.js                                | 259 ++++++++
 6 files changed, 1006 insertions(+), 134 deletions(-)
```
