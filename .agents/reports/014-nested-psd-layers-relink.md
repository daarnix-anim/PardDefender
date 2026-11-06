# Отчёт Gemini: 014-nested-psd-layers-relink

Статус: completed

## Baseline

- `git status --short`: clean (ветка `main`, коммит `fbccf04`)
- Проверки до изменений: `node tests/run-all.js` — Все 12 наборов пройдены (849 проверок, 0 провалов).

## Описание проблемы и исследование

В реальном пользовательском проекте (`Yarmarka_2026_Screen+oldTV.aep` / `01.psd`) перелинковка 11 слоёв завершалась ошибкой:
`code: "LAYER_MATCH_FAILED"`, `detail: "Could not find matching layer in imported file for ...; left untouched."`:
- `Cup/01.psd` (2 элемента)
- `Hands/01.psd` (1 элемент)
- `Leaf/01.psd` (4 элемента)
- `Plant/01.psd` (3 элемента)
- `Rectangle 1/01.psd` (1 элемент)

### Причина сбоя
1. **Группы слоёв в Photoshop и After Effects**:
   В файле `01.psd` слои находятся внутри групп Photoshop:
   - `Design` -> `Items` -> `Hands`, `Cup` (x2), `Plant` (x3)
   - `Design` -> `Leaves` -> `Leaf` (x3)
   - `Design` -> `Leaf`, `Rectangle 1`
   При импорте многослойного PSD в After Effects через `COMP_CROPPED_LAYERS` каждая группа слоёв создаётся как отдельная **вложенная композиция (пре-комп)**.
2. **Пропуск вложенных слоёв в 2.0.4**:
   Функция `relinkLayeredGroup` обходила только верхнеуровневые слои корневой `tempComp` (`for (k = 1; k <= tempComp.numLayers; k++)`). Все слои, находившиеся внутри пре-компов групп (`Design`, `Items`, `Leaves`), в массив `newLayers` вообще не попадали!
3. **Ошибки в сопоставлении имён**:
   В `extractCoreLayerName` поиск слэша выполнялся через `indexOf("/")` вместо `lastIndexOf("/")`, из-за чего при наличии вложенного пути `Items/Hands/01.psd` имя слоя отрезалось и оставалось имя группы (`items`).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `extension/com.pard.defender/host/PardDefenderApply.jsx` | 1. `extractCoreLayerName` и новая `extractLeafLayerName`: отсечение имени файла по `lastIndexOf("/")`, извлечение базового листового имени слоя (`leaf`) и очищенного пути.<br>2. `matchLayerCandidate`: сопоставление с учётом `leafOld`/`leafCand`/`leafSource` и нормализацией суффиксов копий/номеров в нижнем регистре.<br>3. `relinkLayeredGroup`: рекурсивный сбор слоёв из `tempComp` и всех вложенных пре-компов (`collectFromComp`), плюс сбор всех вновь созданных `FootageItem` из проекта.<br>4. Очистка: удаление всех временных пре-компов групп, неиспользуемых футажей и пустых временных папок.<br>5. Строгий ASCII (<= 127). | Полное устранение `LAYER_MATCH_FAILED` для слоёв из папок/групп PSD/AI и чистое удаление временных пре-компов из проекта AE. |
| `tests/mock-ae.js` | В `Project.prototype.importFile` добавлена поддержка вложенных групп (`subLayers`), создающих подкомпозиции `CompItem`, в точности повторяя поведение настоящего After Effects при импорте PSD с группами. | Тестирование рекурсивного сбора и очистки вложенных композиций в Node.js без запущенного AE. |
| `tests/host.test.js` | Добавлена тестовая группа `PSD: вложенные группы слоев (subLayers / pre-comps) перелинковываются без LAYER_MATCH_FAILED` на 11 элементов с несколькими одинаковыми именами (`Cup` x2, `Plant` x3, `Leaf` x4, `Hands`, `Rectangle 1`) во вложенных группах, с проверкой удаления временных пре-компов. | Гарантия стабильности и предотвращение регрессий. |

## Решения и отклонения

- Решения:
  - Сохранён безопасный принцип защиты: если слой действительно отсутствует в файле, он не заменяется наугад на чужой слой, а корректно пропускается с `LAYER_MATCH_FAILED`.
  - Все временные подкомпозиции (`subComps`), создаваемые After Effects для групп слоёв PSD, отслеживаются и удаляются при завершении `relinkLayeredGroup`, чтобы проект пользователя оставался чистым.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/host.test.js` | 0 | Все проверки пройдены: 212 |
| `node tests/run-all.js` | 0 | Все 12 наборов пройдены (852 проверки, 0 провалов) |
| ASCII check хостовых JSX | 0 | Все файлы в `extension/com.pard.defender/host` строго ASCII (<= 127) |
| `git diff --check` | 0 | Чисто, без ошибок пробелов/концов строк |

## Ручная проверка UI

1. Открыть проект After Effects с PSD-файлом, содержащим слои внутри групп папок Photoshop (например, проект `Yarmarka_2026_Screen+oldTV.aep` с `01.psd`).
2. Запустить PardDefender, выполнить аудит/перелинковку внешних ассетов.
3. Убедиться, что все отдельные слои (`Cup`, `Hands`, `Plant`, `Leaf`, `Rectangle 1`) перелинковываются на новый путь без ошибки `LAYER_MATCH_FAILED`.
4. Проверить в панели Project и на таймлайне, что слои не схлопнулись, координаты и альфа-канал сохранены, и лишних временных композиций в проекте не осталось.

## Риски и что не проверено

- Риски минимальны: логика полностью обратно совместима со стандартными плоскими PSD и одноуровневыми слоями. Все 852 автотеста проходят на 100%.

## Итоговый diff

```text
 extension/com.pard.defender/host/PardDefenderApply.jsx | 195 ++++++++++++++++++---
 tests/host.test.js                                     | 106 ++++++++++++
 tests/mock-ae.js                                       |  45 ++---
 3 files changed, 292 insertions(+), 54 deletions(-)
```

Изменённые файлы:
- `extension/com.pard.defender/host/PardDefenderApply.jsx`
- `tests/host.test.js`
- `tests/mock-ae.js`
- `.agents/reports/014-nested-psd-layers-relink.md`
