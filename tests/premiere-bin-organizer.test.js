/*
 *
 * @map role: Проверки раскладки панели проекта Premiere по папкам: классификация,
 *           принадлежность секвенции, SHARED, UNUSED, ручные папки и транзакции.
 * @map status: ready
 *
 * Требование, а не текущее поведение: папка на секвенцию, внутри — по типу файла,
 * общие файлы в SHARED, вне таймлайнов в UNUSED, ни одного удаления и ни одной
 * операции, которая окажется no-op.
 *
 *   node tests/premiere-bin-organizer.test.js
 */
"use strict";

var fs = require("fs");
var path = require("path");
var mock = require("./mock-premiere");
var organizer = require("../premiere/com.pard.defender.uxp/bin-organizer.js");
var adapter = require("../premiere/com.pard.defender.uxp/adapter.js");

var passed = 0, failed = 0;

function check(label, actual, expected) {
    var a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) { passed++; return; }
    failed++;
    console.log("FAIL  " + label + "\n      ожидалось " + e + "\n      получено  " + a);
}

function group(name) { console.log("\n" + name); }

/* Песочница внутри репозитория: %TEMP% не может быть рабочей папкой проекта. */
var sandboxRoot = path.join(__dirname, ".tmp_test_dir").replace(/\\/g, "/");
var testDir = sandboxRoot + "/pd-test-bins-" + Date.now();
function nativePath(p) { return String(p).replace(/\//g, path.sep); }
function mkdir(p) { fs.mkdirSync(nativePath(p), { recursive: true }); }
function writeFile(p, text) { mkdir(path.dirname(nativePath(p))); fs.writeFileSync(nativePath(p), text, "utf8"); }
function sweepStale(prefix) {
    var names;
    try { names = fs.readdirSync(nativePath(sandboxRoot)); } catch (e) { return; }
    for (var i = 0; i < names.length; i++) {
        if (names[i].indexOf(prefix) !== 0) continue;
        try { fs.rmSync(nativePath(sandboxRoot + "/" + names[i]), { recursive: true, force: true }); } catch (eRm) {}
    }
}
mkdir(sandboxRoot);
sweepStale("pd-test-bins-");
mkdir(testDir);
process.on("exit", function () {
    try { fs.rmSync(nativePath(testDir), { recursive: true, force: true }); } catch (e) {}
});

function report(items, overrides) {
    var base = {
        ok: true,
        projectSaved: true,
        workspace: "d:/Project",
        projectId: "pr-1",
        projectPath: "d:/Project/04_edit/Edit.prproj",
        items: items,
        stats: {}
    };
    if (overrides) {
        for (var k in overrides) {
            if (overrides.hasOwnProperty(k)) base[k] = overrides[k];
        }
    }
    return base;
}

function item(extra) {
    var it = {
        id: extra.id || extra.name,
        name: extra.name,
        path: "",
        binPath: "",
        classification: "clip",
        usedOnTimeline: false,
        usedBySequences: [],
        _projectItem: {},
        _nativeItem: {}
    };
    for (var k in extra) {
        if (extra.hasOwnProperty(k)) it[k] = extra[k];
    }
    return it;
}

function targetOf(plan, name) {
    for (var i = 0; i < plan.moves.length; i++) {
        if (plan.moves[i].name === name) return plan.moves[i].to;
    }
    return null;
}

/* ========================================================================= */
group("Классификация по типу файла");
/* ========================================================================= */
(function () {
    check("видео", organizer.categoryOf({ name: "shot.mp4", path: "d:/a/shot.mp4" }), "VIDEO");
    check("mov тоже видео", organizer.categoryOf({ name: "shot.mov", path: "d:/a/shot.mov" }), "VIDEO");
    check("png — изображение", organizer.categoryOf({ name: "logo.png", path: "d:/a/logo.png" }), "IMAGES");
    check("psd — изображение", organizer.categoryOf({ name: "key.psd", path: "d:/a/key.psd" }), "IMAGES");
    check("проект AE — своя папка", organizer.categoryOf({ name: "titles.aep", path: "d:/a/titles.aep" }), "AFTER EFFECTS");
    check("prproj — прочее", organizer.categoryOf({ name: "old.prproj", path: "d:/a/old.prproj" }), "OTHER");
    check("multicam — видео", organizer.categoryOf({ name: "Multicam", path: "", classification: "multicam" }), "VIDEO");
    check("generated — прочее", organizer.categoryOf({ name: "Black Matte", path: "", classification: "generated" }), "OTHER");

    check("голос диктора", organizer.categoryOf({ name: "voice_01.wav", path: "d:/a/voice_01.wav" }), "VOICE & MUSIC");
    check("музыка", organizer.categoryOf({ name: "music_theme.mp3", path: "d:/a/music_theme.mp3" }), "VOICE & MUSIC");
    check("звуковой эффект", organizer.categoryOf({ name: "whoosh_01.wav", path: "d:/a/whoosh_01.wav" }), "SFX");
    check("неопознанное аудио идёт к голосу и музыке", organizer.categoryOf({ name: "08154.wav", path: "d:/a/08154.wav" }), "VOICE & MUSIC");
    check("роль, выбранная владельцем, сильнее имени",
        organizer.categoryOf({ name: "whoosh_01.wav", path: "d:/a/whoosh_01.wav", audioRole: "music" }), "VOICE & MUSIC");
    /* Имя звуковой дорожки — осознанная подпись владельца, её нельзя игнорировать. */
    check("имя дорожки SFX решает за безымянный файл",
        organizer.categoryOf({ name: "08154.wav", path: "d:/a/08154.wav", audioTrackNames: ["SFX 1"] }), "SFX");
})();

/* ========================================================================= */
group("План: папка на секвенцию, SHARED и UNUSED");
/* ========================================================================= */
(function () {
    var items = [
        item({ name: "Intro", classification: "sequence", isSequence: true, _nativeItem: {} }),
        item({ name: "Outro", classification: "sequence", isSequence: true, _nativeItem: {} }),
        item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", usedOnTimeline: true, usedBySequences: ["Intro"] }),
        item({ name: "logo.png", path: "d:/Project/01_assets/logo.png", usedOnTimeline: true, usedBySequences: ["Intro"] }),
        item({ name: "voice.wav", path: "d:/Project/03_audio/voice.wav", usedOnTimeline: true, usedBySequences: ["Intro"] }),
        item({ name: "hit_01.wav", path: "d:/Project/03_audio/hit_01.wav", usedOnTimeline: true, usedBySequences: ["Outro"] }),
        item({ name: "titles.aep", path: "d:/Project/02_ae/titles.aep", usedOnTimeline: true, usedBySequences: ["Outro"] }),
        item({ name: "common.mp4", path: "d:/Project/01_assets/common.mp4", usedOnTimeline: true, usedBySequences: ["Intro", "Outro"] }),
        item({ name: "forgotten.mov", path: "d:/Project/01_assets/forgotten.mov", usedOnTimeline: false, usedBySequences: [] })
    ];

    var plan = organizer.planLayout(report(items), { keepManualBins: false });

    check("план построен", plan.ok, true);
    check("видео секвенции Intro", targetOf(plan, "shotA.mp4"), "Intro/VIDEO");
    check("картинка секвенции Intro", targetOf(plan, "logo.png"), "Intro/IMAGES");
    check("голос секвенции Intro", targetOf(plan, "voice.wav"), "Intro/VOICE & MUSIC");
    check("звук секвенции Outro", targetOf(plan, "hit_01.wav"), "Outro/SFX");
    check("проект AE секвенции Outro", targetOf(plan, "titles.aep"), "Outro/AFTER EFFECTS");
    check("файл из двух секвенций уходит в SHARED", targetOf(plan, "common.mp4"), "SHARED/VIDEO");
    check("файл вне секвенций уходит в UNUSED", targetOf(plan, "forgotten.mov"), "UNUSED/VIDEO");
    check("сама секвенция ложится в свой бин", targetOf(plan, "Intro"), "Intro");

    check("папки создаются родителями раньше детей", plan.binsToCreate.slice(0, 3),
        ["Intro", "Outro", "SHARED"]);
    check("перемещается всё, что нашлось", plan.stats.moving, items.length);
    check("UNUSED в дереве идёт последним", plan.tree[plan.tree.length - 1].kind, "unused");
})();

/* ========================================================================= */
group("Элемент на месте не превращается в no-op операцию");
/* ========================================================================= */
(function () {
    /*
     * Проход из одних no-op отчитывается «сделано» и уходит в цикл. Клиент
     * обязан сравнить текущее положение с целевым и не строить перемещение.
     */
    var items = [
        item({ name: "Intro", classification: "sequence", isSequence: true, binPath: "Intro" }),
        item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", binPath: "Intro/VIDEO",
            usedOnTimeline: true, usedBySequences: ["Intro"] }),
        item({ name: "shotB.mp4", path: "d:/Project/01_assets/shotB.mp4", binPath: "Intro\\VIDEO",
            usedOnTimeline: true, usedBySequences: ["Intro"] }),
        item({ name: "shotC.mp4", path: "d:/Project/01_assets/shotC.mp4", binPath: "Footage",
            usedOnTimeline: true, usedBySequences: ["Intro"] })
    ];

    var plan = organizer.planLayout(report(items), { keepManualBins: false });
    check("лежащее на месте не перемещается", plan.stats.inPlace, 3);
    check("перемещается только то, что лежит не там", plan.stats.moving, 1);
    check("переместится именно shotC.mp4", plan.moves[0].name, "shotC.mp4");
    check("обратный слеш в binPath — тот же путь", targetOf(plan, "shotB.mp4"), null);
})();

/* ========================================================================= */
group("Использование на таймлайне без опознанной секвенции");
/* ========================================================================= */
(function () {
    /*
     * Клип на таймлайне есть, но какая секвенция его держит — не определилось.
     * Назвать такой файл неиспользуемым нельзя: он уедет в UNUSED и владелец
     * решит, что его можно удалить.
     */
    var items = [
        item({ name: "mystery.mp4", path: "d:/Project/01_assets/mystery.mp4", usedOnTimeline: true, usedBySequences: [] })
    ];
    var plan = organizer.planLayout(report(items), { keepManualBins: false });
    check("использованный файл без владельца идёт в SHARED, не в UNUSED",
        targetOf(plan, "mystery.mp4"), "SHARED/VIDEO");
})();

/* ========================================================================= */
group("Настройка «не трогать ручные папки»");
/* ========================================================================= */
(function () {
    var items = [
        item({ name: "Intro", classification: "sequence", isSequence: true, binPath: "Intro" }),
        item({ name: "mine.mp4", path: "d:/Project/01_assets/mine.mp4", binPath: "Мои материалы/Отобранное",
            usedOnTimeline: true, usedBySequences: ["Intro"] }),
        item({ name: "root.mp4", path: "d:/Project/01_assets/root.mp4", binPath: "",
            usedOnTimeline: true, usedBySequences: ["Intro"] }),
        item({ name: "ours.mp4", path: "d:/Project/01_assets/ours.mp4", binPath: "UNUSED/VIDEO",
            usedOnTimeline: true, usedBySequences: ["Intro"] })
    ];

    var off = organizer.planLayout(report(items), { keepManualBins: false });
    check("по умолчанию раскладывается всё", off.stats.moving, 3);
    check("по умолчанию ручная папка тоже разбирается", targetOf(off, "mine.mp4"), "Intro/VIDEO");

    var on = organizer.planLayout(report(items), { keepManualBins: true });
    check("с настройкой ручная папка не тронута", targetOf(on, "mine.mp4"), null);
    check("с настройкой пропущен ровно один элемент", on.stats.skippedManual, 1);
    check("корень проекта ручной папкой не считается", targetOf(on, "root.mp4"), "Intro/VIDEO");
    check("папка PardDefender ручной не считается", targetOf(on, "ours.mp4"), "Intro/VIDEO");

    check("ручная папка — это верхний уровень не нашего дерева",
        organizer.isManualBinPath("Мои материалы/Видео", { "Intro": true }), true);
    check("бин секвенции не ручной", organizer.isManualBinPath("Intro/VIDEO", { "Intro": true }), false);
    check("SHARED не ручной", organizer.isManualBinPath("SHARED/VIDEO", {}), false);
})();

/* ========================================================================= */
group("Имена бинов и элементы без ссылки на проект");
/* ========================================================================= */
(function () {
    /* Разделитель пути в имени секвенции создал бы лишний уровень папок. */
    check("слеш в имени не делает двух уровней", organizer.sanitizeBinName("Intro/Final"), "Intro-Final");
    check("обратный слеш тоже", organizer.sanitizeBinName("Intro\\Final"), "Intro-Final");
    check("пустое имя не оставляет бин без названия", organizer.sanitizeBinName("   "), "SEQUENCE");
    check("перевод строки убирается", organizer.sanitizeBinName("Intro\nv2"), "Intro v2");

    var items = [
        item({ name: "Intro/Final", classification: "sequence", isSequence: true }),
        item({ name: "shot.mp4", path: "d:/Project/01_assets/shot.mp4", usedOnTimeline: true,
            usedBySequences: ["Intro/Final"] }),
        { id: "ghost", name: "ghost.mp4", path: "d:/Project/01_assets/ghost.mp4",
            binPath: "", classification: "clip", usedOnTimeline: true, usedBySequences: ["Intro/Final"] }
    ];
    var plan = organizer.planLayout(report(items), {});
    check("бин секвенции без разделителя", targetOf(plan, "shot.mp4"), "Intro-Final/VIDEO");
    check("элемент без ссылки на проект не перемещается", targetOf(plan, "ghost.mp4"), null);
    check("элемент без ссылки на проект попал в пропуски", plan.skipped[0].reason, "NO_PROJECT_ITEM");
})();

/* ========================================================================= */
group("Отказы планирования");
/* ========================================================================= */
(function () {
    check("без отчёта план не строится", organizer.planLayout(null, {}).reason, "NO_REPORT");
    check("несохранённый проект не раскладывается",
        organizer.planLayout(report([], { projectSaved: false }), {}).reason, "PROJECT_NOT_SAVED");
})();

/* ========================================================================= */
function applySuite() {
    group("Применение плана в проекте Premiere");
    var mockPpro = new mock.MockPremierePro("25.6.0");
    adapter.setPpro(mockPpro);
    adapter.setFs(fs);
    organizer.setPpro(mockPpro);
    organizer.setAdapter(adapter);

    var ws = testDir + "/ws_apply";
    var prproj = ws + "/Edit.prproj";
    mkdir(ws + "/media");
    var mediaA = ws + "/media/shotA.mp4";
    var mediaVoice = ws + "/media/voice_01.wav";
    var mediaSfx = ws + "/media/hit_01.wav";
    var mediaLost = ws + "/media/forgotten.mov";
    writeFile(prproj, "MOCK");
    writeFile(mediaA, "A");
    writeFile(mediaVoice, "V");
    writeFile(mediaSfx, "S");
    writeFile(mediaLost, "L");

    var proj = new mock.MockProject("guid-apply", prproj, "Edit.prproj");
    var root = proj.getRootItem();

    var manualBin = new mock.MockFolderItem("Мои материалы");
    root.addItem(manualBin);

    var clipA = new mock.MockClipProjectItem("shotA.mp4", mediaA);
    manualBin.addItem(clipA);
    var clipVoice = new mock.MockClipProjectItem("voice_01.wav", mediaVoice);
    root.addItem(clipVoice);
    var clipSfx = new mock.MockClipProjectItem("hit_01.wav", mediaSfx);
    root.addItem(clipSfx);
    var clipLost = new mock.MockClipProjectItem("forgotten.mov", mediaLost);
    root.addItem(clipLost);

    var seq = new mock.MockSequence("Intro");
    proj.addSequence(seq);
    seq.addClipToTrack(clipA, false);
    seq.addClipToNamedTrack(clipVoice, true, "Dialogue");
    seq.addClipToNamedTrack(clipSfx, true, "SFX");

    mockPpro.setActiveProject(proj);

    var audit = null;
    adapter.auditMedia(proj, function (err, res) { audit = res; });
    check("аудит проекта прошёл", audit && audit.ok, true);

    var byName = {};
    (audit.items || []).forEach(function (it) { byName[it.name] = it; });
    check("аудит знает, какая секвенция держит клип", byName["shotA.mp4"].usedBySequences, ["Intro"]);
    check("аудит запомнил имя звуковой дорожки", byName["hit_01.wav"].audioTrackNames, ["SFX"]);
    check("забытый файл не принадлежит ни одной секвенции", byName["forgotten.mov"].usedBySequences, []);

    var plan = organizer.planLayout(audit, { keepManualBins: false });
    check("план перемещает все пять элементов", plan.stats.moving, 5);

    var itemsBefore = (audit.items || []).length;

    var applied = null;
    organizer.applyLayout(proj, plan, {}).then(function (res) { applied = res; });

    return new Promise(function (resolve) {
        setTimeout(function () {
            check("применение прошло без отказов", applied && applied.ok, true);
            check("перемещены все пять элементов", applied.moved.length, 5);
            check("созданы папки Intro, Intro/VIDEO, Intro/VOICE & MUSIC, Intro/SFX, UNUSED, UNUSED/VIDEO",
                applied.binsCreated, ["Intro", "UNUSED", "Intro/SFX", "Intro/VIDEO", "Intro/VOICE & MUSIC", "UNUSED/VIDEO"]);

            check("клип видео лежит в Intro/VIDEO", clipA.parent.name, "VIDEO");
            check("родитель VIDEO — бин секвенции", clipA.parent.parent.name, "Intro");
            check("голос лёг в папку голоса и музыки", clipVoice.parent.name, "VOICE & MUSIC");
            check("дорожка SFX увела звук в свою папку", clipSfx.parent.name, "SFX");
            check("забытый файл лёг в UNUSED/VIDEO", clipLost.parent.name, "VIDEO");
            check("родитель забытого файла — UNUSED", clipLost.parent.parent.name, "UNUSED");
            check("сама секвенция лежит в своём бине", seq.parent.name, "Intro");

            /* Ручная папка опустела, но её никто не удалял. */
            check("ручная папка осталась в проекте", manualBin.parent === root, true);
            check("из ручной папки элемент вынут", manualBin.getItems().length, 0);

            /* Перемещения — одна транзакция, значит одна отмена в Premiere. */
            var moveTx = proj.transactions.filter(function (t) { return t.undoString === "PardDefender: раскладка по папкам"; });
            check("перемещения уложены в одну отменяемую транзакцию", moveTx.length, 1);
            check("в транзакции перемещений ровно пять действий", moveTx[0].applied, 5);

            /*
             * Шесть папок — не шесть шагов отмены: бины одного уровня создаются
             * одной транзакцией. Здесь уровней два, плюс транзакция
             * перемещений — всего три шага на весь проход.
             */
            check("весь проход — три транзакции, а не по одной на папку", proj.transactions.length, 3);
            var binTx = proj.transactions.filter(function (t) { return t.undoString === "PardDefender: папки раскладки"; });
            check("папки созданы по уровням", binTx.map(function (t) { return t.applied; }), [2, 4]);

            var auditAfter = null;
            adapter.auditMedia(proj, function (err, res) { auditAfter = res; });
            check("ни один элемент проекта не исчез", (auditAfter.items || []).length, itemsBefore);

            /* Второй проход не находит работы: иначе панель уйдёт в цикл. */
            var secondPlan = organizer.planLayout(auditAfter, { keepManualBins: false });
            check("повторный план пуст", secondPlan.stats.moving, 0);
            check("повторный план видит всё на местах", secondPlan.stats.inPlace, itemsBefore);
            resolve();
        }, 50);
    });
}

/* ========================================================================= */
function failureSuite() {
    group("Отказ хоста и отсутствие API");
    var mockPpro = new mock.MockPremierePro("25.6.0");
    adapter.setPpro(mockPpro);
    adapter.setFs(fs);
    organizer.setPpro(mockPpro);
    organizer.setAdapter(adapter);

    var ws = testDir + "/ws_fail";
    var prproj = ws + "/Edit.prproj";
    writeFile(prproj, "MOCK");
    var media = ws + "/media/shot.mp4";
    writeFile(media, "A");

    var proj = new mock.MockProject("guid-fail", prproj, "Edit.prproj");
    var root = proj.getRootItem();
    var clip = new mock.MockClipProjectItem("shot.mp4", media);
    root.addItem(clip);
    var seq = new mock.MockSequence("Intro");
    proj.addSequence(seq);
    seq.addClipToTrack(clip, false);
    mockPpro.setActiveProject(proj);

    var audit = null;
    adapter.auditMedia(proj, function (err, res) { audit = res; });
    var plan = organizer.planLayout(audit, {});

    proj.failTransactions = true;
    return organizer.applyLayout(proj, plan, {}).then(function (res) {
        check("отказ хоста не выдаётся за успех", res.ok, false);
        check("перемещённых нет", res.moved.length, 0);
        check("клип остался на прежнем месте", clip.parent === root, true);
        check("создание папки отмечено как отклонённое", res.failed[0].reason, "CREATE_BIN_REJECTED");

        proj.failTransactions = false;

        /* Хост без executeTransaction: план не применяется молча. */
        var naked = { getRootItem: function () { return root; } };
        return organizer.applyLayout(naked, plan, {});
    }).then(function (res2) {
        check("без executeTransaction работа не делается", res2.ok, false);
        check("без executeTransaction отказ зафиксирован", res2.failed.length > 0, true);
        return organizer.applyLayout(proj, { ok: true, moves: [], binsToCreate: [] }, {});
    }).then(function (res3) {
        check("нечего делать — не ошибка", res3.reason, "NOTHING_TO_DO");
        check("нечего делать — успех", res3.ok, true);
    });
}

/* ========================================================================= */
/*
 * Живой UXP асинхронен и на каждый вызов отдаёт НОВУЮ JS-обёртку вокруг того же
 * элемента проекта. Поэтому сравнение по ссылке там не работает, а getItems,
 * getRootItem и getParentBin возвращают промисы. Синхронный мок этого не
 * показывает — значит раскладка обязана быть проверена и в такой форме.
 */
function asyncFacade(node) {
    if (!node) return null;
    var w = {
        _native: node,
        name: node.name,
        type: node.type,
        isBin: node.isBin,
        isFolder: node.isFolder,
        getId: function () { return Promise.resolve(node.nodeId); },
        getParentBin: function () { return Promise.resolve(node.parent ? asyncFacade(node.parent) : null); },
        getItems: function () {
            var kids = (typeof node.getItems === "function") ? node.getItems() : [];
            return Promise.resolve(kids.map(function (k) { return asyncFacade(k); }));
        },
        getMediaFilePath: function () { return Promise.resolve(node.mediaFilePath || ""); }
    };
    if (typeof node.createBinAction === "function") {
        w.createBinAction = function (name, unique) { return node.createBinAction(name, unique); };
        w.createMoveItemAction = function (item, parent) {
            return node.createMoveItemAction(
                item && item._native ? item._native : item,
                parent && parent._native ? parent._native : parent);
        };
    }
    return w;
}

function asyncSuite() {
    group("Асинхронный UXP: промисы и новые обёртки на каждый вызов");

    var mockPpro = new mock.MockPremierePro("25.6.0");
    adapter.setPpro(mockPpro);
    organizer.setPpro(mockPpro);
    organizer.setAdapter(adapter);

    var proj = new mock.MockProject("guid-async", "d:/Project/Edit.prproj", "Edit.prproj");
    var root = proj.getRootItem();
    var clip = new mock.MockClipProjectItem("shotA.mp4", "d:/Project/01_assets/shotA.mp4");
    root.addItem(clip);
    var lost = new mock.MockClipProjectItem("forgotten.mov", "d:/Project/01_assets/forgotten.mov");
    root.addItem(lost);
    var seq = new mock.MockSequence("Intro");
    proj.addSequence(seq);

    var asyncProj = {
        getRootItem: function () { return Promise.resolve(asyncFacade(root)); },
        executeTransaction: function (cb, label) { return proj.executeTransaction(cb, label); }
    };

    var rep = report([
        item({ name: "Intro", classification: "sequence", isSequence: true, binPath: "",
            _projectItem: null, _nativeItem: asyncFacade(seq) }),
        item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", binPath: "",
            usedOnTimeline: true, usedBySequences: ["Intro"], _projectItem: asyncFacade(clip) }),
        item({ name: "forgotten.mov", path: "d:/Project/01_assets/forgotten.mov", binPath: "",
            usedOnTimeline: false, usedBySequences: [], _projectItem: asyncFacade(lost) })
    ]);

    var plan = organizer.planLayout(rep, {});
    check("план на асинхронном хосте построен", plan.stats.moving, 3);

    return organizer.applyLayout(asyncProj, plan, {}).then(function (res) {
        check("асинхронный хост: раскладка удалась", res.ok, true);
        check("асинхронный хост: перемещены все три элемента", res.moved.length, 3);
        check("клип попал в Intro/VIDEO", clip.parent.name, "VIDEO");
        check("родитель VIDEO — Intro", clip.parent.parent.name, "Intro");
        check("забытый файл попал в UNUSED/VIDEO", lost.parent.parent.name, "UNUSED");
        check("секвенция попала в свой бин", seq.parent.name, "Intro");
        check("три транзакции: два уровня папок и перемещения", proj.transactions.length, 3);

        /*
         * Тот же план применяется повторно. Элементы уже на месте, и хост не
         * должен получить ни одного действия: сравнение по ссылке здесь не
         * работает — обёртки каждый раз новые.
         */
        var txBefore = proj.transactions.length;
        return organizer.applyLayout(asyncProj, plan, {}).then(function (second) {
            check("повторное применение ничего не перемещает", second.moved.length, 0);
            check("повторное применение не считается ошибкой", second.ok, true);
            check("повторное применение не открывает новых транзакций", proj.transactions.length, txBefore);
            check("повторное применение не плодит папок", second.binsCreated.length, 0);
        });
    });
}

/* ========================================================================= */
function lyingHostSuite() {
    group("Хост, который отвечает «успешно» и ничего не делает");

    var mockPpro = new mock.MockPremierePro("25.6.0");
    adapter.setPpro(mockPpro);
    organizer.setPpro(mockPpro);

    var proj = new mock.MockProject("guid-lie", "d:/Project/Edit.prproj", "Edit.prproj");
    var root = proj.getRootItem();
    /* Папки уже есть, значит отказ не спишется на их создание. */
    var binIntro = new mock.MockFolderItem("Intro");
    root.addItem(binIntro);
    binIntro.addItem(new mock.MockFolderItem("VIDEO"));
    var clip = new mock.MockClipProjectItem("shotA.mp4", "d:/Project/01_assets/shotA.mp4");
    root.addItem(clip);

    var lyingProj = {
        getRootItem: function () { return root; },
        executeTransaction: function (callback) {
            callback({ empty: false, addAction: function () { return true; } });
            return true; // «сделано», хотя не сделано ничего
        }
    };

    var rep = report([
        item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", binPath: "",
            usedOnTimeline: true, usedBySequences: ["Intro"], _projectItem: clip })
    ]);
    var plan = organizer.planLayout(rep, {});

    return organizer.applyLayout(lyingProj, plan, {}).then(function (res) {
        check("молчаливый отказ хоста не выдаётся за успех", res.ok, false);
        check("перемещённых нет", res.moved.length, 0);
        check("причина — провал проверки результата", res.failed[0].reason, "VERIFY_FAILED");
        check("клип остался в корне", clip.parent === root, true);
    });
}

/* ========================================================================= */
/*
 * Документация UXP описывает createMoveItemAction(item, newParent), но молчит
 * о том, на каком FolderItem его вызывать: на текущем родителе элемента или на
 * папке-получателе. Раскладка обязана работать при любом из двух ответов.
 */
function receiverSuite() {
    group("Приёмник createMoveItemAction: текущий родитель или папка-получатель");

    var mockPpro = new mock.MockPremierePro("25.6.0");
    adapter.setPpro(mockPpro);
    organizer.setPpro(mockPpro);

    /* (1) Текущий родитель действия не даёт — его даёт только получатель. */
    var projA = new mock.MockProject("guid-recv-a", "d:/Project/Edit.prproj", "Edit.prproj");
    var rootA = projA.getRootItem();
    var binIntroA = new mock.MockFolderItem("Intro");
    rootA.addItem(binIntroA);
    var binVideoA = new mock.MockFolderItem("VIDEO");
    binIntroA.addItem(binVideoA);
    var clipA = new mock.MockClipProjectItem("shotA.mp4", "d:/Project/01_assets/shotA.mp4");
    rootA.addItem(clipA);
    rootA.createMoveItemAction = function () { return null; };

    var repA = report([
        item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", binPath: "",
            usedOnTimeline: true, usedBySequences: ["Intro"], _projectItem: clipA })
    ]);
    var planA = organizer.planLayout(repA, {});

    return organizer.applyLayout(projA, planA, {}).then(function (resA) {
        check("действие от получателя: раскладка удалась", resA.ok, true);
        check("действие от получателя: элемент перемещён", resA.moved.length, 1);
        check("действие от получателя: клип лёг в Intro/VIDEO", clipA.parent === binVideoA, true);
        check("пустая попытка не стоила транзакции", projA.transactions.length, 1);

        /* (2) Текущий родитель даёт действие, которое хост не применяет. */
        var projB = new mock.MockProject("guid-recv-b", "d:/Project/Edit.prproj", "Edit.prproj");
        var rootB = projB.getRootItem();
        var binIntroB = new mock.MockFolderItem("Intro");
        rootB.addItem(binIntroB);
        var binVideoB = new mock.MockFolderItem("VIDEO");
        binIntroB.addItem(binVideoB);
        var clipB = new mock.MockClipProjectItem("shotA.mp4", "d:/Project/01_assets/shotA.mp4");
        rootB.addItem(clipB);
        rootB.createMoveItemAction = function () { return { type: "unsupportedMove" }; };

        var repB = report([
            item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", binPath: "",
                usedOnTimeline: true, usedBySequences: ["Intro"], _projectItem: clipB })
        ]);
        var planB = organizer.planLayout(repB, {});

        return organizer.applyLayout(projB, planB, {}).then(function (resB) {
            check("отвергнутое действие не оставляет элемент на месте", resB.ok, true);
            check("перемещение состоялось со второй попытки", resB.moved.length, 1);
            check("вторая попытка положила клип в Intro/VIDEO", clipB.parent === binVideoB, true);
            check("первая попытка отвергнута хостом", projB.transactions[0].applied, 0);
            check("вторая попытка применена", projB.transactions[1].applied, 1);
        });
    });
}

/* ========================================================================= */
/*
 * CompoundAction.addAction по документации возвращает boolean. Отказ не должен
 * сойти за добавленное действие: пустая транзакция отчиталась бы об успехе, а
 * владелец пошёл бы искать перемещения, которых не было.
 */
function addActionRefusedSuite() {
    group("Хост, отвергающий addAction");

    var mockPpro = new mock.MockPremierePro("25.6.0");
    adapter.setPpro(mockPpro);
    organizer.setPpro(mockPpro);

    var proj = new mock.MockProject("guid-refuse", "d:/Project/Edit.prproj", "Edit.prproj");
    var root = proj.getRootItem();
    /* Папки уже есть, значит отказ не спишется на их создание. */
    var binIntro = new mock.MockFolderItem("Intro");
    root.addItem(binIntro);
    binIntro.addItem(new mock.MockFolderItem("VIDEO"));
    var clip = new mock.MockClipProjectItem("shotA.mp4", "d:/Project/01_assets/shotA.mp4");
    root.addItem(clip);

    var refusingProj = {
        getRootItem: function () { return root; },
        executeTransaction: function (callback) {
            callback({ empty: true, addAction: function () { return false; } });
            return true; // «транзакция прошла», хотя ни одно действие не принято
        }
    };

    var rep = report([
        item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", binPath: "",
            usedOnTimeline: true, usedBySequences: ["Intro"], _projectItem: clip })
    ]);
    var plan = organizer.planLayout(rep, {});

    return organizer.applyLayout(refusingProj, plan, {}).then(function (res) {
        check("отказ addAction не выдаётся за успех", res.ok, false);
        check("перемещённых нет", res.moved.length, 0);
        check("причина — отвергнутая транзакция", res.failed[0].reason, "TRANSACTION_REJECTED");
        check("клип остался в корне", clip.parent === root, true);
    });
}

/* ========================================================================= */
/*
 * В живом UXP getRootItem() и getItems() отдают ProjectItem, а createBinAction
 * и createMoveItemAction живут на FolderItem: без приведения этих методов на
 * узле просто нет. Первый прогон в Premiere сообщил «создано папок: 0,
 * не удалось: 172» — раскладка не создала ни одной папки, и все перемещения
 * остались без цели. Мок отдавал готовые MockFolderItem и этого не показывал.
 */
function bareFacade(node, registry) {
    if (!node) return null;
    var isFolder = !!(node.isBin || node.isFolder || typeof node.createBinAction === "function");
    var w = {
        name: node.name,
        isBin: isFolder,
        nodeId: node.nodeId,
        getId: function () { return Promise.resolve(node.nodeId); },
        getParentBin: function () { return node.parent ? bareFacade(node.parent, registry) : null; },
        getItems: function () {
            var kids = (typeof node.getItems === "function") ? node.getItems() : [];
            return Promise.resolve(kids.map(function (k) { return bareFacade(k, registry); }));
        }
    };
    /* Методов папки у обёртки нет намеренно: их должен дать только cast. */
    registry.push({ wrapper: w, node: node, folder: isFolder });
    return w;
}

function castSuite() {
    group("Узлы без методов папки: FolderItem.cast обязателен");

    var registry = [];
    var mockPpro = new mock.MockPremierePro("25.6.0");
    mockPpro.FolderItem = {
        cast: function (x) {
            for (var i = 0; i < registry.length; i++) {
                if (registry[i].wrapper === x) return registry[i].folder ? registry[i].node : null;
            }
            return (x && typeof x.createBinAction === "function") ? x : null;
        }
    };
    organizer.setPpro(mockPpro);
    /* Распознавание бина проверяется отдельно: здесь важны только методы. */
    organizer.setAdapter(null);

    var proj = new mock.MockProject("guid-cast", "d:/Project/Edit.prproj", "Edit.prproj");
    var root = proj.getRootItem();
    var clip = new mock.MockClipProjectItem("shotA.mp4", "d:/Project/01_assets/shotA.mp4");
    root.addItem(clip);
    var lost = new mock.MockClipProjectItem("forgotten.mov", "d:/Project/01_assets/forgotten.mov");
    root.addItem(lost);

    var bareProj = {
        getRootItem: function () { return Promise.resolve(bareFacade(root, registry)); },
        executeTransaction: function (cb, label) { return proj.executeTransaction(cb, label); }
    };

    var rep = report([
        item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", binPath: "",
            usedOnTimeline: true, usedBySequences: ["Intro"], _projectItem: clip }),
        item({ name: "forgotten.mov", path: "d:/Project/01_assets/forgotten.mov", binPath: "",
            usedOnTimeline: false, usedBySequences: [], _projectItem: lost })
    ]);

    var plan = organizer.planLayout(rep, {});
    check("план построен", plan.stats.moving, 2);

    return organizer.applyLayout(bareProj, plan, {}).then(function (res) {
        check("узлы без методов папки не срывают раскладку", res.ok, true);
        check("папки созданы, а не отвергнуты", res.binsCreated.length > 0, true);
        check("перемещены оба элемента", res.moved.length, 2);
        check("клип лёг в Intro/VIDEO", clip.parent.name, "VIDEO");
        check("родитель VIDEO — Intro", clip.parent.parent.name, "Intro");
        check("забытый файл лёг в UNUSED/VIDEO", lost.parent.parent.name, "UNUSED");
        check("ни одного отказа", res.failed.length, 0);
        organizer.setAdapter(adapter);
    });
}

/* ========================================================================= */
/*
 * getId() документирован у ProjectItem и отсутствует у FolderItem. Папка,
 * приведённая к FolderItem ради createBinAction, остаётся без идентификатора,
 * и ключ узла скатывается к имени без пути. Тогда ручная папка VIDEO в корне
 * и целевая «Intro/VIDEO» выглядят одним и тем же бином: перемещение молча
 * пропускается как no-op — ни перемещения, ни отказа, папка стоит нетронутой.
 * Именно это и увидел владелец на своём проекте.
 */
function sameNameBinSuite() {
    group("Одноимённая ручная папка не выдаётся за целевую");

    var views = [];
    function viewOf(node) {
        if (!node) return null;
        for (var v = 0; v < views.length; v++) {
            if (views[v].node === node) return views[v].view;
        }
        var view = {
            name: node.name,
            isBin: true,
            /* Как у настоящего FolderItem: getId здесь нет. */
            getItems: function () {
                var kids = node.getItems();
                return Promise.resolve(kids.map(function (k) {
                    return (k.isBin || typeof k.createBinAction === "function") ? viewOf(k) : k;
                }));
            },
            getParentBin: function () { return node.parent ? viewOf(node.parent) : null; },
            createBinAction: function (n, u) { return node.createBinAction(n, u); },
            createMoveItemAction: function (it, p) {
                return node.createMoveItemAction(it, p && p.__node ? p.__node : p);
            },
            __node: node
        };
        views.push({ node: node, view: view });
        return view;
    }

    var mockPpro = new mock.MockPremierePro("25.6.0");
    mockPpro.FolderItem = {
        cast: function (x) { return (x && typeof x.createBinAction === "function") ? x : null; }
    };
    mockPpro.ProjectItem = {
        cast: function (x) {
            var n = x && x.__node ? x.__node : x;
            if (!n || !n.nodeId) return null;
            return { name: n.name, getId: function () { return n.nodeId; } };
        }
    };
    organizer.setPpro(mockPpro);
    organizer.setAdapter(null);

    var proj = new mock.MockProject("guid-samename", "d:/Project/Edit.prproj", "Edit.prproj");
    var root = proj.getRootItem();
    /* Ручная папка владельца: имя совпадает с именем целевой категории. */
    var manualVideo = new mock.MockFolderItem("VIDEO");
    root.addItem(manualVideo);
    var clip = new mock.MockClipProjectItem("shotA.mp4", "d:/Project/01_assets/shotA.mp4");
    manualVideo.addItem(clip);
    clip.getParentBin = function () { return viewOf(clip.parent); };

    var bareProj = {
        getRootItem: function () { return Promise.resolve(viewOf(root)); },
        executeTransaction: function (cb, label) { return proj.executeTransaction(cb, label); }
    };

    var rep = report([
        item({ name: "shotA.mp4", path: "d:/Project/01_assets/shotA.mp4", binPath: "VIDEO",
            usedOnTimeline: true, usedBySequences: ["Intro"], _projectItem: clip })
    ]);

    var plan = organizer.planLayout(rep, {});
    check("план видит элемент в ручной папке", plan.stats.moving, 1);
    check("цель — папка секвенции, а не корневая VIDEO", plan.moves[0].to, "Intro/VIDEO");

    return organizer.applyLayout(bareProj, plan, {}).then(function (res) {
        check("одноимённая папка не выдана за «уже на месте»", res.moved.length, 1);
        check("раскладка прошла без отказов", res.ok, true);
        check("клип уехал из ручной папки", clip.parent === manualVideo, false);
        check("клип лёг в VIDEO секвенции", clip.parent.name, "VIDEO");
        check("родитель целевой VIDEO — Intro", clip.parent.parent.name, "Intro");
        check("ручная папка осталась в проекте пустой", manualVideo.getItems().length, 0);
        organizer.setAdapter(adapter);
    });
}

/* ========================================================================= */
function markupSuite() {
    group("Разметка панели: вкладка ПОРЯДОК");
    var html = fs.readFileSync(path.join(__dirname, "../premiere/com.pard.defender.uxp/index.html"), "utf8");
    check("вкладка ПОРЯДОК есть в разметке", html.indexOf("data-tab=\"order\"") !== -1, true);
    check("панель вкладки спрятана атрибутом hidden", /id="pane-order"[^>]*hidden/.test(html), true);
    check("кнопка плана есть", html.indexOf("id=\"btn-plan-bins\"") !== -1, true);
    check("кнопка применения есть", html.indexOf("id=\"btn-apply-bins\"") !== -1, true);
    check("настройка ручных папок есть", html.indexOf("id=\"chk-keep-manual\"") !== -1, true);
    check("модуль раскладки подключён", html.indexOf("bin-organizer.js") !== -1, true);

    /* Видимость решает CSS, а не мок разметки: правило читается из файла. */
    var css = fs.readFileSync(path.join(__dirname, "../premiere/com.pard.defender.uxp/styles.css"), "utf8");
    check("hidden сильнее авторского display", /\[hidden\]\s*\{[^}]*display:\s*none\s*!important/.test(css), true);
    var orderDisplays = css.match(/\.order-[a-z-]+\s*\{[^}]*display:[^;]*!important/g);
    check("ни одно правило вкладки не спорит с hidden", orderDisplays, null);

    /*
     * UXP не раскладывает детей блочного контейнера потоком: без явной
     * колонки строки плана рисуются друг поверх друга, а контейнер
     * схлопывается в одну строку. Это и случилось на живой панели, пока
     * набор смотрел только на разметку. Правила читаются из файла.
     */
    function ruleOf(name) {
        var m = css.match(new RegExp("\\" + name + "\\s*\\{([^}]*)\\}"));
        return m ? m[1] : "";
    }
    var containers = [".order-tree", ".order-group", ".order-bin"];
    for (var c = 0; c < containers.length; c++) {
        var body = ruleOf(containers[c]);
        check("контейнер " + containers[c] + " — flex-колонка",
            /display:\s*flex/.test(body) && /flex-direction:\s*column/.test(body), true);
    }
    var rows = [".order-summary", ".order-group-head", ".order-bin-head", ".order-item"];
    for (var r = 0; r < rows.length; r++) {
        var rowBody = ruleOf(rows[r]);
        check("строка " + rows[r] + " объявляет display",
            /display:\s*(block|flex)/.test(rowBody), true);
        check("строка " + rows[r] + " не схлопывается в ноль",
            /min-height:\s*\d/.test(rowBody), true);
    }
}

/* ========================================================================= */

Promise.resolve()
    .then(applySuite)
    .then(asyncSuite)
    .then(lyingHostSuite)
    .then(receiverSuite)
    .then(addActionRefusedSuite)
    .then(failureSuite)
    .then(castSuite)
    .then(sameNameBinSuite)
    .then(markupSuite)
    .then(function () {
        console.log("\nПроверок пройдено: " + passed + ", провалено: " + failed);
        process.exit(failed === 0 ? 0 : 1);
    })
    .catch(function (err) {
        console.log("СБОЙ НАБОРА: " + (err && err.stack ? err.stack : err));
        process.exit(1);
    });
