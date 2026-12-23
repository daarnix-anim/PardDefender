/*
 * PardDefender - Premiere Pro UXP Plugin Main Controller
 *
 * @map role: UI-контроллер панели Premiere Pro UXP: вкладки «Защита», «Дубликаты», «Порядок»
 *           и «Журнал», таблица элементов с сортировкой по шапке, узкий режим панели,
 *           копирование внешних медиа в workspace с перелинковкой, поиск дубликатов,
 *           раскладка панели проекта по папкам и журнал операций.
 * @map status: ready
 *
 * Strictly enforces zero deletions of original files and no removal of project items.
 */
(function () {
    "use strict";

    var fs = null;
    var path = null;
    try { fs = require("fs"); } catch (e) {}
    try { path = require("path"); } catch (e) {}

    var el = {
        version: document.getElementById("version"),
        projTitle: document.getElementById("proj-title"),
        projStatus: document.getElementById("proj-status"),
        projWorkspace: document.getElementById("proj-workspace"),
        projGuid: document.getElementById("proj-guid"),
        btnScan: document.getElementById("btn-scan"),
        btnPauseUi: document.getElementById("btn-pause-ui"),
        btnProtect: document.getElementById("btn-protect"),
        btnSortUnused: document.getElementById("btn-sort-unused"),
        btnRelinkAe: document.getElementById("btn-relink-ae"),
        scanIndicator: document.getElementById("scan-indicator"),
        bannerAeDetected: document.getElementById("banner-ae-detected"),
        bannerProtectStatus: document.getElementById("banner-protect-status"),
        statClips: document.getElementById("stat-clips"),
        statSeqs: document.getElementById("stat-seqs"),
        statOffline: document.getElementById("stat-offline"),
        statGen: document.getElementById("stat-gen"),
        bannerNoProject: document.getElementById("banner-no-project"),
        bannerUnsaved: document.getElementById("banner-unsaved"),
        bannerWorkspace: document.getElementById("banner-workspace"),
        itemsCount: document.getElementById("items-count"),
        itemsList: document.getElementById("items-list"),
        itemsFilter: document.getElementById("items-filter"),
        itemsVisible: document.getElementById("items-visible"),
        sortName: document.getElementById("sort-name"),
        sortBin: document.getElementById("sort-bin"),
        sortStatus: document.getElementById("sort-status"),
        markName: document.getElementById("mark-name"),
        markBin: document.getElementById("mark-bin"),
        markStatus: document.getElementById("mark-status"),

        app: document.getElementById("app"),
        tabs: document.getElementById("tabs"),
        badgeDuplicates: document.getElementById("badge-duplicates"),
        btnDetails: document.getElementById("btn-details"),
        caretDetails: document.getElementById("caret-details"),
        projDetails: document.getElementById("proj-details"),
        btnMore: document.getElementById("btn-more"),
        menuMore: document.getElementById("menu-more"),
        footProtect: document.getElementById("foot-protect"),
        footDuplicates: document.getElementById("foot-duplicates"),
        footOrder: document.getElementById("foot-order"),
        footLog: document.getElementById("foot-log"),
        paneProtect: document.getElementById("pane-protect"),
        paneDuplicates: document.getElementById("pane-duplicates"),
        paneOrder: document.getElementById("pane-order"),
        paneLog: document.getElementById("pane-log"),

        btnPlanBins: document.getElementById("btn-plan-bins"),
        btnApplyBins: document.getElementById("btn-apply-bins"),
        chkKeepManual: document.getElementById("chk-keep-manual"),
        bannerOrderStatus: document.getElementById("banner-order-status"),
        orderTree: document.getElementById("order-tree"),
        orderCount: document.getElementById("order-count"),

        btnScanDuplicates: document.getElementById("btn-scan-duplicates"),
        duplicatesProgressBox: document.getElementById("duplicates-progress-box"),
        duplicatesProgressStats: document.getElementById("duplicates-progress-stats"),
        duplicatesProgressFill: document.getElementById("duplicates-progress-fill"),
        duplicatesSummary: document.getElementById("duplicates-summary"),
        duplicatesList: document.getElementById("duplicates-list"),
        logBox: document.getElementById("log-box"),
        btnClearLog: document.getElementById("btn-clear-log")
    };

    var state = {
        scanning: false,
        protecting: false,
        userPaused: false,
        lastReport: null,
        itemsFilter: "all",
        /* Сортировка таблицы: пустой ключ - порядок панели проекта. */
        itemsSort: { key: "", dir: 1 },
        /* Узкий режим панели и раскрытые детали проекта - состояние сессии,
         * а не настройка проекта. */
        narrow: null,
        detailsOpen: false,
        /* Строки, где владелец сейчас переспрашивает тип звука. */
        roleEditing: {},
        lastDiagnosticsKey: "",
        activeTab: "protect",
        duplicatesResult: null,
        duplicateReport: null,
        duplicateScanning: false,
        consolidating: false,
        canonicalOverrides: {},
        protectionLinks: {},
        consolidationArmedGroup: null,
        consolidationArmedUntil: 0,
        /* Раскладка панели проекта по папкам: план, отчёт, подпись и занятость. */
        binPlan: null,
        binReport: null,
        binTreeSignature: "",
        binPlanning: false,
        organizing: false,
        /* Рабочие папки, для которых откат незавершённого копирования уже
         * сделан в этой сессии. Один раз на папку, а не на каждый аудит. */
        recoveredWorkspaces: {}
    };

    function showProtectBanner(text, kind) {
        if (!el.bannerProtectStatus) return;
        if (!text) {
            el.bannerProtectStatus.hidden = true;
            return;
        }
        el.bannerProtectStatus.hidden = false;
        var cls = "alert-banner " + (kind === "good" ? "alert-good" : (kind === "bad" ? "alert-bad" : (kind === "warn" ? "alert-warn" : "alert-info")));
        el.bannerProtectStatus.className = cls;
        el.bannerProtectStatus.textContent = text;
    }

    function audioRoleKey(item, report) {
        return "pard.audioRole:" + report.workspace + ":" + report.projectId + ":" + item.path;
    }

    function protectionRoute(item, report) {
        if (PardPremiereCopyEngine.isAudio(item)) {
            try { item.audioRole = localStorage.getItem(audioRoleKey(item, report)) || item.audioRole; } catch (ignore) {}
        }
        return PardPremiereCopyEngine.resolveDestination(item, report.workspace,
            PardPremiereCopyEngine.loadWorkspaceMeta(report.workspace));
    }

    function needsProtection(item, report) {
        if (!PardPremiereCopyEngine.isInProjectMediaFolder(item.path, report.workspace)) return true;
        if (!PardPremiereCopyEngine.isAudio(item)) return !!(item.crossHost && item.crossHost.canRelink);
        var route = protectionRoute(item, report);
        // Unclassified internal audio stays put until the owner selects its role.
        return !route.needsAudioRole &&
            PardPremiereAdapter.normalizePath(item.path).toLowerCase() !== route.destPath.toLowerCase();
    }

    function log(msg, kind) {
        try { console.log("[PardDefender " + (kind || "info") + "]", msg); } catch (eLog) {}
        if (el.logBox) {
            var line = document.createElement("div");
            line.className = "log-line " + (kind || "neutral");
            var time = new Date().toTimeString().split(" ")[0];
            line.textContent = "[" + time + "] " + msg;
            el.logBox.appendChild(line);
            // Bound the visible journal without discarding the on-disk session log.
            while (el.logBox.children.length > 300) el.logBox.removeChild(el.logBox.firstChild);
            el.logBox.scrollTop = el.logBox.scrollHeight;
        }
        try {
            var ws = state.lastReport && state.lastReport.workspace;
            if (ws && fs && typeof fs.writeFileSync === "function") {
                var sessLog = ws.replace(/\\/g, "/") + "/.parddefender/session.log";
                var timeIso = new Date().toISOString();
                fs.writeFileSync(sessLog, "[" + timeIso + "] [" + (kind || "info") + "] " + msg + "\n", { encoding: "utf-8", flag: "a" });
            }
        } catch (eFsLog) {}
    }

    function showTab(tabName) {
        state.activeTab = tabName;
        var tabBtns = el.tabs ? el.tabs.querySelectorAll(".tab-btn") : [];
        for (var i = 0; i < tabBtns.length; i++) {
            var btn = tabBtns[i];
            if (btn.getAttribute("data-tab") === tabName) {
                btn.classList.add("is-active");
            } else {
                btn.classList.remove("is-active");
            }
        }

        if (el.paneProtect) el.paneProtect.hidden = (tabName !== "protect");
        if (el.paneDuplicates) el.paneDuplicates.hidden = (tabName !== "duplicates");
        if (el.paneOrder) el.paneOrder.hidden = (tabName !== "order");
        if (el.paneLog) el.paneLog.hidden = (tabName !== "log");

        /* Подвал закреплён, поэтому главное действие в нём всегда от активной
         * вкладки: иначе кнопка «Защитить» висела бы под списком дубликатов. */
        if (el.footProtect) el.footProtect.hidden = (tabName !== "protect");
        if (el.footDuplicates) el.footDuplicates.hidden = (tabName !== "duplicates");
        if (el.footOrder) el.footOrder.hidden = (tabName !== "order");
        if (el.footLog) el.footLog.hidden = (tabName !== "log");
        closeMoreMenu();
    }

    /* Редкие действия вкладки «Защита» лежат в меню «…» подвала. Меню - часть
     * разметки, а не создаётся заново: переписывать его содержимое на каждый
     * показ значило бы терять обработчики кнопок. */
    function closeMoreMenu() {
        if (el.menuMore) el.menuMore.hidden = true;
    }

    function toggleMoreMenu() {
        if (!el.menuMore) return;
        el.menuMore.hidden = !el.menuMore.hidden;
    }

    function setDetailsOpen(open) {
        state.detailsOpen = !!open;
        if (el.projDetails) el.projDetails.hidden = !state.detailsOpen;
        /* Треугольник — знак шрифта: встроенный SVG панель Premiere не рисует. */
        if (el.caretDetails) el.caretDetails.textContent = state.detailsOpen ? "▾" : "▸";
    }

    /*
     * В UXP нет контейнерных запросов, а медиа-запросы говорят о размере окна
     * приложения, не панели. Поэтому ширину панель измеряет сама и ставит
     * класс на корень. Класс переставляется только когда режим действительно
     * сменился: перестановка на каждом тике ресайза перерисовывала бы панель
     * впустую.
     */
    function applyWidthClass() {
        if (!el.app || !el.app.classList) return;
        /* Панель - отдельный webview, поэтому innerWidth честно описывает её
         * саму и годится, если UXP не отдал метрики элемента. */
        var width = el.app.clientWidth || (typeof window !== "undefined" ? (window.innerWidth || 0) : 0);
        if (!width) return;
        var narrow = width < 260;
        if (narrow === state.narrow) return;
        state.narrow = narrow;
        if (narrow) el.app.classList.add("is-narrow");
        else el.app.classList.remove("is-narrow");
    }

    /*
     * Небезопасная рабочая папка - Рабочий стол, Загрузки, профиль, системная
     * папка. Отчёт в этом случае приходит без элементов, но каждое действие,
     * меняющее файлы, спрашивает отдельно: пустой список и запрет - разные
     * вещи, и владельцу надо сказать, что именно не так.
     */
    function workspaceBlocked(report, action) {
        var issue = report && report.workspaceIssue;
        if (!issue) return false;
        var msg = action + " невозможна: " + issue;
        log(msg, "bad");
        showProtectBanner(msg, "bad");
        return true;
    }

    function render(report) {
        /* Событие resize в UXP приходит не всегда, а аудит - каждые несколько
         * секунд. Класс переставляется только при смене режима, так что это
         * не перерисовка «на всякий случай». */
        applyWidthClass();
        if (el.bannerWorkspace) el.bannerWorkspace.hidden = true;
        if (!report || !report.ok) {
            if (report && report.error === "NO_ACTIVE_PROJECT") {
                el.bannerNoProject.hidden = false;
                el.bannerUnsaved.hidden = true;
                el.projTitle.textContent = "Нет открытого проекта";
                el.projStatus.textContent = "НЕТ ПРОЕКТА";
                el.projStatus.className = "status-badge";
                el.projWorkspace.textContent = "—";
                el.projGuid.textContent = "—";
                if (el.btnProtect) el.btnProtect.disabled = true;
            } else {
                el.bannerNoProject.hidden = true;
                el.bannerUnsaved.hidden = true;
                el.projTitle.textContent = "Ошибка аудита";
                el.projStatus.textContent = "ОШИБКА";
                el.projStatus.className = "status-badge";
                if (el.btnProtect) el.btnProtect.disabled = true;
            }
            updateStats({ clips: 0, sequences: 0, offline: 0, generated: 0, totalItems: 0 });
            renderItems([], report);
            return;
        }

        el.bannerNoProject.hidden = true;

        if (!report.projectSaved) {
            el.bannerUnsaved.hidden = false;
            el.projTitle.textContent = report.projectName || "Без названия";
            el.projStatus.textContent = "НЕ СОХРАНЁН";
            el.projStatus.className = "status-badge unsaved";
            el.projWorkspace.textContent = "— (требуется сохранение)";
            el.projGuid.textContent = report.projectId || "—";
            if (el.btnProtect) el.btnProtect.disabled = true;
            updateStats(report.stats || {});
            renderItems([], report);
            return;
        }

        el.bannerUnsaved.hidden = true;

        /*
         * Папка есть, но она не может быть рабочей. Ни одной кнопки, которая
         * пишет файлы: иначе Рабочий стол или «Загрузки» превратятся в дерево
         * ассетов с собственной папкой метаданных.
         */
        if (report.workspaceIssue) {
            if (el.bannerWorkspace) {
                el.bannerWorkspace.textContent = report.workspaceIssue +
                    " Сохраните проект в отдельную папку проекта и просканируйте заново.";
                el.bannerWorkspace.hidden = false;
            }
            el.projTitle.textContent = report.projectName || "Проект";
            el.projStatus.textContent = "ПРОВЕРЬТЕ ПАПКУ";
            el.projStatus.className = "status-badge unsaved";
            el.projWorkspace.textContent = report.workspace || "—";
            el.projWorkspace.title = report.workspaceIssue;
            el.projGuid.textContent = report.projectId || "—";
            if (el.btnProtect) el.btnProtect.disabled = true;
            if (el.btnSortUnused) el.btnSortUnused.disabled = true;
            if (el.btnRelinkAe) el.btnRelinkAe.hidden = true;
            if (el.btnScanDuplicates) el.btnScanDuplicates.disabled = true;
            updateStats(report.stats || {});
            renderItems([], report);
            return;
        }

        if (el.btnSortUnused) el.btnSortUnused.disabled = false;
        if (el.btnScanDuplicates) el.btnScanDuplicates.disabled = state.duplicateScanning === true;
        el.projTitle.textContent = (report.projectPath ? report.projectPath.substring(report.projectPath.lastIndexOf("/") + 1) : "Проект");
        if (state.userPaused) {
            el.projStatus.textContent = "ПАУЗА";
            el.projStatus.className = "status-badge paused";
        } else {
            el.projStatus.textContent = "СОХРАНЁН";
            el.projStatus.className = "status-badge saved";
        }
        el.projWorkspace.textContent = report.workspace || "—";
        el.projWorkspace.title = report.workspace || "";
        el.projGuid.textContent = report.projectId || "—";
        if (el.btnProtect) el.btnProtect.disabled = false;

        updateStats(report.stats || {});
        renderItems(report.items || [], report);

        var relinkableAeCount = 0;
        var externalCount = 0;
        var repItems = report.items || [];
        var normWs = report.workspace ? PardPremiereAdapter.normalizePath(report.workspace) : "";
        for (var k = 0; k < repItems.length; k++) {
            var it = repItems[k];
            if (it.crossHost && it.crossHost.canRelink && it.crossHost.canonicalPath) {
                if (it.usedOnTimeline === true) {
                    relinkableAeCount++;
                }
            }
            if (it.classification === "clip" && it.path && !it.missing && it.usedOnTimeline === true) {
                var pNorm = PardPremiereAdapter.normalizePath(it.path);
                var isInternal = typeof PardPremiereCopyEngine !== "undefined" && PardPremiereCopyEngine.isInProjectMediaFolder
                    ? PardPremiereCopyEngine.isInProjectMediaFolder(pNorm, normWs)
                    : (pNorm.indexOf(normWs + "/") === 0);
                if (needsProtection(it, report)) {
                    externalCount++;
                }
            }
        }

        var unusedCount = 0;
        for (var uc = 0; uc < repItems.length; uc++) {
            var uIt = repItems[uc];
            if (uIt.classification === "clip" && uIt.path && !uIt.missing && uIt.usedOnTimeline === false) {
                unusedCount++;
            }
        }

        if (el.btnProtect) {
            // Offline clips need an explanation even when there is nothing to copy.
            el.btnProtect.disabled = externalCount === 0 && !repItems.some(offlineOnTimeline);
            if (externalCount > 0) {
                el.btnProtect.textContent = "Защитить (" + externalCount + ")";
            } else {
                el.btnProtect.textContent = "Защитить";
            }
        }

        if (el.btnSortUnused) {
            el.btnSortUnused.disabled = (unusedCount === 0);
            if (unusedCount > 0) {
                el.btnSortUnused.textContent = "В папку UNUSED (" + unusedCount + ")";
            } else {
                el.btnSortUnused.textContent = "В папку UNUSED";
            }
        }

        if (el.btnRelinkAe) {
            if (relinkableAeCount > 0) {
                el.btnRelinkAe.hidden = false;
                el.btnRelinkAe.textContent = "Перелинковать на медиа AE (" + relinkableAeCount + ")";
            } else {
                el.btnRelinkAe.hidden = true;
            }
        }
        if (el.bannerAeDetected) {
            if (relinkableAeCount > 0) {
                el.bannerAeDetected.hidden = false;
                el.bannerAeDetected.textContent = "Обнаружено файлов под защитой After Effects: " + relinkableAeCount + ". Откройте «…» в подвале панели и нажмите «Перелинковать на медиа AE», чтобы подключить их без повторного копирования.";
            } else {
                el.bannerAeDetected.hidden = true;
            }
        }

        if (Array.isArray(report.diagnostics) && report.diagnostics.length > 0) {
            var diagnosticsKey = report.projectId + ":" + JSON.stringify(report.diagnostics);
            if (diagnosticsKey !== state.lastDiagnosticsKey) {
                state.lastDiagnosticsKey = diagnosticsKey;
                for (var d = 0; d < report.diagnostics.length; d++) {
                    log(report.diagnostics[d], "neutral");
                }
            }
        }

        publishMediaSnapshot(report);
    }

    function publishMediaSnapshot(report) {
        if (!report || !report.workspace || !report.projectId) return;
        /* Снапшот живёт в <workspace>/.parddefender - на Рабочем столе этой
         * папки быть не должно. */
        if (report.workspaceIssue) return;
        var coord = (typeof PardSyncCoordinator !== "undefined") ? PardSyncCoordinator : null;
        if (!coord) {
            try { coord = require("./sync-coordinator.js"); } catch (eC) {}
        }
        if (!coord || typeof coord.publishSnapshot !== "function") return;

        var rawItems = report.items || [];
        var previous = coord.loadSnapshot ? coord.loadSnapshot(report.workspace, report.projectId) : null;
        var previousById = {};
        ((previous && previous.items) || []).forEach(function (it) { previousById[it.id] = it; });
        var snapItems = [];
        for (var si = 0; si < rawItems.length; si++) {
            var sIt = rawItems[si];
            var canonicalP = sIt.path;
            if (canonicalP) {
                var link = state.protectionLinks[report.projectId + ":" + sIt.id] || previousById[sIt.id];
                var sameLink = link && link.path === canonicalP;
                snapItems.push({
                    id: sIt.id,
                    key: sIt.key || ("p" + sIt.id),
                    name: sIt.name || "",
                    path: canonicalP,
                    oldPath: sameLink ? link.oldPath : sIt.oldPath,
                    contentId: sameLink ? (link.contentId || "") : (sIt.contentId || ""),
                    size: sIt.size || 0,
                    classification: sIt.classification || "clip",
                    forAfterEffects: true,
                    protected: PardPremiereCopyEngine.isInProjectMediaFolder(canonicalP, report.workspace)
                });
            }
        }

        try {
            return Promise.resolve(coord.publishSnapshot(report.workspace, {
                projectId: report.projectId,
                host: "premiere",
                projectName: report.projectName || "PremierePro",
                projectPath: report.projectPath || "",
                items: snapItems
            })).then(function (saved) {
                if (saved === false) throw new Error("Запись снимка отклонена");
            }).catch(function (error) {
                log("Не удалось сохранить данные синхронизации с AE: " + error.message, "bad");
            });
        } catch (eSnap) {
            log("Не удалось сохранить данные синхронизации с AE: " + eSnap.message, "bad");
        }
    }

    function updateStats(stats) {
        var s = stats || {};
        if (el.statClips) el.statClips.textContent = String(typeof s.clips === "number" ? s.clips : (parseInt(s.clips, 10) || 0));
        if (el.statSeqs) el.statSeqs.textContent = String(typeof s.sequences === "number" ? s.sequences : (parseInt(s.sequences, 10) || 0));
        if (el.statOffline) el.statOffline.textContent = String(typeof s.offline === "number" ? s.offline : (parseInt(s.offline, 10) || 0));
        if (el.statGen) el.statGen.textContent = String(typeof s.generated === "number" ? s.generated : (parseInt(s.generated, 10) || 0));
        if (el.itemsCount) el.itemsCount.textContent = String(typeof s.totalItems === "number" ? s.totalItems : (parseInt(s.totalItems, 10) || 0));
    }

    var MEDIA_LABELS = { video: "Видео", image: "Изображения", audio: "Аудио",
        sequence: "Секвенции", other: "Другие" };

    var AUDIO_ROLE_LABELS = { voice: "голос", music: "музыка", sfx: "SFX" };

    function mediaFormat(item) {
        if (item.classification === "sequence") return "";
        var match = /\.([^./\\]+)$/.exec(item.path || item.name || "");
        return match ? match[1].toLowerCase() : "";
    }

    function mediaType(item) {
        if (item.classification === "sequence") return "sequence";
        if (PardPremiereCopyEngine.isAudio(item)) return "audio";
        var ext = mediaFormat(item);
        if (/^(mp4|mov|avi|mxf|mkv|webm|m4v|mpg|mpeg|mpe|mts|m2ts|r3d|braw|wmv|dv|m2v|qt|ari|arri)$/.test(ext)) return "video";
        if (/^(png|jpe?g|tiff?|exr|dpx|gif|bmp|webp|psd|psb|ai|svg|eps|tga|cin|hdr|heic|heif|avif)$/.test(ext)) return "image";
        return "other";
    }

    /*
     * Состояние файла - один ответ на вопрос «что с ним не так». Он же стоит в
     * колонке СТАТУС, он же задаёт знак и цвет, по нему же сортирует шапка
     * таблицы. Порядок проверок - от важного к обычному: пропавший файл
     * важнее, чем «лежит не там».
     */
    function itemState(item, report) {
        if (item.classification === "sequence" || item.isSequence) {
            return { key: "sequence", label: "секвенция", mark: "S", cls: "state-sequence",
                hint: "Секвенция проекта: файла на диске у неё нет" };
        }
        if (item.missing || item.classification === "offline") {
            return { key: "offline", label: "offline", mark: "✕", cls: "state-offline",
                hint: "Файл не найден на диске" };
        }
        if (item.classification === "generated") {
            return { key: "generated", label: "generated", mark: "G", cls: "state-generated",
                hint: "Элемент создан самим Premiere, файла на диске нет" };
        }
        if (!item.path) {
            return { key: "nopath", label: "—", mark: "", cls: "", hint: "" };
        }
        if (item.crossHost && item.crossHost.isAeProtected) {
            return { key: "ae", label: "AE защита", mark: "AE", cls: "state-ae",
                hint: "Файл уже защищён в After Effects: " + (item.crossHost.canonicalPath || "") };
        }
        var ws = report && report.workspace ? report.workspace : "";
        if (!ws) return { key: "unknown", label: "—", mark: "", cls: "", hint: "" };
        var inProject = (typeof PardPremiereCopyEngine !== "undefined" && PardPremiereCopyEngine.isInProjectMediaFolder)
            ? PardPremiereCopyEngine.isInProjectMediaFolder(PardPremiereAdapter.normalizePath(item.path), PardPremiereAdapter.normalizePath(ws))
            : (PardPremiereAdapter.normalizePath(item.path).indexOf(PardPremiereAdapter.normalizePath(ws) + "/") === 0);
        if (!inProject) {
            return { key: "external", label: "вне проекта", mark: "!", cls: "state-external",
                hint: "Файл лежит вне рабочей папки проекта" };
        }
        if (PardPremiereCopyEngine.isAudio(item)) {
            var route = null;
            try { route = protectionRoute(item, report); } catch (eRoute) { route = null; }
            if (route && route.needsAudioRole) {
                return { key: "role", label: "тип звука?", mark: "?", cls: "state-role",
                    hint: "Выберите тип звука: от него зависит папка защиты" };
            }
        }
        return { key: "internal", label: "в проекте", mark: "✓", cls: "state-internal",
            hint: "Файл в рабочей папке проекта" };
    }

    /*
     * Сортировка живёт в шапке таблицы, поэтому отдельного селекта
     * группировки больше нет. Щелчок по заголовку - по возрастанию, второй -
     * по убыванию, третий возвращает порядок панели проекта.
     *
     * report.items не трогается никогда: защита и снимки для AE работают по
     * полному списку в исходном порядке.
     */
    var STATE_ORDER = { offline: 0, role: 1, external: 2, ae: 3, internal: 4,
        generated: 5, sequence: 6, nopath: 7, unknown: 8 };

    function sortKeyOf(item, key, report) {
        if (key === "bin") return String(item.binPath || "￿").toLowerCase();
        if (key === "status") {
            var rank = STATE_ORDER[itemState(item, report).key];
            return (typeof rank === "number" ? rank : 9) + ":" + String(item.name || "").toLowerCase();
        }
        return String(item.name || "").toLowerCase();
    }

    function applySort(items, report) {
        if (!state.itemsSort.key) return items;
        var key = state.itemsSort.key;
        var dir = state.itemsSort.dir;
        var decorated = items.map(function (item, index) {
            return { item: item, index: index, sortKey: sortKeyOf(item, key, report) };
        });
        decorated.sort(function (a, b) {
            var cmp = String(a.sortKey).localeCompare(String(b.sortKey));
            return cmp ? cmp * dir : a.index - b.index;
        });
        return decorated.map(function (entry) { return entry.item; });
    }

    function renderSortMarks() {
        var keys = ["name", "bin", "status"];
        var marks = { name: el.markName, bin: el.markBin, status: el.markStatus };
        var cols = { name: el.sortName, bin: el.sortBin, status: el.sortStatus };
        for (var i = 0; i < keys.length; i++) {
            var active = state.itemsSort.key === keys[i];
            if (marks[keys[i]]) {
                marks[keys[i]].textContent = active ? (state.itemsSort.dir > 0 ? "▲" : "▼") : "";
            }
            if (cols[keys[i]] && cols[keys[i]].classList) {
                if (active) cols[keys[i]].classList.add("is-sorted");
                else cols[keys[i]].classList.remove("is-sorted");
            }
        }
    }

    function visibleReportItems() {
        var r = state.lastReport;
        return (r && r.ok && r.projectSaved && !r.workspaceIssue) ? (r.items || []) : [];
    }

    function toggleSort(key) {
        if (state.itemsSort.key !== key) state.itemsSort = { key: key, dir: 1 };
        else if (state.itemsSort.dir > 0) state.itemsSort = { key: key, dir: -1 };
        else state.itemsSort = { key: "", dir: 1 };
        renderSortMarks();
        if (el.itemsList) el.itemsList.scrollTop = 0;
        renderItems(visibleReportItems(), state.lastReport);
    }

    function renderItems(items, report) {
        var all = items || [];
        report = report || state.lastReport || {};
        // Never sort or filter report.items: protection and snapshots need ALL media.
        items = all.filter(function (item) { return state.itemsFilter === "all" || mediaType(item) === state.itemsFilter; });
        el.itemsVisible.textContent = items.length + " / " + all.length;
        items = applySort(items, report);
        var scroll = el.itemsList.scrollTop || 0;
        el.itemsList.innerHTML = "";
        if (!items || items.length === 0) {
            var empty = document.createElement("div");
            empty.className = "empty-state";
            empty.textContent = all.length ? "Нет элементов этого типа. Выберите «Все типы»." : "В проекте не найдено подходящих элементов медиа.";
            el.itemsList.appendChild(empty);
            return;
        }

        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            var st = itemState(item, report);
            var row = document.createElement("div");
            row.className = "media-row media-" + mediaType(item) +
                (i % 2 === 1 ? " is-odd" : "") +
                (item.usedOnTimeline === false ? " is-offtimeline" : "");
            /* Строка высотой 20 px не вмещает путь, папку проекта и причину
             * состояния. Всё это уходит в подсказку, а не в третью строку. */
            row.title = MEDIA_LABELS[mediaType(item)] + " · " + (item.path || item.name || "") +
                (item.binPath ? "\nПапка проекта: " + item.binPath : "") +
                (st.hint ? "\n" + st.hint : "") +
                (item.usedOnTimeline === false ? "\nНе используется ни на одном таймлайне" : "") +
                "\nЩелчок открывает элемент в мониторе «Источник»";

            (function (it) {
                row.addEventListener("click", async function (event) {
                    if (event && event.target && /^(SELECT|OPTION|BUTTON)$/i.test(event.target.tagName || "")) return;
                    if (typeof PardPremiereAdapter === "undefined" || !PardPremiereAdapter.revealItem) return;
                    var result = await PardPremiereAdapter.revealItem(it._projectItem || it._nativeItem);
                    var location = it.binPath ? " • Папка проекта: " + it.binPath : "";
                    if (result && result.ok) {
                        log("Открыт в «Источнике»: " + (it.name || "Элемент") + location, "good");
                    } else {
                        var message = result && result.reason || "Не удалось открыть элемент. Повторите сканирование.";
                        log(message, "warn");
                        showProtectBanner(message, "warn");
                    }
                });
            })(item);

            var nameCell = document.createElement("div");
            nameCell.className = "cell-name";
            var nameSpan = document.createElement("span");
            nameSpan.className = "row-name";
            nameSpan.textContent = item.name || "Элемент";
            nameCell.appendChild(nameSpan);
            if (item.hasProxy) {
                var prx = document.createElement("span");
                prx.className = "row-prx";
                prx.textContent = "PRX";
                prx.title = item.proxyPath || "Привязан proxy";
                nameCell.appendChild(prx);
            }
            row.appendChild(nameCell);

            /*
             * Тип звука решает папку защиты, поэтому остаётся в самой строке:
             * без него внутренний звук не защищается вообще. Но селект в UXP -
             * виджет высотой около 30 px, и строка с ним вдвое выше соседних.
             * Поэтому селект стоит только там, где роль ещё не известна;
             * разобранный файл показывает её текстом, щелчок по тексту
             * возвращает селект.
             */
            var audioRoute = null;
            if (item.path && report.workspace && PardPremiereCopyEngine.isAudio(item)) {
                try { audioRoute = protectionRoute(item, report); } catch (eAudio) { audioRoute = null; }
            }
            if (audioRoute && !audioRoute.needsAudioRole && state.roleEditing[item.id] !== true) {
                var roleText = document.createElement("span");
                roleText.className = "role-text";
                roleText.textContent = AUDIO_ROLE_LABELS[audioRoute.audioRole] || "звук";
                roleText.title = "Тип звука определён: " + (AUDIO_ROLE_LABELS[audioRoute.audioRole] || "звук") +
                    ". Щелчок — выбрать другой.";
                (function (it) {
                    roleText.addEventListener("click", function (event) {
                        event.stopPropagation();
                        if (state.protecting) return;
                        state.roleEditing[it.id] = true;
                        renderItems(visibleReportItems(), state.lastReport);
                    });
                })(item);
                row.appendChild(roleText);
            } else if (audioRoute) {
                var roleSelect = document.createElement("select");
                roleSelect.className = "role-select";
                roleSelect.title = "Тип звука: влияет на папку защиты. Авто — по папке Premiere и имени.";
                [["", "звук: авто"], ["voice", "голос"], ["music", "музыка"], ["sfx", "SFX"]].forEach(function (pair) {
                    var option = document.createElement("option");
                    option.value = pair[0]; option.textContent = pair[1]; roleSelect.appendChild(option);
                });
                (function (it, select, rep) {
                    try { select.value = localStorage.getItem(audioRoleKey(it, rep)) || ""; } catch (ignore) {}
                    select.addEventListener("click", function (event) { event.stopPropagation(); });
                    select.addEventListener("change", function () {
                        if (state.protecting) return;
                        try { localStorage.setItem(audioRoleKey(it, rep), select.value); }
                        catch (e) { log("Не удалось сохранить тип звука: " + e.message, "warn"); }
                        it.audioRole = select.value;
                        delete state.roleEditing[it.id];
                        render(rep);
                    });
                })(item, roleSelect, report);
                roleSelect.disabled = state.protecting;
                row.appendChild(roleSelect);
            }

            var binCell = document.createElement("span");
            binCell.className = "cell-bin";
            binCell.textContent = item.binPath || "—";
            row.appendChild(binCell);

            var statusCell = document.createElement("span");
            statusCell.className = "cell-status " + st.cls;
            statusCell.textContent = st.label;
            row.appendChild(statusCell);

            /* Перелинковка одного клипа на защищённый файл AE: кнопка стоит
             * только в тех строках, где ей есть что сделать. */
            if (item.crossHost && item.crossHost.canRelink && item.crossHost.canonicalPath) {
                var btnRelinkItem = document.createElement("button");
                btnRelinkItem.className = "btn btn-mini btn-relink-item row-relink";
                btnRelinkItem.textContent = "⇄";
                btnRelinkItem.title = "Перелинковать этот клип на защищённый файл After Effects:\n" + item.crossHost.canonicalPath;
                (function (it) {
                    btnRelinkItem.addEventListener("click", function (e) {
                        e.stopPropagation();
                        relinkSingleItemToAe(it);
                    });
                })(item);
                row.appendChild(btnRelinkItem);
            } else {
                var markCell = document.createElement("span");
                markCell.className = "cell-mark " + st.cls;
                markCell.textContent = st.mark;
                markCell.title = st.hint;
                row.appendChild(markCell);
            }

            el.itemsList.appendChild(row);
        }
        el.itemsList.scrollTop = scroll;
    }

    function setScanButtonsState(disabled) {
        if (el.btnScan) el.btnScan.disabled = disabled;
    }

    var scanTimeout = null;

    /*
     * Правило 7 требует не просто записать план до первого байта, а чтобы
     * следующий старт мог по нему откатить незавершённое. copy-engine журнал
     * писал честно, но recoverPending не вызывался нигде, кроме теста: после
     * падения Premiere посреди копирования .pdpart оставались на диске навсегда,
     * а pending.tsv только рос.
     *
     * Откат делается, когда рабочая папка стала известна, то есть после первого
     * удачного аудита - в init() её ещё нет. Один раз на папку: повторный аудит
     * не должен трогать журнал, который может принадлежать уже идущему проходу.
     */
    function recoverPendingOnce(report) {
        if (!report || !report.ok || !report.projectSaved) return;
        if (!report.workspace || report.workspaceIssue) return;
        if (typeof PardPremiereCopyEngine === "undefined" ||
            typeof PardPremiereCopyEngine.recoverPending !== "function") return;

        var key = PardPremiereAdapter.normalizePath(report.workspace).toLowerCase();
        if (!key || state.recoveredWorkspaces[key]) return;
        state.recoveredWorkspaces[key] = true;

        var res = null;
        try { res = PardPremiereCopyEngine.recoverPending(report.workspace); }
        catch (eRec) {
            log("Не удалось проверить журнал незавершённого копирования: " +
                (eRec && eRec.message ? eRec.message : eRec), "warn");
            return;
        }
        if (res && res.recovered) {
            log("После сбоя убрано незавершённых копий: " + res.recovered, "warn");
        }
    }

    function triggerAudit(onComplete, isSilent) {
        if (state.userPaused && isSilent) {
            if (onComplete) onComplete(null, state.lastReport);
            return;
        }
        if (state.scanning || state.protecting || state.consolidating || state.duplicateScanning) return;
        state.scanning = true;
        if (!isSilent) {
            setScanButtonsState(true);
            if (el.scanIndicator) el.scanIndicator.hidden = false;
            // Keep the last protection result visible across manual and automatic audits.
        }

        if (scanTimeout) clearTimeout(scanTimeout);
        scanTimeout = setTimeout(function () {
            if (state.scanning) {
                state.scanning = false;
                setScanButtonsState(false);
                if (el.scanIndicator) el.scanIndicator.hidden = true;
            }
        }, 15000);

        if (typeof PardPremiereAdapter === "undefined" || !PardPremiereAdapter.auditMedia) {
            if (scanTimeout) clearTimeout(scanTimeout);
            state.scanning = false;
            setScanButtonsState(false);
            if (el.scanIndicator) el.scanIndicator.hidden = true;
            return;
        }

        PardPremiereAdapter.auditMedia(null, { timelineOnly: true }, function (err, report) {
            if (scanTimeout) clearTimeout(scanTimeout);
            state.scanning = false;
            setScanButtonsState(false);
            if (el.scanIndicator) el.scanIndicator.hidden = true;

            if (err) {
                log("Ошибка аудита: " + err.message, "bad");
                render({ ok: false, error: err.message });
            } else {
                state.lastReport = report;
                render(report);
                recoverPendingOnce(report);
                if (!isSilent) {
                    var count = (report.items ? report.items.length : 0);
                    log("Сканирование проекта завершено: " + count + " элементов.", "neutral");
                }
            }
            if (onComplete) onComplete(err, report);
        });
    }

    /* ------------------------------------------------ Protection (Copy & Relink) */

    function offlineOnTimeline(item) {
        return item.usedOnTimeline === true && (item.missing || item.classification === "offline");
    }

    function protectExternalMedia() {
        if (state.duplicateScanning || state.consolidating) {
            var message = state.duplicateScanning ? duplicateBusyMessage : "Идёт объединение дубликатов. Дождитесь завершения.";
            showProtectBanner(message, "warn");
            log(message, "warn");
            return;
        }
        if (state.protecting) {
            log("Защита уже выполняется в фоновом режиме.", "warn");
            return;
        }
        state.protecting = true;

        try {
            var rep = state.lastReport;
            if (!rep || !rep.ok) {
                state.protecting = false;
                showProtectBanner("Сканирование проекта перед защитой...", "info");
                triggerAudit(function (err, newRep) {
                    if (err || !newRep || !newRep.ok) {
                        showProtectBanner("Не удалось просканировать проект. Нажмите «СКАНИРОВАТЬ ПРОЕКТ».", "bad");
                        return;
                    }
                    protectExternalMedia();
                });
                return;
            }

            if (!rep.projectSaved || !rep.workspace) {
                state.protecting = false;
                var noSaveMsg = "Защита невозможна: проект не сохранён на диск.";
                log(noSaveMsg, "bad");
                showProtectBanner(noSaveMsg, "warn");
                return;
            }

            if (workspaceBlocked(rep, "Защита")) {
                state.protecting = false;
                return;
            }

            var ws = rep.workspace;
            var normWs = PardPremiereAdapter.normalizePath(ws);
            var wsMeta = typeof PardPremiereCopyEngine !== "undefined" && PardPremiereCopyEngine.loadWorkspaceMeta ? PardPremiereCopyEngine.loadWorkspaceMeta(ws) : null;

            var externalTasks = [];
            var items = rep.items || [];

            var seenSources = {};
            for (var i = 0; i < items.length; i++) {
                var it = items[i];
                // Only protect media that is actively used on the timeline!
                if (it.classification === "clip" && it.path && !it.missing && it.usedOnTimeline === true) {
                    var pNorm = PardPremiereAdapter.normalizePath(it.path);
                    var isInternal = typeof PardPremiereCopyEngine !== "undefined" && PardPremiereCopyEngine.isInProjectMediaFolder
                        ? PardPremiereCopyEngine.isInProjectMediaFolder(pNorm, normWs)
                        : (pNorm.indexOf(normWs + "/") === 0);

                    if (needsProtection(it, rep)) {
                        var dest = "";
                        var isAeCan = false;
                        var branch = "_SHARED";
                        var category = "video";

                        if (!PardPremiereCopyEngine.isAudio(it) && it.crossHost && it.crossHost.canonicalPath) {
                            dest = it.crossHost.canonicalPath;
                            isAeCan = true;
                        } else {
                            var routeInfo = typeof PardPremiereCopyEngine !== "undefined" && PardPremiereCopyEngine.resolveDestination
                                ? protectionRoute(it, rep)
                                : { destPath: normWs + "/01_assets/_SHARED/OTHER/" + pNorm.substring(pNorm.lastIndexOf("/") + 1), branch: "_SHARED", category: "other" };
                            dest = seenSources[pNorm] || routeInfo.destPath;
                            isAeCan = !!routeInfo.isAeCanonical;
                            branch = routeInfo.branch || "_SHARED";
                            category = routeInfo.category || "video";
                        }
                        seenSources[pNorm] = dest;

                        externalTasks.push({
                            id: it.id,
                            item: it,
                            sourcePath: it.path,
                            destPath: dest,
                            branch: branch,
                            category: category,
                            allowReuse: true,
                            isAeCanonical: isAeCan,
                            fallbackDestPath: isAeCan ? PardPremiereCopyEngine.resolveDestination(it, ws, {}).destPath : null
                        });
                    }
                }
            }

            if (externalTasks.length === 0) {
                state.protecting = false;
                var offline = items.filter(offlineOnTimeline).length;
                if (offline) {
                    var warning = "Недоступно клипов на таймлайне: " + offline +
                        ". Восстановите связи в Premiere (Link Media) и нажмите «Сканировать проект».";
                    log(warning, "warn");
                    showProtectBanner(warning, "warn");
                    return;
                }
                var zeroMsg = "Все используемые на таймлайне файлы уже защищены в папке проекта.";
                log(zeroMsg, "good");
                showProtectBanner(zeroMsg, "good");
                if (el.btnProtect) {
                    el.btnProtect.disabled = true;
                    el.btnProtect.textContent = "ЗАЩИТИТЬ ВНЕШНИЕ";
                }
                return;
            }

            var startMsg = "Защита " + externalTasks.length + " внешних файлов на таймлайне...";
            log(startMsg, "work");
            showProtectBanner(startMsg, "info");
            if (el.btnProtect) {
                el.btnProtect.disabled = true;
                el.btnProtect.textContent = "ВЫПОЛНЯЕТСЯ...";
            }
            if (el.scanIndicator) el.scanIndicator.hidden = false;

            PardPremiereCopyEngine.runQueue(ws, externalTasks, {
                onProgress: function (progress) {
                    showProtectBanner((progress.phase || "Копирование") + ": " + progress.percent + "% (" +
                        Math.round(progress.bytesWritten / 1024 / 1024) + " МБ)", "info");
                }
            }, {
                onTask: function (t, cur, total) {
                    var fName = (t && t.sourcePath) ? t.sourcePath.substring(t.sourcePath.lastIndexOf("/") + 1) : "файл";
                    var taskMsg = "Копирование (" + cur + "/" + total + "): " + fName;
                    log("Копирование (" + cur + "/" + total + ")\nИсходник: " + t.sourcePath + "\nНазначение: " + t.destPath, "work");
                    showProtectBanner(taskMsg, "info");
                },
                onDone: async function (res) {
                    try {
                        if (!res || res.error) throw new Error(res ? res.error : "Нет результата копирования");
                        if (el.btnProtect) el.btnProtect.disabled = false;
                        if (el.scanIndicator) el.scanIndicator.hidden = true;

                        var copied = 0;
                        var reused = 0;
                        var relinked = 0;

                        // Create item lookup map from current project
                        var proj = await PardPremiereAdapter.resolveActiveProject();
                        var activeInfo = PardPremiereAdapter.identifyProject(proj);
                        if (activeInfo.projectId !== rep.projectId || activeInfo.projectPath !== rep.projectPath) {
                            throw new Error("Активный проект изменился. Копии сохранены, перелинковка отложена до повторного сканирования.");
                        }
                        var pMap = buildProjectMap(proj);

                        var relinkPromises = [];
                        var resultsList = (res && res.results) || [];
                        for (var r = 0; r < resultsList.length; r++) {
                            (function (taskRes) {
                                if (taskRes.ok) {
                                    if (taskRes.reused) reused++;
                                    else copied++;
                                    var clipItem = (taskRes.item && taskRes.item._nativeItem) || pMap[taskRes.id] || pMap[String(taskRes.id)];
                                    if (!clipItem && pMap && taskRes.sourcePath) {
                                        var sNorm = PardPremiereAdapter.normalizePath(taskRes.sourcePath);
                                        for (var k in pMap) {
                                            if (pMap.hasOwnProperty(k)) {
                                                var cand = pMap[k];
                                                var mPath = "";
                                                if (cand && typeof cand.getMediaFilePath === "function") {
                                                    try { mPath = cand.getMediaFilePath(); } catch (eMp) {}
                                                } else if (cand && cand.mediaFilePath) {
                                                    mPath = cand.mediaFilePath;
                                                }
                                                if (mPath && PardPremiereAdapter.normalizePath(mPath) === sNorm) {
                                                    clipItem = cand;
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                    if (clipItem) {
                                        var p = Promise.resolve(PardPremiereCopyEngine.relinkClip(clipItem, taskRes.destPath, taskRes.sourcePath)).then(function (rel) {
                                            if (rel && rel.ok) {
                                                relinked++;
                                                state.protectionLinks[rep.projectId + ":" + taskRes.id] = {
                                                    path: taskRes.destPath, oldPath: taskRes.sourcePath, contentId: taskRes.hash || ""
                                                };
                                                if (taskRes.item) {
                                                    taskRes.item.path = taskRes.destPath;
                                                    try { if (taskRes.item.audioRole) localStorage.setItem(audioRoleKey(taskRes.item, rep), taskRes.item.audioRole); } catch (ignore) {}
                                                }
                                            } else {
                                                taskRes.ok = false;
                                                taskRes.error = rel ? rel.reason : "Сбой перелинковки";
                                                log("Ошибка перелинковки клипа #" + taskRes.id + ": " + (rel ? rel.reason : "Сбой"), "bad");
                                            }
                                        }).catch(function (eRel) {
                                            taskRes.ok = false;
                                            taskRes.error = eRel.message;
                                            log("Исключение перелинковки клипа #" + taskRes.id + ": " + (eRel ? eRel.message : "Сбой"), "bad");
                                        });
                                        relinkPromises.push(p);
                                    } else {
                                        taskRes.ok = false;
                                        taskRes.error = "Элемент не найден для перелинковки";
                                        log("Элемент проекта #" + taskRes.id + " не найден для перелинковки.", "bad");
                                    }
                                } else {
                                    log("Ошибка копирования #" + taskRes.id + ": " + (taskRes.error || taskRes.code || "Сбой"), "bad");
                                }
                            })(resultsList[r]);
                        }

                        Promise.all(relinkPromises).then(async function () {
                            await publishMediaSnapshot(rep);
                            var failedCount = 0;
                            var firstErr = "";
                            for (var fi = 0; fi < resultsList.length; fi++) {
                                if (!resultsList[fi].ok) {
                                    failedCount++;
                                    if (!firstErr) {
                                        firstErr = resultsList[fi].error || resultsList[fi].code || "Не удалось скопировать файл";
                                    }
                                }
                            }

                            if (copied === 0 && reused === 0 && failedCount > 0) {
                                var failMsg = "Сбой защиты: " + (firstErr || "Не удалось скопировать файлы") + " (см. вкладку «ЖУРНАЛ»)";
                                log(failMsg, "bad");
                                showProtectBanner(failMsg, "bad");
                            } else if (failedCount > 0) {
                                var partMsg = "Защита завершена частично: " + (reused > 0 ? ("переиспользовано " + reused + ", ") : "") + (copied > 0 ? ("скопировано " + copied + ", ") : "") + "перелинковано " + relinked + ", ошибок: " + failedCount + " (см. «ЖУРНАЛ»).";
                                log(partMsg, "warn");
                                showProtectBanner(partMsg, "warn");
                            } else {
                                var msg = "Защита завершена: " + (reused > 0 ? ("переиспользовано " + reused + ", ") : "") + (copied > 0 ? ("скопировано " + copied + ", ") : "") + "перелинковано " + relinked + ".";
                                log(msg, "good");
                                showProtectBanner(msg, (copied > 0 || relinked > 0 || reused > 0) ? "good" : "warn");
                            }
                            if (relinked > 0) {
                                if (proj && typeof proj.save === "function") {
                                    try {
                                        var saved = await proj.save();
                                        if (saved === false) throw new Error("Premiere отклонил сохранение");
                                        log("Проект сохранён после перелинковки.", "good");
                                    } catch (eSave) {
                                        log("Копии созданы, но проект нужно сохранить вручную: " + eSave.message, "bad");
                                        showProtectBanner("Файлы защищены. Не удалось сохранить проект — сохраните его вручную.", "warn");
                                    }
                                } else if (typeof premierepro !== "undefined" && premierepro.Project && premierepro.Project.activeProject && typeof premierepro.Project.activeProject.save === "function") {
                                    try {
                                        premierepro.Project.activeProject.save();
                                        log("Проект успешно сохранён после перелинковки.", "good");
                                    } catch (eSave2) {}
                                }
                            }
                            state.protecting = false;
                            triggerAudit();
                        }).catch(function (eAll) {
                            state.protecting = false;
                            var allMsg = "Ошибка финализации защиты: " + (eAll ? eAll.message : "Сбой");
                            log(allMsg, "bad");
                            showProtectBanner(allMsg, "bad");
                            triggerAudit();
                        });
                    } catch (eDoneErr) {
                        state.protecting = false;
                        var dMsg = "Сбой обработки результатов защиты: " + (eDoneErr ? eDoneErr.message : "Ошибка");
                        log(dMsg, "bad");
                        showProtectBanner(dMsg, "bad");
                        if (el.btnProtect) el.btnProtect.disabled = false;
                        if (el.scanIndicator) el.scanIndicator.hidden = true;
                        triggerAudit();
                    }
                }
            });
        } catch (eTopProtect) {
            state.protecting = false;
            var topErrMsg = "Сбой запуска защиты: " + (eTopProtect ? eTopProtect.message : "Ошибка");
            log(topErrMsg, "bad");
            showProtectBanner(topErrMsg, "bad");
            if (el.btnProtect) el.btnProtect.disabled = false;
            if (el.scanIndicator) el.scanIndicator.hidden = true;
        }
    }

    /* ------------------------- раскладка панели проекта по папкам (ПОРЯДОК) */

    var KEEP_MANUAL_KEY = "pard.premiere.keepManualBins";

    function organizerAvailable() {
        return typeof PardPremiereBinOrganizer !== "undefined" && PardPremiereBinOrganizer &&
            typeof PardPremiereBinOrganizer.planLayout === "function";
    }

    function keepManualBins() {
        if (el.chkKeepManual && typeof el.chkKeepManual.checked === "boolean") return !!el.chkKeepManual.checked;
        try { return localStorage.getItem(KEEP_MANUAL_KEY) === "1"; } catch (eKm) { return false; }
    }

    function restoreKeepManualBins() {
        var saved = false;
        try { saved = localStorage.getItem(KEEP_MANUAL_KEY) === "1"; } catch (eRk) {}
        if (el.chkKeepManual) el.chkKeepManual.checked = saved;
    }

    function showOrderBanner(text, kind) {
        if (!el.bannerOrderStatus) return;
        if (!text) {
            el.bannerOrderStatus.hidden = true;
            return;
        }
        el.bannerOrderStatus.hidden = false;
        el.bannerOrderStatus.className = "alert-banner " + (kind === "good" ? "alert-good" : (kind === "bad" ? "alert-bad" : (kind === "warn" ? "alert-warn" : "alert-info")));
        el.bannerOrderStatus.textContent = text;
    }

    /* Подпись содержимого: план, который не изменился, не перерисовывается,
     * иначе innerHTML сбрасывает прокрутку и дерево становится неудобным. */
    function binPlanSignature(plan) {
        if (!plan || !plan.ok) return "none:" + (plan && plan.reason ? plan.reason : "");
        var parts = [plan.keepManualBins ? "keep" : "all", plan.stats.moving, plan.stats.inPlace,
            plan.stats.skippedManual, plan.stats.skipped];
        for (var i = 0; i < plan.tree.length; i++) {
            var g = plan.tree[i];
            parts.push(g.group + ":" + g.total + "/" + g.moving);
            for (var j = 0; j < g.bins.length; j++) {
                parts.push(g.bins[j].bin + "=" + g.bins[j].total + "/" + g.bins[j].moving);
            }
        }
        return parts.join("|");
    }

    function renderBinPlan(plan) {
        if (!el.orderTree) return;
        var signature = binPlanSignature(plan);
        if (signature === state.binTreeSignature) return;
        state.binTreeSignature = signature;

        el.orderTree.innerHTML = "";
        if (el.orderCount) el.orderCount.textContent = String(plan && plan.ok ? plan.stats.moving : 0);

        if (!plan || !plan.ok) {
            var problem = document.createElement("div");
            problem.className = "empty-state";
            problem.textContent = plan && plan.reason === "PROJECT_NOT_SAVED"
                ? "Проект ещё не сохранён на диск: раскладка недоступна."
                : "Нет данных аудита. Нажмите «СКАНИРОВАТЬ ПРОЕКТ».";
            el.orderTree.appendChild(problem);
            return;
        }

        var summary = document.createElement("div");
        summary.className = "order-summary";
        summary.textContent = "Переместить: " + plan.stats.moving +
            " · уже на месте: " + plan.stats.inPlace +
            (plan.stats.skippedManual ? (" · в ручных папках не тронуто: " + plan.stats.skippedManual) : "") +
            (plan.stats.skipped ? (" · без элемента проекта: " + plan.stats.skipped) : "");
        el.orderTree.appendChild(summary);

        if (plan.tree.length === 0) {
            var empty = document.createElement("div");
            empty.className = "empty-state";
            empty.textContent = "В проекте нет элементов для раскладки.";
            el.orderTree.appendChild(empty);
            return;
        }

        for (var i = 0; i < plan.tree.length; i++) {
            var group = plan.tree[i];
            var groupBox = document.createElement("div");
            groupBox.className = "order-group order-group-" + group.kind;

            var head = document.createElement("div");
            head.className = "order-group-head";
            head.textContent = (group.kind === "unused" ? "UNUSED — вне секвенций" :
                (group.kind === "shared" ? "SHARED — в нескольких секвенциях" : group.group)) +
                " · " + group.total + (group.moving ? (" (переместить " + group.moving + ")") : " (уже на месте)");
            groupBox.appendChild(head);

            for (var j = 0; j < group.bins.length; j++) {
                var bin = group.bins[j];
                var binBox = document.createElement("div");
                binBox.className = "order-bin";
                var binHead = document.createElement("div");
                binHead.className = "order-bin-head";
                binHead.textContent = (bin.bin || "сама секвенция") + " · " + bin.total;
                binBox.appendChild(binHead);

                var shown = bin.items.length > 40 ? 40 : bin.items.length;
                for (var k = 0; k < shown; k++) {
                    var row = document.createElement("div");
                    row.className = "order-item" + (bin.items[k].moving ? " order-item-move" : "");
                    row.textContent = (bin.items[k].moving ? "→ " : "✓ ") + bin.items[k].name;
                    binBox.appendChild(row);
                }
                if (bin.items.length > shown) {
                    var more = document.createElement("div");
                    more.className = "order-item order-item-more";
                    more.textContent = "и ещё " + (bin.items.length - shown);
                    binBox.appendChild(more);
                }
                groupBox.appendChild(binBox);
            }

            el.orderTree.appendChild(groupBox);
        }
    }

    function updateOrderButtons() {
        var plan = state.binPlan;
        var busy = state.organizing || state.binPlanning || state.protecting || state.consolidating || state.duplicateScanning;
        if (el.btnPlanBins) el.btnPlanBins.disabled = !!busy;
        if (el.btnApplyBins) {
            var movable = !!(plan && plan.ok && plan.stats.moving > 0);
            el.btnApplyBins.disabled = busy || !movable;
            el.btnApplyBins.textContent = movable
                ? ("📂 РАЗЛОЖИТЬ ПО ПАПКАМ (" + plan.stats.moving + ")")
                : "📂 РАЗЛОЖИТЬ ПО ПАПКАМ";
        }
    }

    /*
     * silent — это пересчёт плана сразу после раскладки. Итог операции в
     * баннере тогда не трогается: сообщение о том, что уже сделано, не должен
     * затирать следующий за ним проход.
     */
    function rebuildBinPlan(rep, silent) {
        var plan = PardPremiereBinOrganizer.planLayout(rep, { keepManualBins: keepManualBins() });
        state.binPlan = plan;
        renderBinPlan(plan);
        updateOrderButtons();

        if (!plan.ok) {
            var problem = plan.reason === "PROJECT_NOT_SAVED"
                ? "Раскладка невозможна: проект не сохранён на диск."
                : "План не построен: нет данных аудита.";
            if (silent) log(problem, "warn");
            else showOrderBanner(problem, "warn");
            return plan;
        }
        if (plan.stats.moving === 0) {
            if (!silent) showOrderBanner("Всё уже разложено по папкам: перемещать нечего.", "good");
            return plan;
        }

        var msg = "План раскладки: переместить " + plan.stats.moving + " элементов, папок потребуется " + plan.binsToCreate.length + ".";
        log(msg, "neutral");
        if (!silent) showOrderBanner(msg + " Нажмите «РАЗЛОЖИТЬ ПО ПАПКАМ».", "info");
        return plan;
    }

    /*
     * Раскладке нужен весь проект, а не только таймлайны: обычный отчёт панели
     * собирается с timelineOnly, то есть без секвенций и без файлов, которые ни
     * в одну секвенцию не входят, — а это ровно те, кому нужна папка UNUSED.
     */
    function planBins(silent) {
        if (!organizerAvailable()) {
            showOrderBanner("Модуль раскладки по папкам не загружен.", "bad");
            return;
        }
        if (state.binPlanning || state.organizing) return;
        if (workspaceBlocked(state.lastReport, "Раскладка по папкам")) return;

        state.binPlanning = true;
        if (el.btnPlanBins) el.btnPlanBins.disabled = true;
        if (!silent) showOrderBanner("Проект сканируется целиком, включая файлы вне таймлайнов…", "info");

        PardPremiereAdapter.auditMedia(null, { timelineOnly: false }, function (err, rep) {
            state.binPlanning = false;
            if (el.btnPlanBins) el.btnPlanBins.disabled = false;

            if (err || !rep || !rep.ok) {
                var failMsg = "Не удалось просканировать проект" + (err && err.message ? (": " + err.message) : ".");
                log(failMsg, "bad");
                if (!silent) showOrderBanner(failMsg, "bad");
                return;
            }
            state.binReport = rep;
            rebuildBinPlan(rep, silent);
        });
    }

    function applyBins() {
        if (!organizerAvailable()) {
            showOrderBanner("Модуль раскладки по папкам не загружен.", "bad");
            return;
        }
        if (state.organizing || state.protecting || state.consolidating || state.duplicateScanning) {
            log("Другая операция ещё выполняется.", "warn");
            return;
        }

        var plan = state.binPlan;
        if (!plan || !plan.ok || plan.stats.moving === 0) {
            planBins();
            return;
        }

        var rep = state.binReport;
        if (!rep || !rep.ok || !rep.projectSaved) {
            showOrderBanner("Раскладка невозможна: проект не сохранён на диск.", "warn");
            return;
        }

        /*
         * Проект берётся асинхронным резолвером. Живой Premiere отдаёт
         * getActiveProject() промисом, и синхронный вариант там возвращает
         * null — панель сообщала «нет открытого проекта» при открытом проекте.
         */
        Promise.resolve(PardPremiereAdapter.resolveActiveProject()).then(function (proj) {
            if (!proj) {
                showOrderBanner("Нет открытого проекта в Premiere Pro.", "bad");
                return;
            }
            runBinLayout(proj, plan);
        }, function () {
            showOrderBanner("Нет открытого проекта в Premiere Pro.", "bad");
        });
    }

    function runBinLayout(proj, plan) {
        state.organizing = true;
        updateOrderButtons();
        if (el.btnApplyBins) el.btnApplyBins.textContent = "РАСКЛАДКА…";
        var startMsg = "Раскладка панели проекта: " + plan.stats.moving + " элементов.";
        log(startMsg, "work");
        showOrderBanner(startMsg, "info");

        Promise.resolve(PardPremiereBinOrganizer.applyLayout(proj, plan, {})).then(function (res) {
            state.organizing = false;
            state.binPlan = null;
            state.binReport = null;
            state.binTreeSignature = "";

            var movedCount = (res && res.moved ? res.moved.length : 0);
            var binsCount = (res && res.binsCreated ? res.binsCreated.length : 0);
            var failedCount = (res && res.failed ? res.failed.length : 0);

            var doneMsg = "Разложено элементов: " + movedCount + ", создано папок: " + binsCount +
                (failedCount ? (", не удалось: " + failedCount) : "") +
                ". Отменить можно обычным Ctrl+Z в Premiere Pro.";
            log(doneMsg, failedCount ? "warn" : "good");
            showOrderBanner(doneMsg, failedCount ? "warn" : "good");

            if (failedCount) {
                var shown = failedCount > 5 ? 5 : failedCount;
                for (var f = 0; f < shown; f++) {
                    log("Не перемещено: " + (res.failed[f].name || res.failed[f].target || "—") + " — " + res.failed[f].reason, "bad");
                }
            }

            updateOrderButtons();
            /* Отчёт панели пересобирается, а план строится заново по новому
             * положению элементов: второй проход обязан найти ноль работы.
             * Итог раскладки в баннере при этом остаётся на месте. */
            triggerAudit(function () { planBins(true); }, true);
        }, function (err) {
            state.organizing = false;
            state.binPlan = null;
            state.binReport = null;
            state.binTreeSignature = "";
            var errMsg = "Сбой раскладки: " + (err && err.message ? err.message : "ошибка");
            log(errMsg, "bad");
            showOrderBanner(errMsg, "bad");
            updateOrderButtons();
        });
    }

    function sortUnusedClips() {
        if (state.protecting || state.consolidating || state.duplicateScanning) {
            log("Защита или сортировка уже выполняется.", "warn");
            return;
        }

        var rep = state.lastReport;
        if (!rep || !rep.ok) {
            showProtectBanner("Сканирование проекта перед сортировкой...", "info");
            triggerAudit(function (err, newRep) {
                if (err || !newRep || !newRep.ok) {
                    showProtectBanner("Не удалось просканировать проект. Нажмите «СКАНИРОВАТЬ ПРОЕКТ».", "bad");
                    return;
                }
                sortUnusedClips();
            });
            return;
        }

        if (!rep.projectSaved || !rep.workspace) {
            var noSaveMsg = "Сортировка невозможна: проект не сохранён на диск.";
            log(noSaveMsg, "bad");
            showProtectBanner(noSaveMsg, "warn");
            return;
        }

        if (workspaceBlocked(rep, "Сортировка")) return;

        var ws = rep.workspace;
        var normWs = PardPremiereAdapter.normalizePath(ws);

        var unusedRoot = normWs + "/unused";
        if (fs) {
            try {
                var nativeUnusedRoot = unusedRoot.replace(/\//g, path ? path.sep : "\\");
                if (!fs.existsSync(nativeUnusedRoot)) {
                    fs.mkdirSync(nativeUnusedRoot, { recursive: true });
                }
            } catch (eDir) {}
        }

        var items = rep.items || [];
        var unusedCandidates = [];
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            if (it.classification === "clip" && it.path && !it.missing && it.usedOnTimeline === false) {
                unusedCandidates.push(it);
            }
        }

        if (unusedCandidates.length === 0) {
            var zeroMsg = "Неиспользуемых клипов вне таймлайна не обнаружено.";
            log(zeroMsg, "good");
            showProtectBanner(zeroMsg, "good");
            return;
        }

        state.protecting = true;
        if (el.btnSortUnused) {
            el.btnSortUnused.disabled = true;
            el.btnSortUnused.textContent = "СОРТИРОВКА…";
        }
        if (el.scanIndicator) el.scanIndicator.hidden = false;

        var copyTasks = [];
        var internalMoves = [];
        var seenDest = {};

        for (var j = 0; j < unusedCandidates.length; j++) {
            var cIt = unusedCandidates[j];
            var route = typeof PardPremiereCopyEngine !== "undefined" && PardPremiereCopyEngine.resolveUnusedDestination
                ? PardPremiereCopyEngine.resolveUnusedDestination(cIt, normWs)
                : { destPath: normWs + "/unused/OTHER/" + (cIt.name || "file"), branch: "unused", category: "other" };

            var destPath = route.destPath;
            var normSrc = PardPremiereAdapter.normalizePath(cIt.path);
            var normDst = PardPremiereAdapter.normalizePath(destPath);

            var fName = normDst.substring(normDst.lastIndexOf("/") + 1);
            var dirName = normDst.substring(0, normDst.lastIndexOf("/"));
            var disambig = 2;
            var baseWithoutExt = fName.replace(/\.[^.]+$/, "");
            var ext = fName.indexOf(".") !== -1 ? fName.substring(fName.lastIndexOf(".")) : "";
            while (seenDest[normDst.toLowerCase()]) {
                fName = baseWithoutExt + " (" + disambig + ")" + ext;
                destPath = dirName + "/" + fName;
                normDst = PardPremiereAdapter.normalizePath(destPath);
                disambig++;
            }
            seenDest[normDst.toLowerCase()] = true;

            if (normSrc.toLowerCase() === normDst.toLowerCase()) {
                continue;
            }

            var isInternal = (normSrc.toLowerCase().indexOf(normWs.toLowerCase() + "/") === 0);

            if (isInternal) {
                internalMoves.push({
                    item: cIt,
                    sourcePath: normSrc,
                    destPath: normDst
                });
            } else {
                copyTasks.push({
                    id: cIt.id,
                    item: cIt,
                    sourcePath: cIt.path,
                    destPath: normDst,
                    branch: route.branch || "unused",
                    category: route.category || "other",
                    allowReuse: true
                });
            }
        }

        if (copyTasks.length === 0 && internalMoves.length === 0) {
            state.protecting = false;
            if (el.btnSortUnused) el.btnSortUnused.disabled = false;
            if (el.scanIndicator) el.scanIndicator.hidden = true;
            var allDoneMsg = "Все неиспользуемые клипы уже находятся в папке unused.";
            log(allDoneMsg, "good");
            showProtectBanner(allDoneMsg, "good");
            return;
        }

        var startMsg = "Сортировка " + (copyTasks.length + internalMoves.length) + " неиспользуемых клипов в папку /unused…";
        log(startMsg, "work");
        showProtectBanner(startMsg, "info");

        var proj = typeof PardPremiereAdapter !== "undefined" ? PardPremiereAdapter.resolveActiveProjectSync() : (typeof premierepro !== "undefined" ? (premierepro.Project.activeProject || (premierepro.Project.projects && premierepro.Project.projects[0])) : null);
        var pMap = buildProjectMap(proj);

        var internalRelinkPromises = [];
        var movedCount = 0;
        for (var m = 0; m < internalMoves.length; m++) {
            (function (moveOp) {
                var sPath = moveOp.sourcePath;
                var dPath = moveOp.destPath;
                var sNat = sPath.replace(/\//g, path ? path.sep : "\\");
                var dNat = dPath.replace(/\//g, path ? path.sep : "\\");
                var dDir = dNat.substring(0, dNat.lastIndexOf(path ? path.sep : "\\"));
                try {
                    if (fs && !fs.existsSync(dDir)) {
                        fs.mkdirSync(dDir, { recursive: true });
                    }
                } catch (eMk) {}

                var okMove = false;
                if (fs && fs.existsSync(sNat)) {
                    try {
                        var sStat = fs.statSync(sNat);
                        var canReuse = false;
                        if (fs.existsSync(dNat)) {
                            var dStat = fs.statSync(dNat);
                            if (dStat.size === sStat.size) canReuse = true;
                        }
                        if (canReuse) {
                            okMove = true;
                        } else {
                            var partFile = dNat + ".pdpart";
                            fs.copyFileSync(sNat, partFile);
                            var pStat = fs.statSync(partFile);
                            if (pStat.size === sStat.size) {
                                if (fs.existsSync(dNat)) fs.unlinkSync(dNat);
                                fs.renameSync(partFile, dNat);
                                try { fs.unlinkSync(sNat); } catch (eUnl) {}
                                okMove = true;
                            } else {
                                try { fs.unlinkSync(partFile); } catch (eCl) {}
                            }
                        }
                    } catch (eMvErr) {
                        log("Ошибка переноса в unused: " + sPath + " — " + eMvErr.message, "warn");
                    }
                }

                if (okMove) {
                    movedCount++;
                    var clipItem = (moveOp.item && moveOp.item._nativeItem) || pMap[moveOp.item.id] || pMap[String(moveOp.item.id)];
                    if (clipItem) {
                        var pRel = Promise.resolve(PardPremiereCopyEngine.relinkClip(clipItem, dPath)).catch(function (eRel) {
                            log("Ошибка перелинковки перемещённого клипа: " + (eRel ? eRel.message : "Сбой"), "warn");
                        });
                        internalRelinkPromises.push(pRel);
                    }
                }
            })(internalMoves[m]);
        }

        function afterInternalMoves() {
            if (copyTasks.length > 0) {
                PardPremiereCopyEngine.runQueue(ws, copyTasks, {}, {
                    onTask: function (t, cur, total) {
                        var fName = (t && t.sourcePath) ? t.sourcePath.substring(t.sourcePath.lastIndexOf("/") + 1) : "файл";
                        log("Копирование в unused (" + cur + "/" + total + "): " + fName, "work");
                    },
                    onDone: function (res) {
                        var resList = (res && res.results) || [];
                        var copyRelinkPromises = [];
                        for (var cr = 0; cr < resList.length; cr++) {
                            (function (cRes) {
                                if (cRes.ok && cRes.destPath) {
                                    var cItem = (cRes.item && cRes.item._nativeItem) || pMap[cRes.id] || pMap[String(cRes.id)];
                                    if (cItem) {
                                        var pCr = Promise.resolve(PardPremiereCopyEngine.relinkClip(cItem, cRes.destPath)).catch(function (eRel) {
                                            log("Ошибка перелинковки скопированного клипа: " + (eRel ? eRel.message : "Сбой"), "warn");
                                        });
                                        copyRelinkPromises.push(pCr);
                                    }
                                }
                            })(resList[cr]);
                        }
                        Promise.all(copyRelinkPromises).then(function () {
                            finishSort(movedCount + copyRelinkPromises.length);
                        });
                    }
                });
            } else {
                finishSort(movedCount);
            }
        }

        function finishSort(totalSorted) {
            state.protecting = false;
            if (proj && typeof proj.save === "function") {
                try {
                    proj.save();
                    log("Проект успешно сохранён после сортировки неиспользуемых.", "good");
                } catch (eSave) {}
            }
            if (el.btnSortUnused) el.btnSortUnused.disabled = false;
            if (el.scanIndicator) el.scanIndicator.hidden = true;
            var doneMsg = "Сортировка завершена: " + totalSorted + " неиспользуемых клипов перемещено в папку /unused.";
            log(doneMsg, "good");
            showProtectBanner(doneMsg, "good");
            triggerAudit();
        }

        Promise.all(internalRelinkPromises).then(afterInternalMoves);
    }

    function relinkSingleItemToAe(item) {
        if (state.duplicateScanning || state.consolidating) return;
        if (workspaceBlocked(state.lastReport, "Перелинковка")) return;
        if (!item || !item.crossHost || !item.crossHost.canonicalPath) return;
        var proj = typeof PardPremiereAdapter !== "undefined" ? PardPremiereAdapter.resolveActiveProjectSync() : (typeof premierepro !== "undefined" ? (premierepro.Project.activeProject || (premierepro.Project.projects && premierepro.Project.projects[0])) : null);
        var pMap = buildProjectMap(proj);
        var clipItem = pMap[item.id] || (item._nativeItem && typeof item._nativeItem.relink === "function" ? item._nativeItem : null);
        if (!clipItem) {
            log("Элемент проекта #" + item.id + " не найден для перелинковки.", "bad");
            return;
        }

        Promise.resolve(PardPremiereCopyEngine.relinkVerifiedClip(clipItem, item.crossHost.canonicalPath, item.path)).then(function (rel) {
            if (rel && rel.ok) {
                log("Перелинкован на медиа AE: " + (item.name || "Клип") + " -> " + item.crossHost.canonicalPath, "good");
                if (state.lastReport && state.lastReport.workspace) {
                    try {
                        var ws = state.lastReport.workspace;
                        var tsvPath = PardPremiereCopyEngine.nativePath(PardPremiereCopyEngine.assetsFile(ws));
                        var fsMod = null;
                        try { fsMod = require("fs"); } catch (eF) {}
                        var fSize = 0;
                        if (fsMod) {
                            try { fSize = fsMod.statSync(PardPremiereCopyEngine.nativePath(item.crossHost.canonicalPath)).size; } catch (eS) {}
                        }
                        var row = [
                            new Date().toISOString(),
                            item.id || "1",
                            PardPremiereAdapter.normalizePath(item.path),
                            fSize || item.size || 0,
                            PardPremiereAdapter.normalizePath(item.crossHost.canonicalPath),
                            item.crossHost.branch || "_SHARED",
                            "video"
                        ].join("\t") + "\n";
                        if (fsMod) fsMod.appendFileSync(tsvPath, row, "utf8");
                    } catch (eTsv) {}
                }
                triggerAudit();
            } else {
                log("Ошибка перелинковки клипа #" + item.id + ": " + (rel ? (rel.reason || rel.message) : "Неизвестная ошибка"), "bad");
            }
        });
    }

    function relinkAllAeMedia() {
        if (state.duplicateScanning || state.consolidating) return;
        var rep = state.lastReport;
        if (!rep || !rep.items) return;
        if (workspaceBlocked(rep, "Перелинковка")) return;
        var items = rep.items;
        var targets = [];
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            if (it.crossHost && it.crossHost.canRelink && it.crossHost.canonicalPath) {
                // Only relink media that is actively used on the timeline!
                if (it.usedOnTimeline === true) {
                    targets.push(it);
                }
            }
        }
        if (targets.length === 0) {
            log("Нет элементов на таймлайне для перелинковки на AE.", "neutral");
            return;
        }

        log("Перелинковка " + targets.length + " клипов на медиа After Effects…", "work");
        var proj = typeof PardPremiereAdapter !== "undefined" ? PardPremiereAdapter.resolveActiveProjectSync() : (typeof premierepro !== "undefined" ? (premierepro.Project.activeProject || (premierepro.Project.projects && premierepro.Project.projects[0])) : null);
        var pMap = buildProjectMap(proj);

        var successCount = 0;
        var fsMod = null;
        try { fsMod = require("fs"); } catch (eF) {}
        var tsvPath = (rep.workspace && fsMod) ? PardPremiereCopyEngine.nativePath(PardPremiereCopyEngine.assetsFile(rep.workspace)) : null;

        var relinkPromises = [];
        for (var t = 0; t < targets.length; t++) {
            (function (itTarget) {
                var clipItem = pMap[itTarget.id] || (itTarget._nativeItem && typeof itTarget._nativeItem.relink === "function" ? itTarget._nativeItem : null);
                if (clipItem) {
                    var p = Promise.resolve(PardPremiereCopyEngine.relinkVerifiedClip(clipItem, itTarget.crossHost.canonicalPath, itTarget.path)).then(function (rel) {
                        if (rel && rel.ok) {
                            successCount++;
                            if (tsvPath) {
                                try {
                                    var fSize = 0;
                                    try { fSize = fsMod.statSync(PardPremiereCopyEngine.nativePath(itTarget.crossHost.canonicalPath)).size; } catch (eS2) {}
                                    var row = [
                                        new Date().toISOString(),
                                        itTarget.id || "1",
                                        PardPremiereAdapter.normalizePath(itTarget.path),
                                        fSize || itTarget.size || 0,
                                        PardPremiereAdapter.normalizePath(itTarget.crossHost.canonicalPath),
                                        itTarget.crossHost.branch || "_SHARED",
                                        "video"
                                    ].join("\t") + "\n";
                                    fsMod.appendFileSync(tsvPath, row, "utf8");
                                } catch (eT) {}
                            }
                        } else {
                            log("Ошибка перелинковки клипа #" + itTarget.id + ": " + (rel ? rel.reason : "Сбой"), "bad");
                        }
                    });
                    relinkPromises.push(p);
                }
            })(targets[t]);
        }

        Promise.all(relinkPromises).then(function () {
            log("Успешно перелинковано на AE: " + successCount + " из " + targets.length + " клипов на таймлайне.", successCount > 0 ? "good" : "bad");
            triggerAudit();
        });
    }

    function extractChildrenSafe(node) {
        if (!node) return [];
        var raw = null;
        if (typeof node.getItems === "function") {
            try { raw = node.getItems(); } catch (e1) {}
        }
        if (!raw && node.children) raw = node.children;
        if (!raw && node.items) raw = node.items;
        if (!raw && typeof node.getChildren === "function") {
            try { raw = node.getChildren(); } catch (e2) {}
        }
        if (!raw) return [];
        if (Array.isArray(raw)) return raw;
        var list = [];
        if (typeof raw.numItems === "number") {
            for (var i = 0; i < raw.numItems; i++) {
                var it = (typeof raw.item === "function" ? raw.item(i) : null) || raw[i];
                if (it) list.push(it);
            }
            return list;
        }
        if (typeof raw.length === "number") {
            for (var j = 0; j < raw.length; j++) {
                var itm = (typeof raw.item === "function" ? raw.item(j) : null) || raw[j];
                if (itm) list.push(itm);
            }
            return list;
        }
        return [];
    }

    function buildProjectMap(project) {
        var map = {};
        if (state.lastReport && state.lastReport.items) {
            for (var i = 0; i < state.lastReport.items.length; i++) {
                var it = state.lastReport.items[i];
                if (it._nativeItem) {
                    map[it.id] = it._nativeItem;
                    map[String(it.id)] = it._nativeItem;
                }
            }
        }
        if (!project) return map;
        var rItem = project.rootItem;
        if (!rItem) return map;
        function walk(node) {
            if (!node) return;
            var id = String(node.nodeId || (node.guid ? (typeof node.guid.toString === "function" ? node.guid.toString() : String(node.guid)) : null) || node.id || node.treePath || "");
            if (id && !map[id]) map[id] = node;
            var children = extractChildrenSafe(node);
            for (var c = 0; c < children.length; c++) walk(children[c]);
        }
        walk(rItem);
        return map;
    }

    /* ------------------------------------------------ Duplicates */

    var duplicateBusyMessage = "Идёт поиск на вкладке «Дубликаты». Дождитесь завершения.";

    // Bound host calls separately. Hashing large media can legitimately take
    // much longer and already has a timeout on each individual read.
    function waitForDuplicateHost(request) {
        return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () {
                reject(new Error("Premiere не ответил за 60 секунд. Повторите поиск дубликатов."));
            }, 60000);
            request.then(function (value) {
                clearTimeout(timer);
                resolve(value);
            }, function (error) {
                clearTimeout(timer);
                reject(error);
            });
        });
    }

    function auditDuplicateProject() {
        return new Promise(function (resolve, reject) {
            PardPremiereAdapter.auditMedia(null, { timelineOnly: false }, function (err, report) {
                if (err) reject(err);
                else if (!report || !report.ok || !report.projectSaved || !report.workspace) reject(new Error("Сохраните проект перед поиском дубликатов."));
                else resolve(report);
            });
        });
    }

    async function duplicateProjectIsActive(report) {
        var project = await PardPremiereAdapter.resolveActiveProject();
        if (!project) return false;
        var info = PardPremiereAdapter.identifyProject(project);
        return info.projectId === report.projectId && info.projectPath === report.projectPath;
    }

    function scanDuplicateReport(report) {
        return new Promise(function (resolve) {
            PardPremiereDuplicates.scanDuplicates(report.workspace, report.items, PardPremiereCopyEngine, {
                aeProtectedItems: report.aeProtectedItems || [],
                onProgress: function (p) {
                    el.duplicatesProgressFill.style.width = (p.percent || 0) + "%";
                    el.duplicatesProgressStats.textContent = "Проверено " + p.scannedFiles + " из " + p.totalFiles + " файлов (" + p.percent + "%)";
                },
                onDone: resolve
            });
        });
    }

    async function scanDuplicates() {
        if (state.duplicateScanning || state.consolidating || state.protecting || state.scanning) return;
        /* Объединение дубликатов пишет в .parddefender и перелинковывает проект,
         * так что небезопасная рабочая папка закрывает и его. */
        if (workspaceBlocked(state.lastReport, "Проверка дубликатов")) return;
        state.duplicateScanning = true;
        try {
            if (typeof updateOrderButtons === "function") updateOrderButtons();
            state.consolidationArmedGroup = null;
            el.btnScanDuplicates.disabled = true;
            el.duplicatesProgressBox.hidden = false;
            el.duplicatesProgressFill.style.width = "0%";
            el.duplicatesProgressStats.textContent = "Проверка всей библиотеки проекта и таймлайнов…";
            log("Поиск точных дубликатов во всём проекте…", "work");
            var rep = await waitForDuplicateHost(auditDuplicateProject());
            var res = await scanDuplicateReport(rep);
            if (!res.ok) throw new Error(res.errors && res.errors[0] && res.errors[0].message || "Проверка прервана.");
            if (!await waitForDuplicateHost(duplicateProjectIsActive(rep))) throw new Error("Активный проект изменился. Повторите поиск дубликатов.");
            state.duplicateReport = rep;
            state.duplicatesResult = res;
            var groups = res.duplicateGroups || [];
            log("Поиск завершён: найдено " + groups.length + " групп дубликатов.", groups.length > 0 ? "work" : "good");
            (res.errors || []).forEach(function (err) { log("Не проверен файл: " + (err.path || "") + " · " + err.message, "warn"); });
        } catch (err) {
            state.duplicateReport = null;
            state.duplicatesResult = { ok: false, duplicateGroups: [], errors: [{ message: err.message }] };
            log("Ошибка поиска дубликатов: " + err.message, "bad");
        } finally {
            state.duplicateScanning = false;
            if (typeof updateOrderButtons === "function") updateOrderButtons();
            if (el.bannerProtectStatus && el.bannerProtectStatus.textContent === duplicateBusyMessage) {
                var failed = !state.duplicatesResult || !state.duplicatesResult.ok;
                showProtectBanner((failed ? "Поиск прерван." : "Поиск завершён.") +
                    " Можно повторить защиту.", failed ? "warn" : "info");
            }
            el.btnScanDuplicates.disabled = false;
            el.duplicatesProgressBox.hidden = true;
            if (el.badgeDuplicates) {
                var count = (state.duplicatesResult.duplicateGroups || []).length;
                el.badgeDuplicates.textContent = count;
                el.badgeDuplicates.hidden = count === 0;
            }
            renderDuplicates(state.duplicatesResult);
        }
    }

    function renderDuplicates(res) {
        if (!el.duplicatesList) return;
        el.duplicatesList.innerHTML = "";

        var groups = (res && res.duplicateGroups) || [];
        if (groups.length === 0) {
            el.duplicatesSummary.hidden = false;
            el.duplicatesSummary.textContent = res && res.errors && res.errors.length ?
                "Проверка неполная: " + res.errors[0].message : "Точных дубликатов в проекте не обнаружено.";
            return;
        }

        el.duplicatesSummary.hidden = false;
        el.duplicatesSummary.textContent = "Групп: " + groups.length + " · Вся библиотека проекта; использование проверено по таймлайнам." +
            (res.errors && res.errors.length ? " · Не проверено файлов: " + res.errors.length : "");

        for (var i = 0; i < groups.length; i++) {
            el.duplicatesList.appendChild(renderDuplicateGroupCard(groups[i]));
        }
    }

    function renderDuplicateGroupCard(group) {
        var card = document.createElement("div");
        card.className = "duplicate-group";

        var head = document.createElement("div");
        head.className = "duplicate-group-head";

        var title = document.createElement("span");
        title.className = "duplicate-group-title";
        title.textContent = (group.kind === "project-items" ? "Общий источник" : "Точные копии") + " · " + formatBytes(group.size);
        head.appendChild(title);

        var reclaim = document.createElement("span");
        reclaim.className = "duplicate-group-reclaim";
        reclaim.textContent = "Элементов: " + group.projectItemCount + " · На таймлайнах: " + group.timelineItemCount;
        head.appendChild(reclaim);

        card.appendChild(head);

        var rec = document.createElement("div");
        rec.className = "duplicate-group-rec";
        rec.textContent = "Рекомендация: " + (group.reasons || []).join("; ");
        card.appendChild(rec);

        var effectiveCanonical = group.canonicalLocked ? group.recommendedCanonical :
            state.canonicalOverrides[group.contentId] || group.recommendedCanonical;
        if (!group.files.some(function (file) { return file.path === effectiveCanonical; })) effectiveCanonical = group.recommendedCanonical;

        for (var f = 0; f < group.files.length; f++) {
            var file = group.files[f];
            var isCan = (PardPremiereAdapter.normalizePath(file.path) === PardPremiereAdapter.normalizePath(effectiveCanonical));

            var row = document.createElement("div");
            row.className = "duplicate-file-row" + (isCan ? " is-canonical" : "");

            var top = document.createElement("div");
            top.className = "duplicate-file-top";

            var radio = document.createElement("input");
            radio.type = "radio";
            radio.name = "canonical-" + group.groupId;
            radio.checked = isCan;
            radio.disabled = group.canonicalLocked || !group.canConsolidate || state.consolidating || state.duplicateScanning;
            (function (cId, fPath) {
                radio.onchange = function () {
                    state.canonicalOverrides[cId] = fPath;
                    renderDuplicates(state.duplicatesResult);
                };
            })(group.contentId, file.path);
            top.appendChild(radio);

            if (isCan) {
                var canBadge = document.createElement("span");
                canBadge.className = "canonical-badge";
                canBadge.textContent = file.isAeProtected ? "ОРИГИНАЛ AE" : "ОСНОВНОЙ";
                top.appendChild(canBadge);
            }

            var pSpan = document.createElement("span");
            pSpan.className = "duplicate-file-path";
            pSpan.textContent = file.path;
            pSpan.title = file.path;
            top.appendChild(pSpan);

            row.appendChild(top);
            (file.items || []).forEach(function (item) {
                var usage = document.createElement("div");
                usage.className = "duplicate-group-rec";
                usage.textContent = (item.binPath ? item.binPath + "/" : "") + item.name +
                    (item.usedOnTimeline ? " · На таймлайне" : " · Только в библиотеке проекта");
                row.appendChild(usage);
            });
            card.appendChild(row);
        }

        // Consolidation Action Button (Two-click confirmation)
        if (group.canConsolidate) {
            var actBox = document.createElement("div");
            actBox.className = "duplicate-group-actions";

            var btnCons = document.createElement("button");
            btnCons.className = "btn";
            btnCons.disabled = state.consolidating || state.duplicateScanning || state.protecting;

            var isArm = (state.consolidationArmedGroup === group.groupId && Date.now() < state.consolidationArmedUntil);
            if (isArm) {
                btnCons.className = "btn btn-warn";
                btnCons.textContent = "ПОДТВЕРДИТЬ ОБЪЕДИНЕНИЕ (оригиналы не удаляются)";
                btnCons.onclick = function () {
                    return executeConsolidation(group, effectiveCanonical);
                };
            } else {
                btnCons.textContent = "ОБЪЕДИНИТЬ В ОДИН ФАЙЛ";
                btnCons.onclick = function () {
                    state.consolidationArmedGroup = group.groupId;
                    state.consolidationArmedUntil = Date.now() + 6000;
                    renderDuplicates(state.duplicatesResult);
                    setTimeout(function () {
                        if (state.consolidationArmedGroup === group.groupId) {
                            state.consolidationArmedGroup = null;
                            state.consolidationArmedUntil = 0;
                            renderDuplicates(state.duplicatesResult);
                        }
                    }, 6050);
                };
            }

            actBox.appendChild(btnCons);
            card.appendChild(actBox);
        }
        var note = document.createElement("div");
        note.className = "duplicate-group-rec";
        note.textContent = group.canConsolidate ? "Перелинковка существующих элементов сохраняет нарезку, позиции, эффекты и ключи. Файлы и элементы библиотеки сохраняются." :
            "Эти элементы уже используют один файл. Автоматическое сведение элементов библиотеки в один недоступно; нарезка и ключи сохраняются.";
        card.appendChild(note);

        return card;
    }

    async function executeConsolidation(group, canonicalPath) {
        var originalReport = state.duplicateReport;
        if (!originalReport || state.consolidating || state.duplicateScanning || state.protecting) return;
        state.consolidating = true;
        state.consolidationArmedGroup = null;
        state.consolidationArmedUntil = 0;
        renderDuplicates(state.duplicatesResult);
        try {
            if (!await duplicateProjectIsActive(originalReport)) throw new Error("Активный проект изменился. Повторите поиск дубликатов.");
            var rep = await auditDuplicateProject();
            if (rep.projectId !== originalReport.projectId || rep.projectPath !== originalReport.projectPath) throw new Error("Активный проект изменился.");
            var fresh = await scanDuplicateReport(rep);
            var currentGroup = (fresh.duplicateGroups || []).filter(function (g) { return g.contentId === group.contentId; })[0];
            if (!currentGroup || !currentGroup.canConsolidate) throw new Error("Группа изменилась или уже использует общий файл. Повторите поиск.");
            var pMap = {}, auditById = {};
            rep.items.forEach(function (it) { pMap[it.id] = it._nativeItem || it._projectItem; auditById[it.id] = it; });
            group.files.forEach(function (file) {
                file.references.forEach(function (id) {
                    if (!auditById[id] || PardPremiereDuplicates.normalizePath(auditById[id].path) !== PardPremiereDuplicates.normalizePath(file.path))
                        throw new Error("Источник элемента изменился: " + id + ". Повторите поиск.");
                    if (!currentGroup.files.some(function (currentFile) { return currentFile.references.indexOf(id) !== -1; }))
                        throw new Error("Содержимое исходника изменилось. Повторите поиск.");
                });
            });
            if (currentGroup.canonicalLocked) canonicalPath = currentGroup.recommendedCanonical;
            log("Объединение дубликатов на основной файл " + canonicalPath + "…", "work");
            var res = await new Promise(function (resolve) {
                PardPremiereDuplicates.consolidateGroup(rep.workspace, currentGroup, canonicalPath, pMap, PardPremiereCopyEngine, {
                    auditItems: rep.items, checkProject: function () { return duplicateProjectIsActive(rep); }, onDone: resolve
                });
            });
            (res.links || []).forEach(function (link) {
                state.protectionLinks[rep.projectId + ":" + link.id] = link;
                if (auditById[link.id]) auditById[link.id].path = link.path;
            });
            if (res.links && res.links.length) {
                await publishMediaSnapshot(rep);
                if (await duplicateProjectIsActive(rep)) {
                    var project = await PardPremiereAdapter.resolveActiveProject();
                    if (!project || !project.save || await project.save() === false) throw new Error("Ссылки изменены, но Premiere не сохранил проект. Сохраните его вручную.");
                }
            }
            if (res.ok) log("Объединено: перелинковано " + (res.relinked - res.unchanged) + ", уже на основном файле " + res.unchanged + ". Нарезка и исходники сохранены.", "good");
            else log("Объединение выполнено не полностью: " + (res.message || "ошибок " + res.failures.length) + ". Изменено ссылок: " + (res.links || []).length, "bad");
            (res.failures || []).forEach(function (failure) { log("Элемент " + failure.id + ": " + failure.reason, "bad"); });
        } catch (err) { log("Ошибка объединения: " + err.message, "bad"); }
        finally {
            state.consolidating = false;
            await scanDuplicates();
            triggerAudit();
        }
    }

    function formatBytes(bytes) {
        if (!bytes || bytes === 0) return "0 Б";
        var k = 1024;
        var sizes = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
        var i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
    }

    /* ------------------------------------------------ Boot & Event Wiring */

    function updatePauseButtons() {
        if (el.btnPauseUi) {
            el.btnPauseUi.textContent = state.userPaused ? "▶" : "⏸";
            el.btnPauseUi.title = state.userPaused
                ? "Возобновить фоновое сканирование"
                : "Приостановить фоновое сканирование; начатая защита завершится";
            if (state.userPaused) {
                el.btnPauseUi.classList.add("is-paused");
            } else {
                el.btnPauseUi.classList.remove("is-paused");
            }
        }
    }

    function toggleUserPause(desiredState) {
        var nextState = (typeof desiredState === "boolean") ? desiredState : !state.userPaused;
        if (state.userPaused === nextState) return;
        state.userPaused = nextState;
        updatePauseButtons();

        if (state.userPaused) {
            log("Фоновые процессы и сканирование приостановлены пользователем.", "warn");
            if (el.projStatus) {
                el.projStatus.textContent = "ПАУЗА";
                el.projStatus.className = "status-badge paused";
            }
        } else {
            log("Фоновые процессы и сканирование возобновлены.", "work");
            if (state.lastReport) {
                render(state.lastReport);
            }
            triggerAudit(null, false);
        }
    }

    var pollTimer = null;

    function startAutoRefresh() {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = setInterval(function () {
            if (state.userPaused) return;
            // If project is not saved yet or no project detected, poll quietly every 3 seconds
            if (!state.lastReport || !state.lastReport.projectSaved) {
                triggerAudit(null, true);
            }
        }, 3000);
    }

    function init() {
        el.itemsFilter.value = state.itemsFilter;
        el.itemsFilter.addEventListener("change", function () {
            state.itemsFilter = el.itemsFilter.value;
            el.itemsList.scrollTop = 0;
            renderItems(visibleReportItems(), state.lastReport);
        });

        /* Шапка таблицы сортирует, поэтому отдельного селекта группировки в
         * панели больше нет. */
        if (el.sortName) el.sortName.addEventListener("click", function () { toggleSort("name"); });
        if (el.sortBin) el.sortBin.addEventListener("click", function () { toggleSort("bin"); });
        if (el.sortStatus) el.sortStatus.addEventListener("click", function () { toggleSort("status"); });
        renderSortMarks();

        if (el.btnDetails) {
            el.btnDetails.addEventListener("click", function () { setDetailsOpen(!state.detailsOpen); });
        }
        setDetailsOpen(false);

        if (el.btnMore) {
            el.btnMore.addEventListener("click", function () { toggleMoreMenu(); });
        }
        closeMoreMenu();

        /* Ширину панели знает только она сама: UXP не даёт контейнерных
         * запросов, а окно приложения к ширине дока отношения не имеет. */
        applyWidthClass();
        window.addEventListener("resize", applyWidthClass);
        if (el.tabs) {
            el.tabs.onclick = function (e) {
                var target = e.target;
                while (target && target !== el.tabs) {
                    if (target.getAttribute && target.getAttribute("data-tab")) {
                        showTab(target.getAttribute("data-tab"));
                        break;
                    }
                    target = target.parentNode;
                }
            };
        }

        if (el.btnScan) {
            el.btnScan.addEventListener("click", function () { triggerAudit(); });
        }



        if (el.btnPauseUi) {
            el.btnPauseUi.addEventListener("click", function () { toggleUserPause(); });
        }



        if (el.btnProtect) {
            el.btnProtect.addEventListener("click", protectExternalMedia);
        }

        if (el.btnSortUnused) {
            el.btnSortUnused.onclick = function () {
                closeMoreMenu();
                sortUnusedClips();
            };
        }

        if (el.btnRelinkAe) {
            el.btnRelinkAe.onclick = function () {
                closeMoreMenu();
                relinkAllAeMedia();
            };
        }

        if (el.btnScanDuplicates) {
            el.btnScanDuplicates.onclick = function () { return scanDuplicates(); };
        }

        restoreKeepManualBins();
        if (el.chkKeepManual) {
            el.chkKeepManual.addEventListener("change", function () {
                try { localStorage.setItem(KEEP_MANUAL_KEY, el.chkKeepManual.checked ? "1" : "0"); } catch (eSk) {}
                /* Настройка меняет сам план: он пересобирается из того же
                 * отчёта, повторно сканировать проект для этого не нужно. */
                if (state.binReport) rebuildBinPlan(state.binReport);
            });
        }
        if (el.btnPlanBins) {
            el.btnPlanBins.onclick = function () { planBins(); };
        }
        if (el.btnApplyBins) {
            el.btnApplyBins.onclick = function () { applyBins(); };
        }
        if (el.btnClearLog) {
            el.btnClearLog.addEventListener("click", function () {
                if (el.logBox) el.logBox.innerHTML = "";
                // Clear only the visible list; session.log remains available for diagnostics.
            });
        }

        // Auto-refresh when user switches focus to panel (e.g. after saving in Premiere)
        window.addEventListener("focus", function () {
            if (state.userPaused) return;
            triggerAudit(null, true);
        });

        document.addEventListener("visibilitychange", function () {
            if (state.userPaused) return;
            if (!document.hidden) {
                triggerAudit(null, true);
            }
        });

        updatePauseButtons();

        if (el.version) {
            try {
                if (typeof PardPremiereAdapter !== "undefined" && PardPremiereAdapter.pluginVersion) {
                    el.version.textContent = "v" + PardPremiereAdapter.pluginVersion;
                }
            } catch (eV) {}
        }

        window.PardPremiere = {
            state: state,
            planBins: planBins,
            applyBins: applyBins,
            sortUnusedClips: sortUnusedClips,
            protectExternalMedia: protectExternalMedia,
            scanDuplicates: scanDuplicates,
            executeConsolidation: executeConsolidation,
            triggerAudit: triggerAudit
        };

        log("PardDefender UXP загружен.", "neutral");
        triggerAudit();
        startAutoRefresh();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
