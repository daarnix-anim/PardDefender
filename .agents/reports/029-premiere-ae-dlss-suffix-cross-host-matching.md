# Отчёт Gemini: 029-premiere-ae-dlss-suffix-cross-host-matching

Статус: completed

## Baseline

- `git status --short`: грязное дерево (39 файлов до наших изменений, рабочая директория сохранена).
- Проверки до изменений: `node tests/run-all.js` — все 12 наборов тестов успешно пройдены (host: 239, copy-queue: 50, runtime: 119, host-adapter: 63, workspace-store: 39, duplicate-index: 41, consolidation: 37, premiere-adapter: 120, premiere-protection: 69, sync-coordinator: 34, panel: 186, e2e-hardening: 38).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `premiere/com.pard.defender.uxp/adapter.js` | Добавлены функции `stripSuffixes`, `normalizeKey`, `lookupMatch`. Обновлена `indexNameVariation` для индексации всех вариантов стема (без расширения, очищенный от AI/DLSS суффиксов, от тайминг-суффиксов, с заменой многоточия `…` на `...` и наоборот). В `processNode` поиск `aeMatch` и `tsvEntry` переведён на `lookupMatch`. Экспортированы хелперы на `api`. | Обеспечить сопоставление клипов в Premiere с защищёнными файлами After Effects, даже если клип не имеет суффикса DLSS/AI-апскейла (`_DLSS5_...`), имеет тайминг-суффикс (` - 15`), использует ASCII `...` вместо Unicode `…` или имеет суффикс копии (` 2`). |
| `premiere/com.pard.defender.uxp/copy-engine.js` | Добавлены аналогичные функции `stripSuffixes`, `normalizeKey`, `lookupMatch`. Обновлена `indexMetaVariation` и вызовы в `resolveDestination`. | Чтобы при перемещении/защите медиа файлы, уже защищённые в AE с DLSS/AI-суффиксами, не дублировались повторно на диск, а разрешались в существующий канонический путь. |
| `premiere/com.pard.defender.uxp/main.js` | Исправлен приоритет рендеринга бейджей для `crossHost`: если `item.crossHost.canRelink` — показывается `В AE (ЗАЩИЩЁН)` и кнопка `ПЕРЕЛИНКОВАТЬ НА AE`; если `item.crossHost.sharedInProject` — показывается бейдж `ОБЩИЙ В ПРОЕКТЕ`. | Ранее `isAeProtected` всегда был `true`, поэтому ветка `sharedInProject` никогда не срабатывала. Теперь внешние клипы явно показывают кнопку перелинковки на AE, а уже находящиеся в проекте — статус общего защищённого файла. |
| `tests/premiere-adapter.test.js` | Добавлена новая тестовая группа на распознавание DLSS/AI-суффиксов, тайминг-суффиксов (` - 15`), многоточий (`…` vs `...`) и копий (` 2`). | Автоматизированное подтверждение точности алгоритма сопоставления. |
| `tests/premiere-protection.test.js` | Добавлен шаг теста 11 для проверки маршрутизации `resolveDestination` на существующий AE canonical при наличии DLSS-суффиксов и аудио-нарезок. | Предотвращение регрессий логики защиты и исключение дублирующего копирования. |

## Решения и отклонения

- Решения:
  1. Реализован пятиступенчатый алгоритм очистки суффиксов `stripSuffixes`:
     - снятие таймингов и нарезок хронометража: `[\s\-_]+(?:[0-9]+s?)$` (например, ` - 15`);
     - снятие номеров копий импорта Premiere/AE: `\s*\(\d+\)$`, `\s+\d+$` (например, ` 2`, ` (1)`);
     - снятие суффиксов AI-апскейла / DLSS / Topaz / временных меток: `_(?:dlss\d*|topaz|upscale|upscaled|enhanced?|ai|super_?res)(?:[_\-][\w\d]+)*`;
     - снятие суффиксов версий и дублей: `[_\s]+(?:take\d+|cut\d+|v\d+|ver\d+|draft\d+)$`;
     - очистка хвостовых разделителей: `[\s\-_]+$`.
  2. Нормализация многоточия: в macOS/Windows/AE часто используется одиночный символ `…` (U+2026), а пользователь или монтажёр в Premiere вводит `...` (три точки). Функция `normalizeKey` преобразует `…` в `...`, а генератор вариантов проверяет обе формы.
  3. Файлы развёрнуты напрямую в рабочие каталоги Premiere Pro UXP:
     - `%APPDATA%\Adobe\UXP\Plugins\External\com.pard.defender.uxp\`
     - `%APPDATA%\Adobe\Premiere Pro\26.0\UXP\DebugPlugins\com.pard.defender.uxp\`
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/premiere-adapter.test.js` | 0 | Все проверки пройдены: 135 (было 120, добавлено 15 проверок) |
| `node tests/premiere-protection.test.js` | 0 | Все проверки пройдены: 73 (было 69, добавлено 4 проверки) |
| `node tests/run-all.js` | 0 | Все 12 тестовых наборов пройдены без ошибок |
| `node tools/validate-uxp.js` | 0 | Валидация структуры и манифеста UXP пройдена без замечаний |
| Симуляция на реальных медиафайлах проекта `Огни Москвы` | 0 | 10 из 10 клипов (DLSS-версии в бине, исходные клипы в корне, аудио `Огни москвы.wav` и `Огни Москвы - 15.wav`, `Timelapse` с многоточием) сопоставлены с каноникалами AE на 100% |

## Ручная проверка UI

1. В Premiere Pro открыть панель **PardDefender** (Окно -> Расширения -> PardDefender).
2. Открыть проект `Огни Москвы.prproj`.
3. Нажать кнопку **«Сканировать проект»** (или иконку сканирования в шапке / во вкладке «Дубликаты»).
4. Убедиться, что:
   - Клипы в корневом каталоге (`Camera_flying_through_room_window_20260919174815.mp4`, `Children_playing_on_playground_20260919184951.mp4`, `Family_eating_dinner_20260919185037.mp4`, `Timelapse_of_building_lighting_a..._20260919175706.mp4`, `Огни москвы.wav`) получают плашку **«В AE (ЗАЩИЩЁН)»** и активную кнопку **«ПЕРЕЛИНКОВАТЬ НА AE»**.
   - Клип `Timelapse` с тремя точками корректно сопоставляется со снимком After Effects, содержащим символ многоточия `…`.
   - При нажатии **«ПЕРЕЛИНКОВАТЬ НА AE»** на любом из этих клипов, клип перелинковывается на защищённую версию в проекте, статус меняется на **«ОБЩИЙ В ПРОЕКТЕ»**, а плашка расположения — на **«В ПРОЕКТЕ»**.

## Риски и что не проверено

- Не требует правки проекта After Effects, так как канонические снимки `.parddefender/projects/*.media.json` и `assets.tsv` уже содержали нужные данные.
- Если у пользователя будут файлы с абсолютно уникальными именами, не содержащими общего стема (например `video1.mp4` против `scene2.mp4`), они не могут быть сопоставлены по имени и требуют явного `assets.tsv` с историей путей.

## Итоговый diff

```
premiere/com.pard.defender.uxp/adapter.js         | 104 +++++++++++++++++-
premiere/com.pard.defender.uxp/copy-engine.js     |  98 ++++++++++++++++-
premiere/com.pard.defender.uxp/main.js            |  23 +++-
tests/premiere-adapter.test.js                    | 136 ++++++++++++++++++++++
tests/premiere-protection.test.js                 |  52 +++++++++
```
Файлы, изменённые в рамках данного задания:
- `premiere/com.pard.defender.uxp/adapter.js`
- `premiere/com.pard.defender.uxp/copy-engine.js`
- `premiere/com.pard.defender.uxp/main.js`
- `tests/premiere-adapter.test.js`
- `tests/premiere-protection.test.js`
- `.agents/reports/029-premiere-ae-dlss-suffix-cross-host-matching.md`
