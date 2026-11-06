# Отчёт Gemini: 023-audio-layer-forgotten-detection-release-2.1.0

Статус: completed

## Baseline

- `git status --short`:
  ```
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
  `node tests/run-all.js` — Все наборы пройдены (12/12 наборов, 213 тестов в host.test.js).

## Реализация

| Файл | Что изменено | Зачем |
|---|---|---|
| `extension/com.pard.defender/host/PardDefenderLayers.jsx` | Введена функция `isAudioSource(source)`, переработана функция `isCandidate(layer, settings)` с учётом аудиодорожки (`hasAudio`, `audioEnabled`) | Аудиофайлы в After Effects невидимы (без глазка видео), но активны, если включена звуковая дорожка (`audioEnabled === true`). Слой считается забытым кандидатом только тогда, когда звуковая дорожка отключена (`audioEnabled === false`). Видеофайлы с включенным звуком также не считаются забытыми, даже если глазок видео отключен |
| `tests/mock-ae.js` | Обновлён конструктор `MockLayer`: добавлена поддержка свойств `hasAudio`, `hasVideo`, `audioEnabled` и дефолтное поведение для аудио- и видеоисточников | Позволить тестам полноценно проверять состояния аудиослоёв в объектной модели After Effects |
| `tests/host.test.js` | Добавлены тесты для активных/заглушенных аудиослоёв (`.wav`, `.mp3`) и видеофайлов, используемых ради звука | Автоматически проверять, что активные аудиофайлы исключены из находок, а выключенные — обнаруживаются как забытые |
| 18 файлов проекта (манифесты, скрипты, тесты, документация) | Обновление версии с `2.0.10` до `2.1.0` | Подготовка релиза 2.1.0 по требованию владельца |
| `tools/validate-uxp.js` и `tools/package-release.js` | Обновлена версия до `2.1.0`, пересобраны релизные архивы | Сборка `release/PardDefender-2.1.0.zip` и `release/PardDefender-2.1.0.ccx` |

## Решения и отклонения

- Решения:
  1. Если слой содержит аудио (`hasAudio` или формат аудиофайла `wav|mp3|aif|aiff|aifc|m4a|aac|flac|ogg|oga|wma|opus|caf|mp2|au`) и его звуковая дорожка включена (`audioEnabled === true`), слой сразу исключается из кандидатов (`return false`), так как он активно воспроизводит звук в композиции.
  2. Если слой аудиофайла имеет выключенную дорожку звука (`audioEnabled === false`), он не отбрасывается по отсутствию видео (`hasVideo === false`), а проходит стандартные проверки (направляющие, маркеры PIN, маски) и фиксируется как забытый кандидат.
  3. Для видеофайлов со звуком: если видео выключено (`enabled === false`), но звук включен (`audioEnabled === true`), слой не считается забытым (он используется как аудиодорожка). Если же выключены и видео, и звук — слой фиксируется как забытый.
- Отклонения от задания: нет.

## Проверки

| Команда | Exit code | Точный результат |
|---|---:|---|
| `node tests/host.test.js` | 0 | Все проверки пройдены: 217 |
| `node tests/run-all.js` | 0 | Все наборы пройдены (12/12): host.test.js (217), copy-queue.test.js (50), runtime.test.js (112), host-adapter.test.js (60), workspace-store.test.js (39), duplicate-index.test.js (32), consolidation.test.js (37), premiere-adapter.test.js (101), premiere-protection.test.js (59), sync-coordinator.test.js (34), panel.test.js (162), e2e-hardening.test.js (38) |
| `node tools/validate-uxp.js` | 0 | Валидация UXP расширения успешно пройдена без замечаний (версия 2.1.0) |
| `node tools/package-release.js` | 0 | Build finished successfully: `PardDefender-2.1.0.zip` (222582 bytes), `PardDefender-2.1.0.ccx` (40445 bytes) |
| `git diff --check` | 0 | Ошибок форматирования и пробелов нет |

## Ручная проверка UI

1. Открыть After Effects с проектом, где в композицию добавлены:
   - Аудиофайл (например, `voice.wav`) с включённым динамиком (Speaker icon).
   - Аудиофайл (например, `music.mp3`) с выключенным динамиком (Speaker icon кликнут / заглушен).
   - Видеофайл (например, `clip.mp4`) с выключенным глазком (Video), но включённым звуком (Speaker).
   - Видеофайл с выключенным глазком и выключенным звуком.
2. В панели Pard Defender перейти во вкладку «ВЫКЛЮЧЕНО И ЗАБЫТО» и нажать «ОБНОВИТЬ СПИСОК».
3. Убедиться, что:
   - `voice.wav` НЕ отображается в списке.
   - `music.mp3` отображается в списке как забытый слой.
   - `clip.mp4` со включённым звуком НЕ отображается в списке.
   - `clip.mp4` с выключенными видео и звуком отображается в списке.

## Риски и что не проверено

- Не запускалось живое тестирование в работающем GUI AE (проверено на моках AE ExtendScript, где воспроизведена логика `AVLayer.hasAudio`, `AVLayer.audioEnabled`, `AVLayer.hasVideo`, `AVLayer.enabled`).

## Итоговый diff

```
 CLAUDE.md                                          |   2 +-
 INSTALL_DEV_WINDOWS.bat                            |  12 +-
 PROJECT_MAP.md                                     |  42 +-
 README.md                                          |  12 +-
 docs/manual-smoke-checklists.md                    |  10 +-
 docs/metadata-schemas.md                           |   2 +-
 docs/project-map.html                              |   2 +-
 extension/com.pard.defender/CSXS/manifest.xml      |   4 +-
 extension/com.pard.defender/client/index.html      |   9 +-
 extension/com.pard.defender/client/main.js         |  60 +-
 extension/com.pard.defender/client/styles.css      |  47 ++
 .../com.pard.defender/host/PardDefenderApply.jsx   | 195 +++++--
 .../com.pard.defender/host/PardDefenderCore.jsx    |   2 +-
 .../com.pard.defender/host/PardDefenderLayers.jsx  |  83 ++-
 premiere/README.md                                 |   2 +-
 premiere/com.pard.defender.uxp/adapter.js          | 618 +++++++++++++++++++--
 premiere/com.pard.defender.uxp/copy-engine.js      | 416 +++++++++++++-
 premiere/com.pard.defender.uxp/duplicates.js       |   4 +-
 premiere/com.pard.defender.uxp/index.html          |  15 +-
 premiere/com.pard.defender.uxp/main.js             | 147 +++--
 premiere/com.pard.defender.uxp/manifest.json       |  12 +-
 premiere/com.pard.defender.uxp/styles.css          | 484 ++++++++++------
 premiere/com.pard.defender.uxp/sync-coordinator.js |   4 +-
 tests/e2e-hardening.test.js                        |   2 +-
 tests/host-adapter.test.js                         |   4 +-
 tests/host.test.js                                 | 130 +++++
 tests/mock-ae.js                                   |  57 +-
 tests/mock-premiere.js                             |  96 +++-
 tests/panel.test.js                                |   8 +-
 tests/premiere-adapter.test.js                     | 391 ++++++++++++-
 tests/premiere-protection.test.js                  | 137 +++++
 tools/package-release.js                           |  10 +-
 tools/validate-uxp.js                              |   4 +-
 33 files changed, 2604 insertions(+), 419 deletions(-)
```

Файлы, изменённые непосредственно в рамках этой задачи:
- `extension/com.pard.defender/host/PardDefenderLayers.jsx`
- `tests/mock-ae.js`
- `tests/host.test.js`
- `premiere/com.pard.defender.uxp/manifest.json`
- `premiere/com.pard.defender.uxp/index.html`
- `premiere/com.pard.defender.uxp/adapter.js`
- `extension/com.pard.defender/CSXS/manifest.xml`
- `extension/com.pard.defender/client/index.html`
- `extension/com.pard.defender/host/PardDefenderCore.jsx`
- `INSTALL_DEV_WINDOWS.bat`
- `tools/validate-uxp.js`
- `tools/package-release.js`
- `tests/premiere-adapter.test.js`
- `tests/host-adapter.test.js`
- `tests/e2e-hardening.test.js`
- `README.md`
- `premiere/README.md`
- `PROJECT_MAP.md`
- `CLAUDE.md`
- `docs/metadata-schemas.md`
- `docs/manual-smoke-checklists.md`
- `release/PardDefender-2.1.0.zip`
- `release/PardDefender-2.1.0.ccx`
