# Отчёт Gemini: 031-premiere-timeline-filter-and-duplicate-protection

Статус: completed

## Baseline

- `git status --short`:
  Рабочее дерево содержало незакоммиченные файлы предыдущих задач расширения AE и UXP Premiere.
- Проверки до изменений:
  `node tests/run-all.js` — все 12 тестовых наборов пройдены.

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `extension/com.pard.defender/client/main.js` | В `publishMediaSnapshot` добавлен фильтр исключения 3D файлов (`.c4d`, `.obj`, `.fbx`, `.abc`, `.glb`, `.gltf`, `.e3d`, категория `model`/`3d`). Добавлен флаг `forPremiere: true` для медиафайлов (видео, аудио, изображения). | After Effects обозначает медиафайлы специально для Premiere и строго исключает 3D файлы из межхостовой синхронизации медиа. |
| `premiere/com.pard.defender.uxp/adapter.js` | 1) Реализован двухпроходный pre-discovery секвенций: рекурсивный обход корзин находит все `Sequence` до обхода клипов и инспектирует все дорожки `videoTracks` и `audioTracks`.<br>2) Добавлена поддержка опции `opt.timelineOnly`: если включена, в `collectedItems` попадают исключительно медиаклипы, присутствующие на таймлайнах секвенций; клипы вне таймлайна и контейнеры секвенций не попадают в список медиа.<br>3) Загрузка метаданных AE: индексация по `name:size` (`aeProtectedByNameAndSize`), хэшу (`aeProtectedByHash`), размеру и каноническому/прежнему пути со строгим исключением 3D файлов.<br>4) Сопоставление клипов: проверка хэша, точного `name:size`, очищенного имени `cleanName:size`, путей и вариантов имён. | Premiere Pro находит и отображает только те медиафайлы, которые есть на таймлайнах существующих секвенций. Корректное сопоставление с защищёнными файлами AE по имени, размеру и хэшу без ложных пропусков. |
| `premiere/com.pard.defender.uxp/copy-engine.js` | 1) В `loadWorkspaceMeta` добавлены мульти-индексы `aeByNameAndSize` и `aeByHash` со строгим исключением 3D файлов.<br>2) В `resolveDestination` реализована маршрутизация согласно эталонной структуре папок:<br>- Видео из AE -> канонический путь AE (Zero-Copy приоритет AE).<br>- Одиночные видеофайлы -> `01_assets` (или `01_assets/_SHARED/VIDEO`).<br>- Одиночные изображения -> `01_assets` (или `01_assets/_SHARED/IMAGES`).<br>- Секвенции изображений (рендер 3D) -> `05_shot_production/{sequenceFolder}`.<br>- Музыка -> `03_audio/music`.<br>- Голос диктора -> `03_audio/voice`.<br>- Звуковые эффекты -> `03_audio/sfx`.<br>3) В `relinkClip` добавлена поддержка асинхронных Promise возвратов хостовых методов UXP. | Точное сохранение и перелинковка файлов в папки согласно регламенту проекта: `01_assets`, `03_audio/music`, `03_audio/voice`, `05_shot_production`. Приоритет распределения After Effects. |
| `premiere/com.pard.defender.uxp/main.js` | 1) `triggerAudit` вызывает `PardPremiereAdapter.auditMedia` с опцией `{ timelineOnly: true }`.<br>2) Кнопка «ЗАЩИТИТЬ ВНЕШНИЕ (N)» динамически отображает количество внешних файлов на таймлайне и блокируется при 0.<br>3) `protectExternalMedia` и `relinkAllAeMedia` работают строго с клипами на таймлайне (`it.usedOnTimeline === true`). | Панель UXP Premiere отображает и защищает только файлы с существующих таймлайнов. Полная автоматизация перепроверки при запуске. |
| `tests/premiere-adapter.test.js` | Добавлены тесты опции `timelineOnly: true`, сопоставления по `name+size` и хэшу, а также строгого исключения 3D файлов (`.c4d`, `.obj`) из AE синхронизации. | Автоматизированная верификация фильтрации таймлайна и сопоставления медиа. |
| `tests/premiere-protection.test.js` | Обновлены тесты маршрутизации: видео в `01_assets`, секвенции 3D рендеров в `05_shot_production`, голос в `03_audio/voice`, музыка в `03_audio/music`, sfx в `03_audio/sfx`. | Автоматизированная верификация корректного копирования и перелинковки. |

## Решения и отклонения

- Решения:
  1. Ограничение аудита таймлайном: по требованию пользователя Premiere должен помещать только те медиафайлы, которые есть во всех существующих секвенциях. В `main.js` аудит вызывается с флагом `{ timelineOnly: true }`, отсеивающим неиспользуемые клипы из корзин. Сами объекты секвенций учитываются в счётчике `statSeqs`, но не загромождают список медиафайлов.
  2. Строгое исключение 3D файлов: форматы `.c4d`, `.obj`, `.fbx`, `.abc`, `.glb`, `.gltf`, `.e3d`, а также классификации `model` и `3d` отфильтрованы как при публикации снепшота в After Effects (`publishMediaSnapshot`), так и при чтении снепшотов и `assets.tsv` в Premiere Pro (`adapter.js` и `copy-engine.js`).
  3. Сопоставление по имени, размеру и хэшу: для медиа из папки `Downloads` (где путь отличается, но имя и вес совпадают с файлами в AE) построен индекс `name:size`. Если файл совпадает по имени и размеру с защищённым файлом AE, Premiere предлагает мгновенную перелинковку без дублирующего копирования.
  4. Маршрутизация при отсутствии файла в AE: если файл не был защищён в AE, Premiere сохраняет его в проект: одиночные видео и картинки — в `01_assets`, секвенции изображений (рендеры 3D) — в `05_shot_production`, музыку — в `03_audio/music`, голос диктора — в `03_audio/voice`.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/premiere-adapter.test.js` | 0 | Итоги: пройдено 168, провалено 0 |
| `node tests/premiere-protection.test.js` | 0 | Итоги: пройдено 84, провалено 0 |
| `node tools/validate-uxp.js` | 0 | Валидация UXP расширения успешно пройдена без замечаний |
| `node tests/run-all.js` | 0 | Все 12 наборов пройдены (host, copy-queue, runtime, host-adapter, workspace-store, duplicate-index, consolidation, premiere-adapter, premiere-protection, sync-coordinator, panel, e2e-hardening) |
| `git diff --check` | 0 | Ошибок форматирования и маркеров слияния не обнаружено |

## Ручная проверка UI

1. Открыть Premiere Pro 2025+ с панелью PardDefender UXP.
2. Импортировать несколько медиафайлов в корзину проекта (включая видео, изображения, музыку и голос диктора).
3. Часть файлов выложить на таймлайн созданной секвенции, а часть оставить только в корзине проекта.
4. Открыть панель PardDefender UXP:
   - В списке отображаются **только** файлы, лежащие на таймлайне секвенции.
   - Файлы, лежащие только в корзине проекта, в аудит не попадают.
5. Если в After Effects уже защищены аналогичные видео/аудиофайлы (совпадающие по имени и весу), отображается баннер обнаружения защиты AE и кнопка «ПЕРЕЛИНКОВАТЬ НА МЕДИА AE (N)».
6. Нажать «ПЕРЕЛИНКОВАТЬ НА МЕДИА AE»: клипы мгновенно перелинковываются на канонические файлы AE без повторного копирования (Zero-Copy).
7. Если файлов нет в AE, нажать «ЗАЩИТИТЬ ВНЕШНИЕ»:
   - Музыка копируется в `03_audio/music/` и перелинковывается.
   - Голос диктора копируется в `03_audio/voice/` и перелинковывается.
   - Одиночные видео и изображения копируются в `01_assets/` и перелинковываются.
   - Секвенции 3D рендеров копируются в `05_shot_production/` и перелинковываются.
8. Перезапустить проект Premiere: выполняется автоматическая проверка всех медиафайлов на таймлайне с учётом приоритета распределения папок After Effects.

## Риски и что не проверено

- Риски:
  Если в проекте нет ни одной секвенции, аудит с `{ timelineOnly: true }` покажет 0 клипов. Пользователь увидит пустое состояние и сможет создать секвенцию.
- Что не проверено:
  Поведение очень старых версий Premiere (до 25.6), где отсутствуют методы `videoTracks`/`audioTracks` в UXP DOM (для них в манифесте задано ограничение `minVersion: 25.6`).

## Итоговый diff

Файлы, изменённые в рамках задачи:
- `extension/com.pard.defender/client/main.js`
- `premiere/com.pard.defender.uxp/adapter.js`
- `premiere/com.pard.defender.uxp/copy-engine.js`
- `premiere/com.pard.defender.uxp/main.js`
- `tests/premiere-adapter.test.js`
- `tests/premiere-protection.test.js`
- `.agents/reports/031-premiere-timeline-filter-and-duplicate-protection.md`

Вывод `git diff --stat premiere/ extension/com.pard.defender/client/main.js tests/premiere-adapter.test.js tests/premiere-protection.test.js`:
```text
 extension/com.pard.defender/client/main.js         |  655 ++++++++++--
 premiere/README.md                                 |    2 +-
 premiere/com.pard.defender.uxp/adapter.js          | 1107 ++++++++++++++++++--
 premiere/com.pard.defender.uxp/copy-engine.js      |  893 +++++++++++++---
 premiere/com.pard.defender.uxp/duplicates.js       |    4 +-
 premiere/com.pard.defender.uxp/index.html          |   22 +-
 premiere/com.pard.defender.uxp/main.js             |  405 ++++++-
 premiere/com.pard.defender.uxp/manifest.json       |   12 +-
 premiere/com.pard.defender.uxp/styles.css          |  551 +++++++---
 premiere/com.pard.defender.uxp/sync-coordinator.js |    4 +-
 tests/premiere-adapter.test.js                     |  879 +++++++++++++++-
 tests/premiere-protection.test.js                  |  386 +++++++
 12 files changed, 4390 insertions(+), 530 deletions(-)
```

