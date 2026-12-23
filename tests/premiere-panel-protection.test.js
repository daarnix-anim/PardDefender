/*
 * @map role: Исполнение панели Premiere: аудиомаршруты, AE-метки, relink и сбои.
 * @map status: ready
 */
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert");
const engine = require("../premiere/com.pard.defender.uxp/copy-engine");
const organizer = require("../premiere/com.pard.defender.uxp/bin-organizer.js");
let checks = 0;
function check(v, msg) { assert.ok(v, msg); checks++; }
function element() {
    return {
        events: {},
        children: [], textContent: "", style: {}, classList: { add() {}, remove() {} },
        get firstChild() { return this.children[0]; },
        get innerHTML() { return ""; },
        /* Записи в innerHTML считаются: именно они сбрасывают прокрутку. */
        set innerHTML(value) { this.children = []; this.htmlWrites = (this.htmlWrites || 0) + 1; },
        removeChild(el) { this.children.splice(this.children.indexOf(el), 1); },
        appendChild(el) { this.children.push(el); },
        addEventListener(name, fn) { this.events[name] = fn; },
        async click(target) { if (this.disabled) return; if (this.events.click) await this.events.click({ target: target || this }); else if (this.onclick) await this.onclick({ target: target || this }); },
        querySelectorAll() { return []; }, setAttribute() {}, getAttribute() {}
    };
}
function launch(options) {
    const html = fs.readFileSync(path.join(__dirname, "../premiere/com.pard.defender.uxp/index.html"), "utf8");
    const ids = new Set(Array.from(html.matchAll(/id="([^"]+)"/g), m => m[1]));
    const o = options || {}, elements = {}, items = o.items || [{
        id: "audio", path: "d:/Project/03_audio/music/Untitled.wav", name: "Untitled.wav",
        binPath: "Dialogue", classification: "clip", usedOnTimeline: true,
        _projectItem: {}, _nativeItem: {}
    }, {
        id: "image", path: "d:/Project/01_assets/picture.png", name: "picture.png",
        classification: "clip", usedOnTimeline: true,
        crossHost: { isAeProtected: true, sharedInProject: true, canonicalPath: "d:/Project/01_assets/picture.png" }
    }];
    const report = { ok: true, projectSaved: true, workspace: o.workspace || "d:/Project", projectId: "pr-1",
        projectPath: "d:/Project/04_edit/test.prproj", items, stats: {}, diagnostics: o.diagnostics || [] };
    report.aeProtectedItems = o.aeProtectedItems || [];
    report.workspaceIssue = o.workspaceIssue || "";
    const calls = { tasks: [], relinks: [], snapshots: [], saves: 0, reveals: [], audits: [], recoveries: [], layouts: [] };
    const project = { guid: "pr-1", save: async () => { calls.saves++; return true; } };
    const adapter = {
        /*
         * Живой Premiere отдаёт getActiveProject() промисом, поэтому
         * синхронный резолвер там возвращает null. Мок, отвечавший проектом
         * на синхронный вызов, скрывал это: панель говорила «нет открытого
         * проекта» при открытом проекте, а набор был зелёным.
         */
        normalizePath: engine.normalizePath, resolveActiveProjectSync: () => null,
        resolveActiveProject: async () => project,
        identifyProject: () => ({ projectId: o.switched ? "pr-2" : "pr-1", projectPath: report.projectPath }),
        auditMedia: (p, opts, cb) => {
            calls.audits.push(opts);
            if (o.delayFullAudit && opts.timelineOnly === false) {
                calls.finishAudit = () => cb(null, report);
                return;
            }
            cb(null, o.splitAudit && opts.timelineOnly ? Object.assign({}, report, { items: items.filter(it => it.usedOnTimeline) }) : report);
        },
        revealItem: async item => { calls.reveals.push(item); return { ok: true }; }
    };
    const copy = o.realCopy ? engine : Object.assign({}, engine, {
        loadWorkspaceMeta: () => ({}),
        /* Что именно recoverPending удаляет, проверяет premiere-protection.test.js.
         * Здесь проверяется то, что было сломано: его вообще никто не звал. */
        recoverPending: ws => {
            calls.recoveries.push(ws);
            return { recovered: o.recovered || 0, removedParts: [] };
        },
        runQueue: (ws, tasks, opts, cb) => {
            calls.tasks = tasks;
            Promise.resolve().then(() => cb.onDone({ ok: true, results: tasks.map(t => ({
                ok: !o.failCopy, error: o.failCopy ? "fs.lstat: доступ запрещён" : null,
                id: t.id, item: t.item, destPath: t.destPath, sourcePath: t.sourcePath
            })) }));
        },
        relinkClip: async (item, dest, expected) => {
            calls.relinks.push({ dest, expected });
            return o.failRelink ? { ok: false, reason: "test relink failed" } : { ok: true };
        }
    });
    const document = {
        readyState: "complete",
        getElementById(id) { return ids.has(id) ? (elements[id] || (elements[id] = element())) : null; },
        createElement: element, addEventListener() {}
    };
    const sandbox = {
        document, console: o.quiet ? { log() {} } : console, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
        localStorage: { getItem: () => null, setItem() {} },
        PardPremiereAdapter: adapter, PardPremiereCopyEngine: copy,
        PardPremiereDuplicates: o.duplicates || require("../premiere/com.pard.defender.uxp/duplicates.js"),
        /*
         * План строится настоящим модулем, а применение подменяется: здесь
         * проверяется поведение панели — что она показывает, что пишет в
         * журнал и что делает после. Сами перемещения проверяет
         * premiere-bin-organizer.test.js на моке проекта.
         */
        PardPremiereBinOrganizer: Object.assign({}, organizer, {
            applyLayout: async (project, plan) => {
                calls.layouts.push({ project, plan });
                if (o.failLayout) {
                    return { ok: false, reason: "PARTIAL", binsCreated: [], moved: [],
                        failed: [{ id: "v", name: "External.mp4", reason: "VERIFY_FAILED" }] };
                }
                return { ok: true, reason: "", binsCreated: ["Timeline", "Timeline/VIDEO"],
                    moved: plan.moves.map(m => ({ id: m.id, name: m.name, to: m.to })), failed: [] };
            }
        }),
        PardSyncCoordinator: { publishSnapshot: (ws, snap) => calls.snapshots.push(snap), loadSnapshot: () => null },
        require(name) { if (name === "fs") return {}; if (name === "path") return path; throw Error(name); },
        window: { addEventListener() {} }
    };
    if (o.delayFullAudit) sandbox.setTimeout = (fn, ms) => setTimeout(fn, ms === 60000 ? 5 : ms);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../premiere/com.pard.defender.uxp/main.js"), "utf8"), sandbox);
    return { calls, elements, report, api: sandbox.window.PardPremiere };
}
async function finish(panel) {
    for (let i = 0; i < 2000 && panel.api.state.protecting; i++) await new Promise(r => setTimeout(r, 1));
    check(!panel.api.state.protecting, "Busy flag cleared");
}

/*
 * Раскладка получает проект асинхронно, значит флаг занятости поднимается не
 * в обработчике клика, а тиком позже. Ждать «пока занято» нельзя: на момент
 * первой проверки занято ещё не стало, и набор проверит пустой баннер.
 */
async function layoutSettled(panel) {
    for (let i = 0; i < 2000; i++) {
        await new Promise(r => setTimeout(r, 1));
        if (panel.calls.layouts.length > 0 && !panel.api.state.organizing) return;
    }
    check(false, "The layout finished within the wait");
}
(async function () {
    const late = launch({ quiet: true, delayFullAudit: true });
    await late.api.scanDuplicates();
    check(!late.api.state.duplicateScanning && late.elements["duplicates-summary"].textContent.includes("Premiere"),
        "A stalled Premiere audit releases the controls and names the host");
    late.calls.finishAudit();
    await new Promise(resolve => setTimeout(resolve, 0));
    check(!late.api.state.duplicateReport, "Late host callback cannot publish a stale duplicate report");
    let endScan;
    const busy = launch({ quiet: true, duplicates: {
        scanDuplicates(ws, items, copy, cb) { endScan = cb.onDone; }
    } });
    const scanning = busy.api.scanDuplicates();
    await new Promise(resolve => setTimeout(resolve, 0));
    busy.api.protectExternalMedia();
    check(busy.elements["banner-protect-status"].textContent.includes("Дубликаты") && !busy.calls.tasks.length,
        "Protection explains an in-progress duplicate scan on the current tab");
    endScan({ ok: false, errors: [{ message: "IO_TIMEOUT" }], duplicateGroups: [] });
    await scanning;
    check(!busy.api.state.duplicateScanning && !busy.elements["btn-scan-duplicates"].disabled &&
        busy.elements["duplicates-summary"].textContent.includes("IO_TIMEOUT"), "Timeout releases controls and displays failure");
    busy.api.protectExternalMedia();
    await finish(busy);
    check(busy.calls.tasks.length > 0, "Protection works again following the failed search");
    const offline = launch({ quiet: true, items: [{ id: "missing", name: "Old.wav", path: "g:/Old.wav",
        classification: "offline", missing: true, usedOnTimeline: true }] });
    await offline.elements["btn-protect"].click();
    check(offline.elements["banner-protect-status"].textContent.includes("Link Media") &&
        !offline.calls.tasks.length && !offline.calls.saves, "Offline-only projects explain the missing links without saving");
    let p = launch();
    const cards = p.elements["items-list"].children;
    check(JSON.stringify(cards).includes("AE защита"), "Same-path AE media has AE protection badge");
    check(!JSON.stringify(cards).includes("ОБЩИЙ В ПРОЕКТЕ"), "Old shared badge removed");
    await p.elements["btn-protect"].click(); await finish(p);
    check(p.calls.tasks.length === 1, "Internal audio outside its proper role folder is protected");
    check(p.calls.tasks[0].destPath === "d:/Project/03_audio/voice/Untitled.wav", "Dialogue bin wins audio routing");
    check(p.calls.relinks[0].expected === "d:/Project/03_audio/music/Untitled.wav", "Relink checks expected old path");
    check(p.calls.saves === 1, "Project saved after relink");
    check(p.calls.snapshots.some(s => s.items.some(i => i.oldPath === "d:/Project/03_audio/music/Untitled.wav")), "Old audio link retained in shared snapshot");
    p = launch({ failRelink: true }); p.api.protectExternalMedia(); await finish(p);
    check(p.elements["banner-protect-status"].textContent.includes("ошибок"), "Relink failure is not reported as full success");
    check(!p.elements["banner-protect-status"].hidden, "Audit does not erase relink errors");
    p = launch({ failCopy: true }); await p.elements["btn-protect"].click(); await finish(p);
    check(!p.elements["banner-protect-status"].hidden && p.elements["banner-protect-status"].textContent.includes("доступ запрещён"), "Copy error stays visible after audit");
    check(p.calls.relinks.length === 0 && p.calls.saves === 0, "Failed copy never relinks or saves");
    await p.elements["btn-scan"].click();
    check(!p.elements["banner-protect-status"].hidden, "Manual scan also preserves result");
    check(!p.elements["btn-pause-project"] && !p.elements["btn-reload-ui"] && !p.elements["btn-quick-scan"] && !p.elements["btn-scan-dup-pane"], "Duplicate controls absent from real markup");
    await p.elements["items-list"].children[0].click();
    check(p.calls.reveals[0] === p.report.items[0]._projectItem, "Row opens the original ProjectItem, not its ClipProjectItem wrapper");
    await p.elements["items-list"].children[0].click({ tagName: "SELECT" });
    check(p.calls.reveals.length === 1, "Audio role dropdown does not open Source Monitor");
    p = launch({ quiet: true, items: [{ id: "v", name: "External.mp4", path: "e:/Raw/External.mp4",
        classification: "clip", usedOnTimeline: true, _projectItem: {}, _nativeItem: {} }, {
        id: "a", name: "Music.wav", path: "e:/Raw/Music.wav", binPath: "Music",
        classification: "clip", usedOnTimeline: true, _projectItem: {}, _nativeItem: {}
    }, { id: "s", name: "Timeline", classification: "sequence", usedOnTimeline: true }] });
    function view(name, value) { p.elements[name].value = value; p.elements[name].events.change(); }
    function visibleCards() { return p.elements["items-list"].children.filter(el => el.className.includes("media-row")); }
    function rowNames() { return visibleCards().map(row => row.children[0].children[0].textContent).join(","); }
    async function sortBy(column) { await p.elements["sort-" + column].click(); }
    const originalOrder = p.report.items.map(it => it.id).join(",");
    const snapshotsBeforeFilter = p.calls.snapshots.length;
    check(visibleCards()[0].className.includes("media-video") && visibleCards()[1].className.includes("media-audio"), "Media gets subtle type-specific styling");
    /* Состояние файла названо словом, а не только цветом: красный и зелёный
     * кружки на панели шириной 220 px различают не все. */
    check(visibleCards()[0].children.some(cell => String(cell.className || "").includes("cell-status") &&
        cell.textContent === "вне проекта"), "Row says in words what is wrong with the file");
    check(visibleCards()[0].children.some(cell => String(cell.className || "").includes("cell-mark") &&
        cell.textContent === "!"), "The same state has a sign, not just a colour");
    view("items-filter", "sequence");
    check(visibleCards().length === 1 && p.elements["items-visible"].textContent === "1 / 3", "Sequence filter and visible/total counter");
    view("items-filter", "image");
    check(visibleCards().length === 0 && p.elements["items-list"].children[0].textContent.includes("Все типы"), "Empty filter explains how to restore the list");
    check(p.calls.snapshots.length === snapshotsBeforeFilter, "View controls do not write cross-host metadata");
    await p.elements["btn-protect"].click(); await finish(p);
    check(p.calls.tasks.length === 2 && p.calls.relinks.length === 2, "Protection still handles BOTH hidden external video and audio");
    check(p.calls.snapshots.some(s => s.items.some(it => it.itemId === "v" || it.id === "v")), "Hidden media remains in the cross-host snapshot");
    view("items-filter", "all");
    /*
     * Сортировка живёт в шапке таблицы и заменила селект группировки: тот же
     * вопрос «покажи по порядку», но без ряда селектов над списком. Порядок
     * проекта обязан возвращаться, иначе владелец не сможет увидеть список
     * таким, каким его показывает сам Premiere.
     */
    const projectOrderNames = rowNames();
    check(projectOrderNames === "External.mp4,Music.wav,Timeline", "List starts in project order");
    await sortBy("name");
    check(rowNames() === "External.mp4,Music.wav,Timeline" && p.elements["mark-name"].textContent === "▲",
        "Header click sorts by name and says which way");
    await sortBy("name");
    check(rowNames() === "Timeline,Music.wav,External.mp4", "Second click reverses the order");
    await sortBy("bin");
    check(rowNames() === "Music.wav,External.mp4,Timeline", "Folder column sorts by project folder, rootless items last");
    check(p.elements["mark-name"].textContent === "" && p.elements["mark-bin"].textContent === "▲",
        "Only one column is marked at a time");
    await sortBy("status");
    check(rowNames().endsWith("Timeline"), "Status column keeps sequences after real files");
    check(visibleCards().length === 3, "Sorting retains all project items");
    check(p.report.items.map(it => it.id).join(",") === originalOrder, "View ordering never mutates the audit report");
    p.api.triggerAudit();
    check(rowNames().endsWith("Timeline") && p.elements["mark-status"].textContent === "▲",
        "A new scan does not silently reset the chosen order");
    await sortBy("status"); await sortBy("status");
    check(rowNames() === projectOrderNames && p.elements["mark-status"].textContent === "",
        "Third click restores project order");
    check(visibleCards()[0].children[0].children[0].textContent === "External.mp4", "Name is the first cell of a row");
    p.report.projectSaved = false;
    p.api.triggerAudit(); view("items-filter", "audio");
    check(visibleCards().length === 0, "Changing filter cannot reveal stale items of an unsaved project");
    p = launch({ switched: true }); p.api.protectExternalMedia(); await finish(p);
    check(p.calls.relinks.length === 0, "Switching project blocks stale relink");
    // Full button -> real files -> official-style asynchronous relink -> save.
    const temp = fs.mkdtempSync(path.join(require("os").tmpdir(), "pard-panel-protect-"));
    const workspace = path.join(temp, "Проект");
    const sources = ["Ролик из загрузок.mp4", "Main.mp4"].map((name, i) => {
        const source = path.join(temp, name);
        fs.writeFileSync(source, Buffer.alloc(270000 + i, i + 17));
        let current = source;
        return {
            id: "video-" + i, name, path: source, classification: "clip", usedOnTimeline: true,
            _nativeItem: {
                getMediaFilePath: async () => current,
                canChangeMediaPath: async () => true,
                changeMediaFilePath: async (next, override) => {
                    assert.strictEqual(override, false);
                    assert.ok(fs.readFileSync(next).equals(fs.readFileSync(source)));
                    current = next; return true;
                }
            }
        };
    });
    const limitedFs = {};
    ["lstat", "lstatSync", "readFile", "readFileSync", "writeFile", "writeFileSync", "mkdir", "rename", "unlink", "readdir", "readdirSync", "open", "close", "read", "write"].forEach(name => limitedFs[name] = fs[name].bind(fs));
    engine.setFs(limitedFs);
    p = launch({ realCopy: true, workspace, items: sources });
    await p.elements["btn-protect"].click(); await finish(p);
    check(p.calls.saves === 1, "Real two-video protection saves project once");
    for (let i = 0; i < sources.length; i++) {
        const original = path.join(temp, sources[i].name);
        const linked = await sources[i]._nativeItem.getMediaFilePath();
        check(engine.normalizePath(linked).startsWith(engine.normalizePath(workspace) + "/01_assets/"), "MP4 relinked inside assets");
        check(fs.readFileSync(original).equals(fs.readFileSync(linked)), "External MP4 retained and protected copy matches");
    }
    check(!p.elements["banner-protect-status"].hidden && p.elements["banner-protect-status"].textContent.includes("перелинковано 2"), "Full two-video result stays visible");
    const aeCanonical = path.join(workspace, "01_assets", "AE-original.mp4");
    fs.writeFileSync(aeCanonical, "IDENTICAL-DUPLICATES");
    const duplicateItems = ["Timeline.mp4", "Bin-only.mp4"].map((name, i) => {
        const source = path.join(temp, name);
        fs.writeFileSync(source, "IDENTICAL-DUPLICATES");
        let current = source;
        return { id: "dup-" + i, name, path: source, binPath: "Imported/Nested",
            classification: "clip", usedOnTimeline: i === 0, _nativeItem: {
                getMediaFilePath: async () => current, canChangeMediaPath: async () => true,
                changeMediaFilePath: async (next, override) => { assert.strictEqual(override, false); current = next; return true; }
            } };
    });
    p = launch({ quiet: true, realCopy: true, workspace, splitAudit: true, items: duplicateItems,
        aeProtectedItems: [{ canonicalPath: aeCanonical, isAeProtected: true }] });
    check(p.api.state.lastReport.items.length === 1, "Protection audit starts with timeline media only");
    p.api.state.lastReport = null;
    await p.elements["btn-scan-duplicates"].click();
    check(p.calls.audits[p.calls.audits.length - 1].timelineOnly === false, "Duplicates button always requests a fresh full library audit without requiring protection scan");
    const duplicateGroup = p.api.state.duplicatesResult.duplicateGroups[0];
    check(duplicateGroup.projectItemCount === 2 && duplicateGroup.timelineItemCount === 1, "Full library duplicates include unused nested-bin sources");
    check(JSON.stringify(p.elements["duplicates-list"].children).includes("ОРИГИНАЛ AE"), "Verified AE canonical is labelled as the original");
    check(!p.elements["duplicates-summary"].textContent.includes("Освободится"), "UI does not promise disk space after a relink");
    await p.api.executeConsolidation(duplicateGroup, aeCanonical);
    check(p.calls.audits.filter(opts => opts.timelineOnly === false).length >= 3, "Consolidation reaudits the full project before changes and refreshes duplicates afterward");
    check(p.calls.saves === 1, "Consolidation saves the matching Premiere project");
    check(duplicateItems.every(it => engine.normalizePath(it.path) === engine.normalizePath(aeCanonical)), "Both timeline and bin-only sources relink to the existing AE canonical");
    check(p.calls.snapshots.some(s => s.items.some(it => it.id === "dup-1" && it.oldPath && it.contentId)), "Bin-only consolidation links and content identity are published for cross-host reuse");
    check(p.api.state.duplicatesResult.duplicateGroups[0].kind === "project-items" &&
        !JSON.stringify(p.elements["duplicates-list"].children).includes("ОБЪЕДИНИТЬ В ОДИН ФАЙЛ"), "Shared-path project items remain visible without another consolidation action");
    check(!p.api.state.consolidating && !p.api.state.duplicateScanning, "Duplicate busy flags clear after save and refresh");
    p = launch({ quiet: true, diagnostics: ["Одна и та же диагностика клипа"] });
    for (let i = 0; i < 340; i++) p.api.triggerAudit();
    const logLines = p.elements["log-box"].children;
    check(logLines.length === 300, "Visible journal is bounded despite repeated scans");
    check(!logLines.some(line => line.textContent.includes("Одна и та же диагностика клипа")), "Unchanged per-clip diagnostics are not repeated on every scan");
    await p.elements["btn-clear-log"].click();
    check(p.elements["log-box"].children.length === 0, "Clear button removes visible rows");
    const css = fs.readFileSync(path.join(__dirname, "../premiere/com.pard.defender.uxp/styles.css"), "utf8");
    const boxStyle = css.match(/\.log-box\s*\{([^}]+)\}/)[1];
    const lineStyle = css.match(/\.log-line\s*\{([^}]+)\}/)[1];
    check(/display:\s*block/.test(boxStyle) && !/display:\s*flex/.test(boxStyle), "Long journal cannot shrink rows in a fixed-height flex column");
    check(/white-space:\s*pre-wrap/.test(lineStyle) && /line-height:\s*18px/.test(lineStyle), "Multiline errors and file paths have readable spacing");

    /*
     * Компактная раскладка панели. Мок разметки не видит стилей, поэтому всё,
     * что решает CSS - прокрутка, перенос рядов, узкий режим, - читается из
     * самого файла. Раньше панель имела две прокрутки одновременно: своя у
     * списка (max-height: 480px) и общая у корня (min-height: 100vh), а ряд
     * кнопок без flex-wrap просто обрезался на узкой панели.
     */
    const markup = fs.readFileSync(path.join(__dirname, "../premiere/com.pard.defender.uxp/index.html"), "utf8");
    function cssRule(selector) {
        const m = css.match(new RegExp(selector.replace(/[.]/g, "\\.") + "\\s*\\{([^}]*)\\}"));
        return m ? m[1] : "";
    }
    check(/height:\s*100%/.test(cssRule(".panel-root")) && /overflow:\s*hidden/.test(cssRule(".panel-root")),
        "Panel root is the whole panel, so the page itself never scrolls");
    check(/overflow-y:\s*auto/.test(cssRule(".items-list, .duplicates-list, .order-tree")),
        "The list is the one scrolling area");
    check(!/max-height:\s*\d+px/.test(css), "No fixed list height is left to cut the panel in half");
    check(/flex-wrap:\s*wrap/.test(cssRule(".titlebar")) && /flex-wrap:\s*wrap/.test(cssRule(".footbar-group")),
        "Button rows wrap instead of being clipped on a narrow panel");
    check(/flex-shrink:\s*0/.test(cssRule(".footbar")), "Footer cannot be squeezed out by a long list");
    check(markup.indexOf("id=\"btn-protect\"") > markup.indexOf("id=\"items-list\""),
        "The main action lives below the scrolled list, in the pinned footer");
    const narrowCols = css.match(/\.is-narrow\s+\.col-bin[\s\S]{0,240}?\{([^}]*)\}/);
    check(narrowCols && /display:\s*none/.test(narrowCols[1]), "Narrow panel drops the folder and status columns");
    check(!/\.is-narrow[^{]*\{[^}]*display:[^;]*!important/.test(css), "Narrow rules never fight the hidden attribute");
    /*
     * Живая панель Premiere показала то, чего не видно ни в моке разметки, ни
     * в браузере: UXP рисует <button> собственным виджетом и перекрывает
     * авторские background, border и padding, а встроенный <svg> не рисует
     * вовсе - кнопки вышли пустыми кружками. Поэтому шапка, вкладки и
     * заголовки таблицы - div, иконки - знаки шрифта, а button остался там,
     * где нужно состояние disabled.
     */
    const markupBody = markup.replace(/<!--[\s\S]*?-->/g, "");
    check(!/<svg/.test(markupBody), "No inline SVG: the Premiere panel does not render it");
    check(/<div class="tab-btn/.test(markup) && !/<button[^>]*class="[^"]*tab-btn/.test(markup),
        "Tabs are not buttons, so UXP cannot paint them as grey pills");
    check(/<div class="col col-name"/.test(markup) && /<div id="btn-details"/.test(markup),
        "Column headers and the project name are not buttons either");
    check(/<button[^>]*id="btn-protect"/.test(markup) && /<button[^>]*id="btn-apply-bins"[^>]*disabled/.test(markup),
        "Real actions stay buttons, because disabled has to work");
    const menuBlock = markup.slice(markup.indexOf("id=\"menu-more\""), markup.indexOf("id=\"menu-more\"") + 700);
    check(/id="btn-sort-unused"/.test(menuBlock) && /id="btn-relink-ae"/.test(menuBlock),
        "Rare actions sit in the dots menu, not in the footer");

    /* Подвал показывает действие активной вкладки, а меню «…» не остаётся
     * открытым поверх другой вкладки. */
    p = launch({ quiet: true });
    check(p.elements["menu-more"].hidden === true && p.elements["proj-details"].hidden === true,
        "Rare actions and project details start folded");
    await p.elements["btn-details"].click();
    check(p.elements["proj-details"].hidden === false, "The project name unfolds the workspace path and GUID");
    await p.elements["btn-more"].click();
    check(p.elements["menu-more"].hidden === false, "The dots button opens the rare actions");
    await p.elements["btn-more"].click();
    check(p.elements["menu-more"].hidden === true, "The same button closes them");
    await p.elements["btn-more"].click();
    await p.elements["tabs"].click({ getAttribute: () => "duplicates" });
    check(p.elements["foot-duplicates"].hidden === false && p.elements["foot-protect"].hidden === true,
        "Switching tab swaps the action in the pinned footer");
    check(p.elements["menu-more"].hidden === true, "An open menu does not survive a tab switch");

    /*
     * Небезопасная рабочая папка. Ни одна кнопка, которая пишет файлы, не
     * должна ничего сделать: иначе Рабочий стол или «Загрузки» превратятся в
     * дерево ассетов с собственной папкой метаданных.
     */
    p = launch({ quiet: true, workspaceIssue: "Это системная папка, она не может быть рабочей папкой проекта." });
    check(!p.elements["banner-workspace"].hidden, "Unsafe workspace is announced in the panel");
    check(p.elements["banner-workspace"].textContent.includes("системная папка"), "Banner carries the reason from the report");
    check(p.elements["proj-status"].textContent === "ПРОВЕРЬТЕ ПАПКУ", "Status badge names the problem");
    check(p.elements["btn-protect"].disabled === true && p.elements["btn-sort-unused"].disabled === true &&
        p.elements["btn-scan-duplicates"].disabled === true, "Every writing action is disabled");
    check(!p.elements["items-list"].children.some(el => String(el.className || "").includes("media-row")),
        "No media row is listed for an unsafe workspace");

    await p.elements["btn-protect"].click(); await finish(p);
    p.api.protectExternalMedia();
    await p.api.sortUnusedClips();
    await p.api.scanDuplicates();
    await finish(p);
    check(p.calls.tasks.length === 0, "Unsafe workspace never produces a copy task");
    check(p.calls.relinks.length === 0, "Unsafe workspace never relinks a clip");
    check(p.calls.saves === 0, "Unsafe workspace never saves the project");
    check(p.calls.snapshots.length === 0, "No snapshot is written into an unsafe workspace");
    check(!p.api.state.duplicateScanning && !p.api.state.protecting, "Refused actions leave no busy flag behind");
    check(p.elements["banner-protect-status"].textContent.includes("невозможна"), "The refusal says why, not just that nothing happened");
    check(p.calls.recoveries.length === 0, "No journal recovery is attempted in an unsafe workspace");

    /*
     * Откат незавершённого копирования. copy-engine честно писал pending.tsv
     * до первого байта, но recoverPending не вызывался нигде, кроме теста:
     * после падения Premiere посреди копирования .pdpart оставались на диске
     * навсегда. Правило 7 требует не записи журнала, а возможности откатить по
     * нему, так что проверяется вызов, а не наличие функции.
     */
    p = launch({ quiet: true, recovered: 2 });
    check(p.calls.recoveries.length === 1, "First audit recovers the copy journal");
    check(p.calls.recoveries[0] === "d:/Project", "Recovery is scoped to the resolved workspace");
    check(p.elements["log-box"].children.some(line => line.textContent.includes("незавершённых копий: 2")),
        "What the recovery removed is reported in the journal");

    /* Повторный аудит журнал не трогает: он может принадлежать уже идущему
     * проходу этой же сессии. */
    p.api.triggerAudit();
    p.api.triggerAudit();
    check(p.calls.recoveries.length === 1, "Later audits never touch the journal again");

    /* Нечего откатывать - нечего и говорить. */
    p = launch({ quiet: true });
    check(p.calls.recoveries.length === 1, "Recovery still runs when the journal is clean");
    check(!p.elements["log-box"].children.some(line => line.textContent.includes("незавершённых копий")),
        "A clean journal produces no message");

    /*
     * Вкладка ПОРЯДОК. Кнопка раскладки не включается, пока плана нет: иначе
     * владелец нажмёт её вслепую и получит перемещения, которых не видел.
     * Элементы здесь лежат вне бинов и используются на таймлайне, значит план
     * обязан предложить перемещение, а не отчитаться «всё на месте».
     */
    p = launch({ quiet: true, splitAudit: true, items: [{
        id: "v", name: "External.mp4", path: "e:/Raw/External.mp4", binPath: "",
        classification: "clip", usedOnTimeline: true, usedBySequences: ["Timeline"],
        _projectItem: {}, _nativeItem: {}
    }, {
        id: "u", name: "Forgotten.mov", path: "e:/Raw/Forgotten.mov", binPath: "",
        classification: "clip", usedOnTimeline: false, usedBySequences: [],
        _projectItem: {}, _nativeItem: {}
    }, {
        id: "s", name: "Timeline", classification: "sequence", isSequence: true,
        binPath: "", usedOnTimeline: true, _nativeItem: {}
    }] });
    check(p.elements["btn-apply-bins"].disabled !== false, "Layout button stays off until a plan is shown");
    await p.elements["btn-plan-bins"].click();
    /*
     * Обычный отчёт панели собирается с timelineOnly: в нём нет ни секвенций,
     * ни файлов вне таймлайнов. Построить по нему раскладку значит никогда не
     * заполнить UNUSED, поэтому план обязан просить полный аудит.
     */
    check(p.calls.audits.some(o => o && o.timelineOnly === false), "The layout plan asks for a full project audit");
    check(p.api.state.binPlan && p.api.state.binPlan.stats.moving === 3, "The plan covers the sequence, its clip and the forgotten file");
    check(p.elements["btn-apply-bins"].disabled === false, "A plan with moves enables the layout button");
    const scanWithPlan = p.api.scanDuplicates();
    check(p.elements["btn-apply-bins"].disabled, "Layout waits for a duplicate scan");
    await scanWithPlan;
    check(!p.elements["btn-apply-bins"].disabled && !p.api.state.duplicateScanning,
        "Existing plan is actionable after the duplicate scan, including inaccessible paths");
    const preview = JSON.stringify(p.elements["order-tree"].children);
    check(preview.includes("Timeline") && preview.includes("VIDEO"), "The preview names the target bins before anything moves");
    check(preview.includes("UNUSED"), "The forgotten file is shown heading for UNUSED");

    /* План, который не изменился, не перерисовывается: innerHTML сбрасывает
     * прокрутку, и дерево становится непрокручиваемым. */
    const treeWrites = p.elements["order-tree"].htmlWrites;
    check(treeWrites > 0, "Showing the plan draws the preview once");
    await p.elements["btn-plan-bins"].click();
    check(p.elements["order-tree"].htmlWrites === treeWrites, "An unchanged plan is not redrawn");

    /* Применение: панель отдаёт тот план, который показала, и отчитывается по
     * факту — вместе с тем, что всё это отменяется одним Ctrl+Z. */
    const auditsBeforeLayout = p.calls.audits.length;
    await p.elements["btn-apply-bins"].click();
    await finish(p);
    await layoutSettled(p);
    /* Проект ищется асинхронным резолвером: синхронный в живом Premiere
     * возвращает null, и панель объявляла открытый проект отсутствующим. */
    check(!p.elements["banner-order-status"].textContent.includes("Нет открытого проекта"),
        "The open project is found although only the async resolver answers");
    check(p.calls.layouts.length === 1, "The layout runs once per click");
    check(p.calls.layouts[0].plan.stats.moving === 3, "The panel hands over exactly the plan it showed");
    check(p.elements["banner-order-status"].textContent.includes("Разложено элементов: 3"),
        "The result reports what actually moved");
    check(p.elements["banner-order-status"].textContent.includes("Ctrl+Z"), "The owner is told the move is undoable");
    check(p.elements["log-box"].children.some(line => line.textContent.includes("Разложено элементов: 3")),
        "The layout result lands in the journal");
    check(p.calls.audits.length > auditsBeforeLayout, "The project is re-scanned after the layout");
    /* Пересчёт плана после раскладки шёл со своим баннером и затирал итог —
     * ровно то, чем болела защита: результат операции стирало сканирование. */
    check(p.api.state.binReport !== null, "The plan is silently rebuilt after the layout");

    /* Отказ не выдаётся за успех: владелец должен увидеть, что не поехало. */
    p = launch({ quiet: true, splitAudit: true, failLayout: true, items: [{
        id: "v", name: "External.mp4", path: "e:/Raw/External.mp4", binPath: "",
        classification: "clip", usedOnTimeline: true, usedBySequences: ["Timeline"],
        _projectItem: {}, _nativeItem: {}
    }] });
    await p.elements["btn-plan-bins"].click();
    await p.elements["btn-apply-bins"].click();
    await layoutSettled(p);
    check(p.elements["banner-order-status"].textContent.includes("не удалось: 1"), "A failed move is reported, not hidden");
    check(p.elements["log-box"].children.some(line => line.textContent.includes("VERIFY_FAILED")),
        "Why it failed is written down");

    /* Кнопка применения без плана не перемещает ничего, а строит план. */
    p = launch({ quiet: true, splitAudit: true });
    await p.elements["btn-apply-bins"].click();
    check(p.calls.layouts.length === 0, "Apply without a plan moves nothing");
    check(p.api.state.binPlan !== null, "Apply without a plan builds one first");

    console.log("Итоги: пройдено " + checks + ", провалено 0");
})().catch(e => { console.error(e); process.exitCode = 1; });
