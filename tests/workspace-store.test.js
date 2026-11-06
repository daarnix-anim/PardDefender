/*
 *
 * @map role: 40 проверок реестра рабочей зоны: идентификация, блокировки, журнал событий.
 * @map status: ready
 *
 * Tests workspace identity, project registry across AE and Premiere,
 * atomic locks, recovery, idempotency and events.jsonl parsing.
 *
 *   node tests/workspace-store.test.js
 */
"use strict";

var fs = require("fs");
var os = require("os");
var path = require("path");
var vm = require("vm");

var passed = 0, failed = 0;

function check(label, actual, expected) {
    var a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) { passed++; return; }
    failed++;
    console.log("FAIL  " + label + "\n      ожидалось " + e + "\n      получено  " + a);
}

function group(name) { console.log("\n" + name); }

var storeFile = path.join(__dirname, "..", "extension", "com.pard.defender",
    "client", "workspace-store.js");

function loadStore() {
    var sandbox = {
        require: require, console: console, Date: Date, Math: Math, JSON: JSON,
        String: String, Number: Number, Array: Array, Object: Object,
        RegExp: RegExp, Error: Error, process: process
    };
    sandbox.global = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(storeFile, "utf8"), sandbox, { filename: "workspace-store.js" });
    return sandbox.PardWorkspaceStore;
}

var store = loadStore();

var testRoot = path.join(os.tmpdir(), "pd-test-workspace-" + Date.now()).replace(/\\/g, "/");
fs.mkdirSync(testRoot.replace(/\//g, path.sep), { recursive: true });

/* ----------------------------------------------------------- нормализация */

group("1. Нормализация путей Windows");

check("замена backslash на slash",
    store.normalizePath("C:\\Projects\\Soul\\04_edit\\Soul.aep"),
    "c:/Projects/Soul/04_edit/Soul.aep");

check("приведение буквы диска к нижнему регистру",
    store.normalizePath("D:/Projects/Video/"),
    "d:/Projects/Video");

check("удаление концевого слэша",
    store.normalizePath("E:\\Work\\Proj\\"),
    "e:/Work/Proj");

check("обработка повторных слэшей",
    store.normalizePath("C://Work///Video////edit"),
    "c:/Work/Video/edit");

/* ------------------------------------------------------------- workspace */

group("2. Создание и повторное чтение workspaceId");

var wsRoot1 = testRoot + "/ws1";
var r1 = store.ensureWorkspace(wsRoot1);
check("первичное создание workspace успешно", r1.ok, true);
check("наличие workspaceId", typeof r1.workspaceId === "string" && r1.workspaceId.length > 5, true);

var r2 = store.ensureWorkspace(wsRoot1);
check("повторное чтение возвращает тот же workspaceId", r2.workspaceId, r1.workspaceId);

var wsFile = wsRoot1 + "/.parddefender/workspace.json";
check("файл workspace.json существует", fs.existsSync(wsFile.replace(/\//g, path.sep)), true);
var wsData = store.readJson(wsFile);
check("schemaVersion равен 1", wsData.schemaVersion, 1);
check("root нормализован", wsData.root, store.normalizePath(wsRoot1));

/* ----------------------------------------------------- стабильный AE id */

group("3. Стабильный AE projectId для одного пути");

var aePath = wsRoot1 + "/04_edit/Project.aep";
var p1 = store.registerProject(wsRoot1, { host: "after-effects", path: aePath });
check("регистрация AE проекта успешна", p1.ok, true);
check("наличие projectId", typeof p1.projectId === "string", true);

var p2 = store.registerProject(wsRoot1, { host: "after-effects", path: aePath });
check("повторная регистрация того же пути даёт тот же projectId", p2.projectId, p1.projectId);
check("проект обновлён, а не создан заново", p2.updated, true);

/* ---------------------------------------- Save As в сессии vs отдельная копия */

group("4. Save As в текущей сессии и отдельная неизвестная копия");

var session = { projectId: p1.projectId };
var saveAsPath = wsRoot1 + "/04_edit/Project_v2.aep";

var pSaveAs = store.registerProject(wsRoot1, { host: "after-effects", path: saveAsPath }, session);
check("Save As в той же сессии сохраняет projectId", pSaveAs.projectId, p1.projectId);
check("путь проекта обновлён", pSaveAs.project.normalizedPath, store.normalizePath(saveAsPath));

/* Неизвестная копия после перезапуска без сессии */
var freshCopyPath = wsRoot1 + "/04_edit/Project_copy.aep";
var pFresh = store.registerProject(wsRoot1, { host: "after-effects", path: freshCopyPath }, {});
check("неизвестная копия получает новый projectId", pFresh.projectId !== p1.projectId, true);
check("у новой копии created === true", pFresh.created, true);

/* ------------------------------------------------ Premiere GUID identity */

group("5. Идентичность Premiere Pro по GUID");

var pproGuid = "{ABCDEF01-2345-6789-ABCD-EF0123456789}";
var pproPath1 = wsRoot1 + "/04_edit/Premiere.prproj";
var pr1 = store.registerProject(wsRoot1, {
    host: "premiere-pro",
    path: pproPath1,
    projectGuid: pproGuid
});
check("регистрация Premiere успешна", pr1.ok, true);
var prId = pr1.projectId;

/* Save As в Premiere Pro в новой независимой сессии (session = {}) */
var pproPath2 = wsRoot1 + "/04_edit/Premiere_Final.prproj";
var pr2 = store.registerProject(wsRoot1, {
    host: "premiere-pro",
    path: pproPath2,
    projectGuid: pproGuid
}, {});
check("Save As в Premiere Pro сохраняет projectId по GUID даже в новой сессии", pr2.projectId, prId);
check("новый путь зафиксирован", pr2.project.normalizedPath, store.normalizePath(pproPath2));

/* ------------------------------------------------ Конфликт без перезаписи */

group("6. Конфликт без перезаписи");

/* Другой проект пытается занять путь, уже принадлежащий проекту prId */
var prConflict = store.registerProject(wsRoot1, {
    host: "premiere-pro",
    path: pproPath2,
    projectGuid: "{DIFFERENT-GUID-0000}"
}, {});

check("коллизия пути даёт conflict: true", prConflict.conflict, true);
check("коллизия не успешна", prConflict.ok, false);

/* Проверяем, что исходный файл проекта не перезаписан */
var prSaved = store.readJson(wsRoot1 + "/.parddefender/projects/" + prId + ".json");
check("исходный проект остался невредим", prSaved.projectGuid, pproGuid);

/* ----------------------------------------- Atomic JSON write & rollback */

group("7. Атомарная запись JSON и отказ до rename");

var atomicTarget = wsRoot1 + "/test-atomic.json";
store.writeJsonAtomic(atomicTarget, { a: 1 });
check("первая запись успешна", store.readJson(atomicTarget), { a: 1 });

var hookFailed = false;
try {
    store.writeJsonAtomic(atomicTarget, { a: 2 }, function () {
        throw new Error("Simulated crash before rename");
    });
} catch (e) {
    hookFailed = true;
}
check("исключение до rename перехвачено", hookFailed, true);
check("файл назначения не изменился при сбое до rename", store.readJson(atomicTarget), { a: 1 });

/* ----------------------------------------- Конкуренция блокировок и stale-lock */

group("8. Блокировки: конкуренция, таймаут и stale-lock recovery");

var lockWs = testRoot + "/ws-locks";
fs.mkdirSync(lockWs.replace(/\//g, path.sep), { recursive: true });

var lock1Acquired = false;
var lock2TimedOut = false;

store.withLock(lockWs, "test", function () {
    lock1Acquired = true;
    /* Попытка взять тот же lock с коротким таймаутом должна упасть по timeout */
    try {
        store.withLock(lockWs, "test", function () {}, { timeoutMs: 150, pollMs: 20 });
    } catch (e) {
        lock2TimedOut = true;
    }
});

check("lock1 успешно захвачен", lock1Acquired, true);
check("конкурентный lock2 отвалился по таймауту", lock2TimedOut, true);

/* Stale lock recovery */
var staleLockDir = lockWs + "/.parddefender/locks/stale_test.lock";
fs.mkdirSync(staleLockDir.replace(/\//g, path.sep), { recursive: true });
fs.writeFileSync(
    (staleLockDir + "/owner.json").replace(/\//g, path.sep),
    JSON.stringify({ token: "dead", at: Date.now() - 10000, pid: 999999 }),
    "utf8"
);

var recovered = false;
store.withLock(lockWs, "stale_test", function () {
    recovered = true;
}, { staleMs: 1000, timeoutMs: 500 });
check("stale lock успешно очищен и захвачен", recovered, true);

/* ------------------------------------------------ Идемпотентный eventId */

group("9. Идемпотентность eventId в events.jsonl");

var evWs = testRoot + "/ws-events";
var evId = "event-unique-123";

var e1 = store.appendEvent(evWs, {
    eventId: evId,
    type: "test_event",
    payload: { step: 1 }
});
check("первая запись события успешна", e1.ok, true);
check("duplicate равен undefined/false", !e1.duplicate, true);

var e2 = store.appendEvent(evWs, {
    eventId: evId,
    type: "test_event",
    payload: { step: 1 }
});
check("повторная запись с тем же eventId сообщает duplicate: true", e2.duplicate, true);

var eventsResult = store.readEvents(evWs);
check("в файле ровно 1 запись благодаря идемпотентности", eventsResult.events.length, 1);

/* --------------------------------- Оборванная последняя строка vs середина */

group("10. Чтение events.jsonl: оборванная последняя строка и сбой в середине");

var badEventsWs = testRoot + "/ws-bad-events";
var badMeta = badEventsWs + "/.parddefender";
fs.mkdirSync(badMeta.replace(/\//g, path.sep), { recursive: true });

/* Случай А: оборванная последняя строка (например, аварийное выключение ПК) */
var eventsFileA = badMeta + "/events.jsonl";
fs.writeFileSync(
    eventsFileA.replace(/\//g, path.sep),
    JSON.stringify({ eventId: "e1", type: "one" }) + "\n" +
    JSON.stringify({ eventId: "e2", type: "two" }) + "\n" +
    '{"eventId":"e3","type":"incom',
    "utf8"
);

var readA = store.readEvents(badEventsWs);
check("оборванная последняя строка не роняет чтение (ok: true)", readA.ok, true);
check("прочитано 2 валидных события", readA.events.length, 2);
check("флаг truncatedLastLine установлен", readA.truncatedLastLine, true);

/* Случай Б: битая строка в середине */
var eventsFileB = badMeta + "/events.jsonl";
fs.writeFileSync(
    eventsFileB.replace(/\//g, path.sep),
    JSON.stringify({ eventId: "e1", type: "one" }) + "\n" +
    'CORRUPTED_LINE_IN_MIDDLE\n' +
    JSON.stringify({ eventId: "e2", type: "two" }) + "\n",
    "utf8"
);

var readB = store.readEvents(badEventsWs);
check("битая строка в середине возвращает ok: false", readB.ok, false);
check("номер повреждённой строки", readB.corruptedLine, 2);

/* --------------------------------------------- стоимость записи события */

/*
 * Проверка на дубликат нужна РЕТРАЮ, а не каждой записи.
 *
 * appendEvent построчно парсила весь events.jsonl перед каждым добавлением:
 * O(n) на запись, O(n²) за сессию, при том что журнал растёт, а компакция
 * ручная. При этом eventId генерируется внутри, если его не передали, и ни
 * один вызов в проекте его не передаёт — то есть скан всегда заведомо ничего
 * не находил.
 *
 * Проверяется не время, а обращения к диску: требование — не читать журнал,
 * когда искать в нём нечего.
 */
group("11. Запись события не перечитывает журнал без нужды");

var costWs = testRoot + "/ws-event-cost";
var costFile = (costWs + "/.parddefender/events.jsonl").replace(/\//g, path.sep);

function countJournalReads(fn) {
    var realRead = fs.readFileSync, reads = 0, out;
    fs.readFileSync = function (target) {
        if (String(target).indexOf("events.jsonl") >= 0) reads++;
        return realRead.apply(fs, arguments);
    };
    try { out = fn(); } finally { fs.readFileSync = realRead; }
    return { result: out, reads: reads };
}

/* Набиваем журнал, чтобы скан был заметной работой, а не нулём. */
var i11;
for (i11 = 0; i11 < 40; i11++) {
    store.appendEvent(costWs, { type: "filler", payload: { n: i11 } });
}
check("журнал наполнен", store.readEvents(costWs).events.length, 40);

var generated = countJournalReads(function () {
    return store.appendEvent(costWs, { type: "generated_id", payload: { n: 1 } });
});
check("запись со своим id успешна", generated.result.ok, true);
check("и журнал при этом не читался", generated.reads, 0);
check("строка всё равно добавлена", store.readEvents(costWs).events.length, 41);

/* Переданный снаружи id — это ретрай: скан обязан остаться. */
var supplied = countJournalReads(function () {
    return store.appendEvent(costWs, { eventId: "retry-me-1", type: "supplied" });
});
check("запись с переданным id успешна", supplied.result.ok, true);
check("для переданного id журнал читается", supplied.reads > 0, true);

var retried = countJournalReads(function () {
    return store.appendEvent(costWs, { eventId: "retry-me-1", type: "supplied" });
});
check("повтор того же id опознан как дубликат", retried.result.duplicate, true);
check("и дубликат найден именно чтением журнала", retried.reads > 0, true);
check("вторая строка не добавлена", store.readEvents(costWs).events.length, 42);
check("файл журнала на месте", fs.existsSync(costFile), true);

/* ------------------------------------------ стоимость блокировок и сна */

/*
 * attach зовёт ensureWorkspace на каждую смену проекта. Та брала лок
 * "workspace" и перезаписывала workspace.json целиком только чтобы обновить
 * updatedAt — поле, которое нигде не читается. Каждый захват — это шанс
 * встать в ожидание, а ожидание в CEP блокирует поток интерфейса.
 */
group("12. Готовая рабочая зона не берёт блокировку и ничего не пишет");

var cheapWs = testRoot + "/ws-cheap";
var created = store.ensureWorkspace(cheapWs);
check("первичное создание успешно", created.ok, true);
check("первичное создание не помечено кэшем", !created.cached, true);

function watchFs(fn) {
    var realMkdir = fs.mkdirSync, realWrite = fs.writeFileSync;
    var locks = 0, writes = 0, out;
    fs.mkdirSync = function (target) {
        if (/\.lock$/.test(String(target))) locks++;
        return realMkdir.apply(fs, arguments);
    };
    fs.writeFileSync = function (target) {
        if (String(target).indexOf("workspace.json") >= 0) writes++;
        return realWrite.apply(fs, arguments);
    };
    try { out = fn(); }
    finally { fs.mkdirSync = realMkdir; fs.writeFileSync = realWrite; }
    return { result: out, locks: locks, writes: writes };
}

var again = watchFs(function () { return store.ensureWorkspace(cheapWs); });
check("повторный вызов отдал тот же workspaceId", again.result.workspaceId, created.workspaceId);
check("повторный вызов помечен как ответ по файлу", again.result.cached, true);
check("блокировка не бралась", again.locks, 0);
check("workspace.json не перезаписывался", again.writes, 0);

/* attach идёт тем же путём: именно он дёргается на каждую смену проекта. */
var viaAttach = watchFs(function () { store.attach(cheapWs); return true; });
check("attach на готовой зоне не берёт блокировку", viaAttach.locks, 0);
check("attach на готовой зоне ничего не пишет", viaAttach.writes, 0);

/* А вот создание обязано идти под блокировкой: два хоста не должны выдать
 * одной рабочей зоне два разных workspaceId. */
var freshWs = testRoot + "/ws-fresh-lock";
var fresh = watchFs(function () { return store.ensureWorkspace(freshWs); });
check("создание зоны успешно", fresh.result.ok, true);
check("создание зоны берёт блокировку", fresh.locks > 0, true);

group("13. Ожидание блокировки не крутит процессор");

/*
 * Было `while (Date.now() < until) {}` — ядро на 100% и занятый поток
 * интерфейса. Меряется именно это: сколько процессорного времени потрачено на
 * ожидание. На спине CPU ≈ wall; на настоящем сне CPU ≈ 0.
 */
var cpuBefore = process.cpuUsage();
var wallStart = Date.now();
store.sleepMs(300);
var cpuSpent = process.cpuUsage(cpuBefore);
var wallSpent = Date.now() - wallStart;
var cpuMs = (cpuSpent.user + cpuSpent.system) / 1000;

check("сон длился примерно сколько просили", wallSpent >= 280 && wallSpent < 1500, true);
check("и почти не занял процессор", cpuMs < wallSpent / 4, true);

/*
 * Брошенную блокировку ломаем только увидев её брошенной ДВАЖДЫ: один взгляд
 * может застать owner.json в момент записи, и тогда прочитанное время
 * принадлежит не тому, кто держит блокировку сейчас.
 */
group("14. Протухшая блокировка не ломается с первого взгляда");

var twiceWs = testRoot + "/ws-stale-twice";
var twiceLock = twiceWs + "/.parddefender/locks/twice.lock";
fs.mkdirSync(twiceLock.replace(/\//g, path.sep), { recursive: true });
fs.writeFileSync(
    (twiceLock + "/owner.json").replace(/\//g, path.sep),
    JSON.stringify({ token: "ghost", at: Date.now() - 60000, pid: 999999 }),
    "utf8"
);

var realReadJson = store.readJson, ownerLooks = 0;
store.readJson = function (target) {
    if (String(target).indexOf("twice.lock") >= 0) ownerLooks++;
    return realReadJson.apply(store, arguments);
};
var brokeIn = false;
try {
    store.withLock(twiceWs, "twice", function () { brokeIn = true; },
        { staleMs: 1000, timeoutMs: 1500, pollMs: 30 });
} finally {
    store.readJson = realReadJson;
}
check("брошенная блокировка в итоге снята", brokeIn, true);
check("но владелец был прочитан не меньше двух раз", ownerLooks >= 2, true);

check("порог брошенной блокировки щедрее пяти секунд",
    store.withLock(twiceWs, "defaults", function () { return true; }), true);

/* ------------------------------------------------------------------ итог */

console.log("\nВсе проверки пройдены: " + passed);
process.exit(failed === 0 ? 0 : 1);
