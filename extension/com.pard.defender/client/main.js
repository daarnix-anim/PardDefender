/*
 * PardDefender - panel orchestrator.
 *
 * @map role: Оркестратор панели: владеет таймерами, решает когда
 *           действовать, собирает планы для хоста и рисует интерфейс.
 * @map status: ready
 *
 * Owns the clock and every decision about WHEN to act. The host reports state;
 * only this side knows how long an element has been sitting in the project,
 * whether its bytes have stopped changing, and how many times it has failed.
 *
 * Two rules learned the hard way on a live project:
 *
 *   - Never send a move the host will treat as a no-op. Doing so made every
 *     pass report "work done", which scheduled another audit, which built the
 *     same moves again: 1873 passes in thirteen minutes.
 *   - Never rebuild a list that has not changed. innerHTML resets scroll
 *     position, so a five-second repaint made the panel impossible to scroll.
 */
(function () {
    "use strict";

    var TICK_MS = 5000;
    var FAST_POLL_MS = 2500;
    var STABILITY_MS = 5000;
    var MAX_LOG_ROWS = 60;
    var BREAKER_THRESHOLD = 3;
    var WEIGH_INTERVAL_MS = 300000;
    var CONFIRM_WINDOW_MS = 6000;

    var state = {
        hostReady: false,
        hostError: "",
        busy: false,
        auditing: false,
        report: null,
        settings: null,
        workspace: "",
        projectPath: "",
        seen: {},
        disk: null,
        weight: null,
        lastWeighAt: 0,
        lastAuditAt: 0,
        log: [],
        paused: null,
        userPaused: false,
        update: null,
        updateInstalling: false,
        layers: null,
        lastLayerScanAt: 0,
        layersBusy: false,
        layerScanSeq: 0,
        layersFilter: "all",
        layersGroup: "none",
        // Состояние сессии
        version: "2.4.1",
        confirmCleanupUntil: 0,
        confirmAdoptUntil: 0,
        confirmRedistUntil: 0,
        cloud: null,
        /* Which tab is showing. Session-local on purpose: it is where the owner
         * happens to be looking, not a setting about the project. */
        tab: "main",
        pin: null,
        pinBusy: false,
        lastPinCheckAt: 0,
        duplicates: {
            scanning: false,
            stale: false,
            result: null,
            error: "",
            progress: null,
            cancelToken: null,
            auditSignature: ""
        },
        consolidationConfirmUntil: 0,
        consolidationGroupId: "",
        consolidationBusy: false,
        fonts: [],
        fontsStatus: null,
        fontsBusy: false,
        /* Шрифты больше не приходят с каждым аудитом: их запрашивает
         * клиент по своему расписанию — см. maybeScanFonts. */
        fontsNeedScan: false,
        lastFontScanAt: 0,
        fontsAutoSync: false,
        fontsCleanUnused: false,
        fontScanSeq: 0
    };

    var el = {};
    var painted = {};

    /* ------------------------------------------------------------- plumbing */

    function extensionRoot() {
        var p = decodeURIComponent(window.location.pathname || "").replace(/\\/g, "/");
        if (/^\/[A-Za-z]:\//.test(p)) p = p.substring(1);
        var marker = p.lastIndexOf("/client/");
        return marker < 0 ? "" : p.substring(0, marker);
    }

    function tempRoot() {
        var os = null;
        try { os = require("os"); } catch (e) { os = null; }
        var base = os && os.tmpdir ? String(os.tmpdir()).replace(/\\/g, "/") : "";
        return (base || extensionRoot()) + "/parddefender-client";
    }

    function log(message, tone) {
        state.log.unshift({
            time: new Date(),
            message: String(message || ""),
            tone: tone || "neutral"
        });
        if (state.log.length > MAX_LOG_ROWS) state.log.length = MAX_LOG_ROWS;
        renderLog();
    }

    function formatBytes(n) { return PardDiskSpace.formatBytes(n); }

    /*
     * Repaints a section only when its content actually changed. Every list in
     * this panel is rebuilt with innerHTML, which resets scrollTop - so a
     * repaint on an unchanged list is not merely wasted work, it is the thing
     * that makes the panel jitter while the owner is trying to scroll it.
     */
    function changed(name, signature) {
        if (painted[name] === signature) return false;
        painted[name] = signature;
        return true;
    }

    function invalidate(name) { delete painted[name]; }

    /* --------------------------------------------------------------- audit */

    function runAudit(callback) {
        state.auditing = true;
        render();
        PardHostAdapter.auditToFile(function (raw) {
            state.auditing = false;
            var text = String(raw || "");
            if (text.indexOf("OK|") !== 0) {
                callback(null, text || "Аудит не вернул результат.");
                return;
            }
            var body = PardCopyQueue.readText(text.substring(3));
            if (!body) { callback(null, "Отчёт аудита не читается."); return; }
            var parsed = null;
            try { parsed = JSON.parse(body); } catch (e) { parsed = null; }
            if (!parsed) { callback(null, "Отчёт аудита повреждён."); return; }
            if (parsed.ok && parsed.items) enrichAudioWithPremiereLinks(parsed);
            callback(parsed, parsed.ok ? "" : parsed.error);
        });
    }

    /* ------------------------------------------------------- timing rules */

    function trackItem(key, size) {
        var now = Date.now();
        var record = state.seen[key];
        if (!record) {
            record = state.seen[key] = { firstSeen: now, size: size, stableSince: now };
            return record;
        }
        if (record.size !== size) {
            /* Bytes are still arriving - a render or a download in progress.
             * The stability clock restarts, the age clock does not. */
            record.size = size;
            record.stableSince = now;
        }
        return record;
    }

    /*
     * The audit's own key, because one element can produce two rows - itself
     * and its proxy - and both need their own settle clock and their own issue
     * record. Older reports had no key; the item id is the right fallback.
     */
    function keyOf(item) { return item.key || ("i" + item.id); }

    function refreshTracking(report) {
        var alive = {}, i, item, key;
        for (i = 0; i < report.items.length; i++) {
            item = report.items[i];
            key = keyOf(item);
            alive[key] = true;
            trackItem(key, item.size);
        }
        for (i = 0; i < report.comps.length; i++) {
            alive["c" + report.comps[i].id] = true;
            trackItem("c" + report.comps[i].id, 0);
        }
        var key;
        for (key in state.seen) {
            if (state.seen.hasOwnProperty(key) && !alive[key]) delete state.seen[key];
        }
        PardIssues.pruneMissing(alive);
    }

    function settled(key, force) {
        var record = state.seen[key];
        if (!record) return false;
        if (force) return true;
        if (Date.now() - record.stableSince < STABILITY_MS) return false;
        return Date.now() - record.firstSeen >= state.settings.settleDelayMs;
    }

    /*
     * Copying waits for the branch to be known. An element still not used in any
     * composition waits far longer, because the owner usually drops footage into
     * its composition within a minute or two - and waiting means the destination
     * is right the first time and never has to be moved again.
     */
    function readyToCopy(key, unassigned, force) {
        if (!settled(key, force)) return false;
        if (force || !unassigned) return true;
        var record = state.seen[key];
        return Date.now() - record.firstSeen >= state.settings.inboxTimeoutMs;
    }

    /*
     * Filing in the Project panel does NOT wait for the inbox timeout. Moving an
     * unused item into 00_UNUSED is precisely how the owner finds out it is
     * unused, and making them wait an hour for that defeats the purpose.
     */
    function readyToFile(key, force) { return settled(key, force); }

    /* ------------------------------------------------------------ the pass */

    /*
     * A file already inside the workspace but in the wrong folder. Normally
     * untouchable - the whole design says a file's place on disk is decided
     * once - but a legacy project is exactly the case that rule was not written
     * for, and the owner has to ask for this explicitly, per project.
     */
    function publishMediaSnapshot(report) {
        if (!report || !report.workspace) return;
        if (typeof PardSyncCoordinator === "undefined" || !PardSyncCoordinator.publishSnapshot) return;

        var snapProjectId = "";
        if (report.projectId) {
            snapProjectId = report.projectId;
        } else if (typeof PardWorkspaceStore !== "undefined" && PardWorkspaceStore.currentSession) {
            var sess = PardWorkspaceStore.currentSession();
            if (sess && sess.projectId) snapProjectId = sess.projectId;
        }
        if (!snapProjectId) return;

        var rawItems = report.items || [];
        var snapItems = [];

        // Enrich items with original oldPath from assets.tsv if available
        var oldPathByCanonical = {};
        try {
            var metaDir = report.workspace + "/.parddefender";
            var tsvContent = (typeof PardCopyQueue !== "undefined" && PardCopyQueue.readText)
                ? PardCopyQueue.readText(metaDir + "/assets.tsv")
                : null;
            if (tsvContent) {
                var tsvLines = tsvContent.split("\n");
                for (var tli = 0; tli < tsvLines.length; tli++) {
                    var tl = tsvLines[tli].trim();
                    if (!tl) continue;
                    var parts = tl.split("\t");
                    if (parts.length >= 5 && parts[2] && parts[4]) {
                        var normCan = (typeof PardCopyQueue !== "undefined" && PardCopyQueue.toSlash)
                            ? PardCopyQueue.toSlash(parts[4]).toLowerCase()
                            : String(parts[4]).replace(/\\/g, "/").toLowerCase();
                        oldPathByCanonical[normCan] = (typeof PardCopyQueue !== "undefined" && PardCopyQueue.toSlash)
                            ? PardCopyQueue.toSlash(parts[2])
                            : String(parts[2]).replace(/\\/g, "/");
                    }
                }
            }
        } catch (eTsvRead) {}

        for (var si = 0; si < rawItems.length; si++) {
            var sIt = rawItems[si];
            if (sIt.state === "protected") {
                var canonicalP = sIt.path || sIt.destPath;
                if (canonicalP) {
                    var ext = canonicalP.indexOf(".") !== -1 ? canonicalP.substring(canonicalP.lastIndexOf(".") + 1).toLowerCase() : "";
                    var is3D = /^(c4d|obj|fbx|abc|glb|gltf|e3d|sbsar|sbs|sbsprs)$/.test(ext) || sIt.category === "model" || sIt.category === "3d" || sIt.category === "material";
                    var isMedia = /^(mp4|mov|avi|mkv|mxf|wmv|flv|webm|m4v|prores|r3d|braw|mts|m2ts|vob|mpg|mpeg|3gp|mp3|wav|aif|aiff|aifc|m4a|aac|flac|ogg|oga|wma|opus|caf|mp2|au|png|jpg|jpeg|tga|tiff|tif|exr|bmp|webp|gif|dpx|cr2|cr3|nef|arw|dng|psd|psb|ai|eps|svg)$/.test(ext);
                    if (is3D || !isMedia) continue;

                    var normCan = (typeof PardCopyQueue !== "undefined" && PardCopyQueue.toSlash)
                        ? PardCopyQueue.toSlash(canonicalP).toLowerCase()
                        : String(canonicalP).replace(/\\/g, "/").toLowerCase();
                    var originalOldPath = sIt.oldPath || oldPathByCanonical[normCan] || undefined;
                    snapItems.push({
                        id: sIt.id,
                        key: sIt.key || ("i" + sIt.id),
                        name: sIt.name || "",
                        path: canonicalP,
                        oldPath: (originalOldPath && originalOldPath !== canonicalP) ? originalOldPath : undefined,
                        contentId: sIt.contentId || "",
                        size: sIt.size || 0,
                        classification: sIt.category || "clip",
                        forPremiere: true
                    });
                }
            }
        }

        try {
            PardSyncCoordinator.publishSnapshot(report.workspace, {
                projectId: snapProjectId,
                host: "aftereffects",
                projectName: report.projectName || (state.report && state.report.projectName) || "AfterEffects",
                projectPath: report.projectPath || (state.report && state.report.projectPath) || "",
                items: snapItems
            });
        } catch (eSnap) {}
    }

    /*
     * Audio files priority: Adobe Premiere is the primary authority for audio.
     * When external audio enters AE:
     * - Check if it already exists in the project workspace (internal).
     * - If external, check if Premiere already copied/linked it (via snapshots, assets.tsv, or workspace audio folders).
     * - If Premiere already linked it, relink AE directly to Premiere's link without duplicate copies.
     * - If not in project and not linked by Premiere, AE copies to its own project folders.
     */
    function enrichAudioWithPremiereLinks(report) {
        if (!report || !report.workspace || !report.items) return;
        var ws = report.workspace;
        var normWs = (typeof PardCopyQueue !== "undefined" && PardCopyQueue.toSlash)
            ? PardCopyQueue.toSlash(ws)
            : String(ws).replace(/\\/g, "/");

        // 1. Gather Premiere Media Snapshots
        var premSnapshots = [];
        if (typeof PardSyncCoordinator !== "undefined" && PardSyncCoordinator.listSnapshots) {
            try {
                var allSnaps = PardSyncCoordinator.listSnapshots(normWs) || [];
                for (var si = 0; si < allSnaps.length; si++) {
                    if (allSnaps[si] && allSnaps[si].host === "premiere") {
                        premSnapshots.push(allSnaps[si]);
                    }
                }
            } catch (eSnap) {}
        }

        // Build indexes from Premiere snapshots
        var snapByOldPath = {};
        var snapByPath = {};
        var snapByNameAndSize = {};
        var snapByName = {};
        for (var pi = 0; pi < premSnapshots.length; pi++) {
            var snapItems = premSnapshots[pi].items || [];
            for (var pii = 0; pii < snapItems.length; pii++) {
                var sIt = snapItems[pii];
                var sCan = sIt.path ? String(sIt.path).replace(/\\/g, "/") : "";
                if (!sCan || sIt.protected === false ||
                    sCan.toLowerCase().indexOf(normWs.toLowerCase() + "/03_audio/") !== 0) continue;
                var sOld = sIt.oldPath ? String(sIt.oldPath).replace(/\\/g, "/") : "";
                var sBase = sCan.substring(sCan.lastIndexOf("/") + 1).toLowerCase();
                var sSize = Number(sIt.size) || 0;

                snapByPath[sCan.toLowerCase()] = sCan;
                if (sOld) snapByOldPath[sOld.toLowerCase()] = sCan;
                if (sSize > 0) snapByNameAndSize[sBase + ":" + sSize] = sCan;
                if (!snapByName[sBase]) snapByName[sBase] = sCan;
            }
        }

        // 2. Read assets.tsv
        var tsvByOldPath = {};
        var tsvByNameAndSize = {};
        var tsvByName = {};
        var originalByCanonical = {};
        try {
            var tsvPath = normWs + "/.parddefender/assets.tsv";
            var tsvContent = (typeof PardCopyQueue !== "undefined" && PardCopyQueue.readText)
                ? PardCopyQueue.readText(tsvPath)
                : null;
            if (tsvContent) {
                var tsvLines = tsvContent.split("\n");
                for (var tli = 0; tli < tsvLines.length; tli++) {
                    var tl = tsvLines[tli].trim();
                    if (!tl) continue;
                    var cols = tl.split("\t");
                    if (cols.length >= 5) {
                        var cOld = cols[2] ? String(cols[2]).replace(/\\/g, "/") : "";
                        var cCan = cols[4] ? String(cols[4]).replace(/\\/g, "/") : "";
                        var cSize = parseInt(cols[3], 10) || 0;
                        var cCat = cols[6] || "";
                        var ext = cCan.indexOf(".") !== -1 ? cCan.substring(cCan.lastIndexOf(".") + 1).toLowerCase() : "";
                        var isAud = cCat === "audio" || /^(mp3|wav|aif|aiff|aifc|m4a|aac|flac|ogg|oga|wma|opus|caf|mp2|au)$/.test(ext);
                        if (cCan && isAud) {
                            if (cOld) originalByCanonical[cCan.toLowerCase()] = cOld;
                            if (cOld) tsvByOldPath[cOld.toLowerCase()] = cCan;
                            var canBase = cCan.substring(cCan.lastIndexOf("/") + 1).toLowerCase();
                            if (cSize > 0) tsvByNameAndSize[canBase + ":" + cSize] = cCan;
                            if (!tsvByName[canBase]) tsvByName[canBase] = cCan;
                        }
                    }
                }
            }
        } catch (eTsv) {}

        // 3. Scan & Enrich items
        for (var i = 0; i < report.items.length; i++) {
            var item = report.items[i];
            var ext = item.ext || (item.path && item.path.indexOf(".") !== -1 ? item.path.substring(item.path.lastIndexOf(".") + 1).toLowerCase() : "");
            var isAudio = (item.category === "audio") || /^(mp3|wav|aif|aiff|aifc|m4a|aac|flac|ogg|oga|wma|opus|caf|mp2|au)$/.test(ext);
            if (!isAudio) continue;

            var normPath = item.path ? String(item.path).replace(/\\/g, "/") : "";
            var fName = normPath.substring(normPath.lastIndexOf("/") + 1);
            var fNameLow = fName.toLowerCase();
            var fSize = Number(item.size) || 0;

            // Internal audio file
            if (item.state === "protected") {
                var curFolder = normPath.replace(/\/[^\/]*$/, "").toLowerCase();
                if (curFolder.indexOf("/03_audio") !== -1 || curFolder.indexOf("/sound") !== -1 || curFolder.indexOf("/audio") !== -1) {
                    item.misplaced = false;
                }
            }

            // Also follow Premiere when AE already points at an older internal copy.
            if (item.state === "pending" || item.state === "protected") {
                var matchedPremPath = null;
                var matchReason = "";
                var originalPath = originalByCanonical[normPath.toLowerCase()] || normPath;

                // A. Match via Premiere snapshot
                if (snapByOldPath[originalPath.toLowerCase()]) {
                    matchedPremPath = snapByOldPath[originalPath.toLowerCase()];
                    matchReason = "snap_old_path";
                } else if (normPath && snapByOldPath[normPath.toLowerCase()]) {
                    matchedPremPath = snapByOldPath[normPath.toLowerCase()];
                    matchReason = "snap_old_path";
                } else if (normPath && snapByPath[normPath.toLowerCase()]) {
                    matchedPremPath = snapByPath[normPath.toLowerCase()];
                    matchReason = "snap_path";
                } else if (fSize > 0 && snapByNameAndSize[fNameLow + ":" + fSize]) {
                    matchedPremPath = snapByNameAndSize[fNameLow + ":" + fSize];
                    matchReason = "snap_name_size";
                }

                // B. Match via assets.tsv
                if (!matchedPremPath && item.state === "pending") {
                    if (normPath && tsvByOldPath[normPath.toLowerCase()]) {
                        matchedPremPath = tsvByOldPath[normPath.toLowerCase()];
                        matchReason = "tsv_old_path";
                    } else if (fSize > 0 && tsvByNameAndSize[fNameLow + ":" + fSize]) {
                        matchedPremPath = tsvByNameAndSize[fNameLow + ":" + fSize];
                        matchReason = "tsv_name_size";
                    }
                }

                // C. Match via disk candidate in project workspace
                if (!matchedPremPath && item.state === "pending") {
                    var candidates = [
                        normWs + "/03_audio/voice/" + fName,
                        normWs + "/03_audio/music/" + fName,
                        normWs + "/03_audio/sfx/" + fName,
                        normWs + "/sound/voice/" + fName,
                        normWs + "/sound/music/" + fName,
                        normWs + "/sound/sfx/" + fName,
                        normWs + "/sound/" + fName,
                        normWs + "/03_audio/" + fName
                    ];
                    for (var ci = 0; ci < candidates.length; ci++) {
                        var cP = candidates[ci];
                        var cStat = (typeof PardCopyQueue !== "undefined" && PardCopyQueue.statOf)
                            ? PardCopyQueue.statOf(cP)
                            : null;
                        if (cStat && cStat.isFile()) {
                            if (fSize === 0 || cStat.size === fSize || (!normPath && cStat.size > 0)) {
                                matchedPremPath = cP;
                                matchReason = "disk_candidate";
                                break;
                            }
                        }
                    }
                }

                // Verify matched file exists on disk
                if (matchedPremPath && matchedPremPath.toLowerCase() !== normPath.toLowerCase() &&
                    matchedPremPath.toLowerCase().indexOf(normWs.toLowerCase() + "/03_audio/") === 0 &&
                    (item.state === "pending" || matchReason === "snap_old_path")) {
                    var mStat = (typeof PardCopyQueue !== "undefined" && PardCopyQueue.statOf)
                        ? PardCopyQueue.statOf(matchedPremPath)
                        : null;
                    if (mStat && mStat.isFile()) {
                        item.state = "pending";
                        item.unassigned = false;
                        item.premiereCanonicalPath = matchedPremPath;
                        item.destPath = matchedPremPath;
                        item.allowReuse = true;
                        item.crossHost = {
                            host: "premiere",
                            canonicalPath: matchedPremPath,
                            isPremiereAudio: true,
                            matchReason: matchReason
                        };
                    }
                }
            }
        }
    }

    function relocating() {
        return !!(state.settings && state.settings.legacyRedistribute);
    }

    function buildCopyTasks(report, force) {
        var tasks = [], i, item, key, misplaced, recordedDest, taskDest;
        var seenSources = {};
        for (i = 0; i < report.items.length; i++) {
            item = report.items[i];
            misplaced = relocating() && isLegacyMisplaced(item);
            if (item.state !== "pending" && !misplaced) continue;
            if (!item.destPath) continue;

            key = keyOf(item);
            /*
             * An element with a recorded failure only comes back when its
             * backoff has expired. Without this, a locked file would be retried
             * every three minutes forever and would fill the log with itself.
             */
            if (!force && !PardIssues.isDue(key)) continue;
            if (force && PardIssues.get(key)) PardIssues.retryNow(key);
            /*
             * A misplaced file needs no settle delay. The delay exists to wait
             * for bytes still arriving from an import; this file has been in
             * the project for months and After Effects is already pointing at
             * it. Making the owner wait ten minutes per batch would turn a
             * legacy pass into an afternoon.
             */
            if (!readyToCopy(key, item.unassigned, force || misplaced)) continue;

            /* A previous pass may have copied under a collision-safe name and
             * then failed during relink. Continue from that exact owned copy;
             * never infer ownership merely because equal bytes happen to exist
             * at the preferred destination. */
            recordedDest = PardVerify.destinationForSource(item.path);
            var srcKey = PardCopyQueue.toSlash(item.path).toLowerCase();
            var sharedDest = seenSources[srcKey] ? seenSources[srcKey].destPath : null;
            var premDest = item.premiereCanonicalPath || null;
            taskDest = (item.category === "audio" && premDest) ? premDest : (recordedDest || sharedDest || premDest || item.destPath);
            if (item.isSequence && (recordedDest || sharedDest)) {
                taskDest = PardCopyQueue.toSlash(recordedDest || sharedDest).replace(/\/[^\/]*$/, "");
            }

            var t = {
                key: key,
                id: item.id,
                isProxy: item.isProxy === true,
                name: item.name,
                sourcePath: item.path,
                destPath: taskDest,
                allowReuse: !!(recordedDest || sharedDest || premDest),
                premiereCanonicalPath: premDest,
                isSequence: item.isSequence,
                sequence: item.sequence,
                size: item.size,
                branch: item.branchResolved,
                category: item.category,
                /*
                 * Set only for the legacy pass. It means: this source is itself
                 * inside the workspace, so once the copy is verified AND the
                 * project points at it, the leftover is a duplicate rather than
                 * somebody's original.
                 */
                relocated: misplaced
            };
            tasks.push(t);
            if (!seenSources[srcKey]) seenSources[srcKey] = t;
            if (tasks.length >= state.settings.maxItemsPerPass) break;
        }
        return tasks;
    }

    function buildPanelMoves(report, force) {
        var moves = [], i, item, comp;

        for (i = 0; i < report.comps.length; i++) {
            comp = report.comps[i];
            if (!comp.eligible) continue;
            /* Already where it belongs - sending it would be a no-op, and a pass
             * made only of no-ops is what caused the audit loop. */
            if (comp.panelPath === comp.panelTarget) continue;
            if (!readyToFile("c" + comp.id, force)) continue;
            /* A render composition has an empty target, which the host reads as
             * "the Project root" - that is how one gets pulled back out of COMPS. */
            moves.push({ id: comp.id, target: comp.panelTarget });
        }

        for (i = 0; i < report.items.length; i++) {
            item = report.items[i];
            if (!item.panelEligible) continue;
            if (item.state === "missing") continue;
            if (item.panelPath === item.panelTarget) continue;
            if (!readyToFile(keyOf(item), force)) continue;
            moves.push({ id: item.id, target: item.panelTarget });
        }
        return moves;
    }

    function metadataDir() { return state.workspace + "/.parddefender"; }

    function journalPath() { return PardCopyQueue.journalPath(metadataDir()); }

    function journalTasks(tasks) {
        var lines = [], i, now = new Date().toISOString();
        for (i = 0; i < tasks.length; i++) {
            /*
             * Column two is the element KEY, not the bare id: an element and its
             * proxy are two rows about the same id.
             *
             * Column five is the token that will name every .pdpart of this
             * task. It is what lets recovery delete exactly our own unfinished
             * files instead of every .pdpart in the destination folder - which
             * on a shared workspace meant deleting the file Premiere was
             * writing at that very moment.
             */
            tasks[i].partToken = PardCopyQueue.newPartToken();
            lines.push([now, tasks[i].key, tasks[i].sourcePath,
                tasks[i].destPath, tasks[i].partToken].join("\t"));
        }
        return PardCopyQueue.writeText(journalPath(), lines.join("\n") + "\n");
    }

    function taskMap(tasks) {
        var byKey = {}, i;
        for (i = 0; i < tasks.length; i++) byKey[tasks[i].key] = tasks[i];
        return byKey;
    }

    function resultTask(byKey, result) {
        return byKey[result.key || ("i" + result.id)] || null;
    }

    function recordManifest(tasks, results) {
        var lines = [], i, j, r, task, record, byKey = taskMap(tasks);
        for (i = 0; i < results.length; i++) {
            r = results[i];
            if (!r.ok) continue;
            task = resultTask(byKey, r);
            if (!task) continue;
            /* Reused paths were already in the manifest before this pass.
             * Recording an arbitrary identical pre-existing file as ours would
             * incorrectly authorise the cleanup button to recycle it. */
            for (j = 0; j < (r.records || []).length; j++) {
                record = r.records[j];
                if (!record.created) continue;
                lines.push([
                    new Date().toISOString(), task.key, record.sourcePath,
                    record.size, record.destPath, task.branch, task.category
                ].join("\t"));
            }
        }
        if (!lines.length) return true;
        return PardCopyQueue.appendText(
            metadataDir() + "/assets.tsv", lines.join("\n") + "\n");
    }

    /*
     * 3D копируется, но проект на копию не переводится.
     *
     * After Effects отказывается подменять источник таким элементам, а Cineware
     * на .c4d показывает ещё и собственное модальное окно — то есть попытка не
     * просто бесполезна, она останавливает работу. Файл при этом защищён:
     * проверенная копия лежит в 01_assets/{branch}/3D и записана в манифест,
     * просто проект остаётся на оригинале.
     *
     * Правило 1 не нарушается: оригинал никто не трогает — ни тогда, ни теперь.
     * Остаток не уходит в Корзину даже в режиме раскладки старого проекта,
     * потому что элемент не попадает в settled.
     */
    function relinkSkippedReason(task) {
        if (task && task.category === "model") return "RELINK_3D_SKIPPED";
        return "";
    }

    function commitRelink(tasks, results, callback) {
        var entries = [], skipped = [], i, r, task, reason, byKey = taskMap(tasks);
        for (i = 0; i < results.length; i++) {
            r = results[i];
            if (!r.ok || !r.destPath) continue;
            task = resultTask(byKey, r);
            if (!task) continue;
            reason = relinkSkippedReason(task);
            if (reason) {
                /* Запись класса permanent: isDue больше не вернёт «можно
                 * пробовать», и проход не будет перехэшировать этот файл каждые
                 * три минуты. Кнопка повтора в панели всё перебивает. */
                PardIssues.record({
                    key: task.key,
                    id: task.id,
                    name: task.name,
                    path: task.sourcePath,
                    code: reason,
                    destPath: r.destPath,
                    sourceSize: task.size,
                    copied: true
                });
                skipped.push(task);
                continue;
            }
            entries.push({
                key: task.key,
                id: task.id,
                isProxy: task.isProxy === true,
                expectPath: task.sourcePath,
                destPath: r.destPath,
                isSequence: task.isSequence === true
            });
        }
        if (skipped.length) {
            PardIssues.save();
            log("3D защищено копией без перелинковки: " + skipped.length +
                " (проект остался на оригинале)", "neutral");
        }

        if (!entries.length) { callback({ relinked: 0, failures: [] }, "", entries); return; }

        var planPath = tempRoot() + "/relink-plan.json";
        if (!PardCopyQueue.writeText(planPath, JSON.stringify({ items: entries }))) {
            callback(null, "План перелинковки не удалось записать.", entries);
            return;
        }

        PardHostAdapter.commitFromFileJson(planPath, function (raw) {
            var parsed = null;
            try { parsed = JSON.parse(String(raw || "")); } catch (e) { parsed = null; }
            if (!parsed) {
                callback(null, "Хост не вернул результат перелинковки.", entries);
                return;
            }
            callback(parsed, parsed.ok ? "" : parsed.error, entries);
        });
    }

    /*
     * commitRelinkDirect жил здесь, пока сортировка в /unused перелинковывала
     * файлы, которые перенесла сама. Теперь она идёт через copy-queue и общий
     * commitRelink, и обходной путь без задач, манифеста и журнала больше не
     * нужен — а второй вход в перелинковку легко разъезжается с первым.
     */

    function applyPanel(moves, callback) {
        if (!moves.length) { callback({ moved: 0, pruned: 0 }); return; }
        var planPath = tempRoot() + "/panel-plan.json";
        if (!PardCopyQueue.writeText(planPath,
            JSON.stringify({ moves: moves, prune: true }))) {
            callback(null, "План группировки не удалось записать.");
            return;
        }
        PardHostAdapter.organizeFromFileJson(planPath, function (raw) {
            var parsed = null;
            try { parsed = JSON.parse(String(raw || "")); } catch (e) { parsed = null; }
            if (!parsed) { callback(null, "Хост не вернул результат группировки."); return; }
            callback(parsed, parsed.ok ? "" : parsed.error);
        });
    }

    function absorbCopyResults(tasks, results) {
        var i, r, task, copied = 0, bytes = 0, reused = 0, saved = 0;
        var sequences = 0, errors = 0, byKey = taskMap(tasks);

        for (i = 0; i < results.length; i++) {
            r = results[i];
            task = resultTask(byKey, r);
            if (r.ok) {
                PardIssues.clear(r.key || ("i" + r.id));
                copied += r.files || 0;
                bytes += r.bytes || 0;
                reused += r.reusedFiles || 0;
                saved += r.reusedBytes || 0;
                if (task && task.isSequence) sequences++;
                continue;
            }
            errors++;
            PardIssues.record({
                key: r.key || ("i" + r.id),
                id: r.id,
                name: task ? task.name : String(r.id),
                path: task ? task.sourcePath : "",
                code: r.code || "COPY_FAILED",
                detail: r.reason,
                destPath: task ? task.destPath : "",
                sourceSize: task ? task.size : 0
            });
        }

        PardStats.add({
            filesProcessed: copied,
            bytesCopied: bytes,
            filesReused: reused,
            bytesSaved: saved,
            sequencesProcessed: sequences,
            errorsTotal: errors
        });

        return { copied: copied, bytes: bytes, reused: reused, saved: saved, errors: errors };
    }

    /*
     * The worst class of failure: bytes are on disk and verified, but the
     * project was not repointed at them. The copy is NOT removed - it is a valid
     * backup, and deleting something we are not certain about is the one mistake
     * this design exists to prevent. Because the destination now holds identical
     * bytes, the next pass deduplicates instead of re-copying, so the retry
     * costs nothing but the relink itself.
     */
    /*
     * Хост не ответил или упал с исключением.
     *
     * Без этой записи элемент оставался БЕЗ истории, а isDue на элемент без
     * истории отвечает «можно пробовать». Следующий проход собирал ту же
     * задачу, копия уже лежала на месте, хост снова звал item.replace на том
     * же файле — и снова падал. Расписание повторов не включалось никогда,
     * потому что включать его было нечему: получался бесконечный цикл, а если
     * After Effects показывал модальное окно, он ещё и не давал работать.
     *
     * Автоматический режим при этом НЕ ставится на паузу: отказ на одном
     * элементе не причина перестать защищать остальные.
     */
    function absorbRelinkHostError(tasks, entries, error) {
        var byKey = taskMap(tasks), i, task, key;
        for (i = 0; i < entries.length; i++) {
            key = entries[i].key;
            task = byKey[key] || null;
            PardIssues.record({
                key: key,
                id: entries[i].id,
                name: task ? task.name : String(entries[i].id),
                path: task ? task.sourcePath : "",
                code: "HOST_ERROR",
                detail: error,
                destPath: entries[i].destPath || (task ? task.destPath : ""),
                sourceSize: task ? task.size : 0,
                copied: true
            });
        }
        PardStats.add({ errorsTotal: entries.length || 1 });
        PardIssues.save();
    }

    function absorbRelinkResult(tasks, commit, entries) {
        var failed = {}, i, failure, task, key, byKey = taskMap(tasks);
        var settled = [];

        if (commit && commit.failures) {
            for (i = 0; i < commit.failures.length; i++) {
                failure = commit.failures[i];
                key = failure.key || ("i" + failure.id);
                failed[key] = true;
                task = byKey[key] || null;
                PardIssues.record({
                    key: key,
                    id: failure.id,
                    name: task ? task.name : String(failure.id),
                    path: task ? task.sourcePath : "",
                    code: failure.code || "RELINK_REJECTED",
                    detail: failure.reason,
                    destPath: task ? task.destPath : "",
                    sourceSize: task ? task.size : 0,
                    copied: true
                });
            }
            if (commit.failures.length) {
                PardStats.add({ errorsTotal: commit.failures.length });
            }
        }

        for (i = 0; i < entries.length; i++) {
            if (failed[entries[i].key]) continue;
            PardIssues.clear(entries[i].key);
            settled.push(entries[i].key);
        }
        return settled;
    }

    function insideWorkspace(target) {
        if (!state.workspace) return false;
        var p = String(target || "").replace(/\\/g, "/").toLowerCase();
        var root = state.workspace.replace(/\\/g, "/").toLowerCase().replace(/\/$/, "");
        return !!root && p.indexOf(root + "/") === 0;
    }

    /*
     * The single place PardDefender removes a file it did not put there itself,
     * and it is fenced in on every side. All of these must hold:
     *
     *   - the owner pressed "разложить всё по местам" on THIS project, and left
     *     the "старые копии в корзину" switch on;
     *   - the file was already INSIDE the workspace (an external original is
     *     untouchable, always and without exception);
     *   - a byte-verified copy now sits in the route folder;
     *   - After Effects has been repointed at that copy and said so;
     *   - and the removal is to the Recycle Bin, never an unlink.
     *
     * Without this step the redistribute button leaves two of everything and
     * doubles the project on disk, which is not a redistribution at all.
     */
    function recycleRelocated(tasks, results, settled, done, options) {
        var opt = options || {};
        /*
         * `force` is for an action the owner named a move: sorting unused files
         * into /unused. Leaving both copies there would not be a move at all,
         * so the legacy switch - which answers a different question - does not
         * apply. Every other fence below still does.
         */
        var noun = opt.noun || "Старые копии";
        if (!opt.force &&
            (!state.settings || state.settings.legacyRecycleOld === false)) { done(); return; }
        if (!settled.length || !PardHousekeeping.available()) { done(); return; }

        var byKey = taskMap(tasks), byResult = {}, paths = [], i, j, r, task, src;
        for (i = 0; i < results.length; i++) {
            byResult[results[i].key || ("i" + results[i].id)] = results[i];
        }

        for (i = 0; i < settled.length; i++) {
            task = byKey[settled[i]];
            r = byResult[settled[i]];
            if (!task || !task.relocated || !r || !r.ok) continue;

            var destFolder = PardCopyQueue.toSlash(r.destPath || task.destPath)
                .replace(/\/[^\/]*$/, "").toLowerCase();
            var sources = r.sources && r.sources.length ? r.sources : [task.sourcePath];

            for (j = 0; j < sources.length; j++) {
                src = PardCopyQueue.toSlash(sources[j]);
                if (!insideWorkspace(src)) continue;
                /* Same folder means nothing actually moved - dedup reused the
                 * file that was already there, and it IS the protected copy. */
                if (src.replace(/\/[^\/]*$/, "").toLowerCase() === destFolder) continue;
                paths.push(src);
            }
        }

        if (!paths.length) { done(); return; }

        setBusyLabel("Убираю в корзину (" + noun.toLowerCase() + "): " + paths.length + " файл.…");
        PardHousekeeping.recycle(paths, function (result) {
            if (result.ok) {
                log(noun + " в корзине: " + result.recycled +
                    (result.failed ? ", не удалось: " + result.failed : ""), "good");
                PardStats.add({ filesRelocated: result.recycled });
            } else {
                log("Корзина: " + result.error +
                    " — " + noun.toLowerCase() + " остались на месте.", "warn");
            }
            done();
        });
    }

    /*
     * Неудача операции, которую владелец запустил кнопкой. В отличие от trip()
     * она НЕ ставит автоматический режим на паузу: фоновая защита не имеет
     * отношения к тому, что хост отказал на «объединить дубликаты». Строка
     * живёт в общем списке проблем, ключ с префиксом sys: - потому что она не
     * про элемент проекта и не должна выпасть при pruneMissing.
     */
    function recordActionIssue(code, name, detail) {
        PardIssues.record({
            key: "sys:" + code,
            id: "",
            name: name,
            code: code,
            detail: detail || ""
        });
        PardIssues.save();
        invalidate("issues");
    }

    function trip(code, reason, detail) {
        state.paused = { code: code, reason: reason, detail: detail || "", at: Date.now() };
        PardIssues.record({
            key: "sys:" + code,
            id: "",
            name: "Автоматический режим",
            code: code,
            detail: detail || reason
        });
        log("Автоматический режим на паузе: " + reason, "bad");
    }

    function runPass(force) {
        if (state.busy || !state.hostReady) return;
        if ((state.paused || state.userPaused) && !force) return;
        var report = state.report;
        if (!report || !report.ok || !report.projectSaved || report.workspaceIssue) return;

        if (force && state.paused) {
            PardIssues.clear("sys:" + state.paused.code);
            state.paused = null;
        }

        var settings = state.settings;
        var tasks = settings.copyEnabled ? buildCopyTasks(report, force) : [];
        var moves = settings.organizePanelEnabled ? buildPanelMoves(report, force) : [];

        if (!tasks.length && !moves.length) {
            if (force) log("Нечего переносить — всё уже на месте.", "neutral");
            return;
        }

        state.busy = true;
        PardStats.markPass();
        render();

        if (!tasks.length) { organiseThen(moves); return; }

        if (!PardCopyQueue.available()) {
            state.busy = false;
            trip("NODE_UNAVAILABLE", PardIssues.describe("NODE_UNAVAILABLE").text);
            render();
            return;
        }

        if (!journalTasks(tasks)) {
            state.busy = false;
            trip("JOURNAL_FAILED", "журнал операции недоступен для записи");
            render();
            return;
        }
        log("Копирую " + tasks.length + " элем.…", "work");

        PardCopyQueue.run(
            tasks,
            {
                reserveBytes: settings.reserveBytes,
                freeBytes: state.disk ? state.disk.freeBytes : 0,
                stallMs: PardCopyQueue.DEFAULT_STALL_MS
            },
            {
                onTask: function (task, index, total) {
                    setBusyLabel("Копирую " + index + "/" + total + " — " + task.name);
                }
            },
            function (results) {
                var totals = absorbCopyResults(tasks, results);

                if (totals.copied || totals.reused) {
                    log("Скопировано " + totals.copied + " файл. (" +
                        formatBytes(totals.bytes) + ")" +
                        (totals.reused ? ", переиспользовано " + totals.reused : ""), "good");
                }

                if (!recordManifest(tasks, results)) {
                    state.busy = false;
                    trip("MANIFEST_FAILED", "манифест защищённых файлов недоступен для записи");
                    /* Do not relink and do not remove pending.tsv. The verified
                     * copies stay as harmless unowned files; no deletion path
                     * can reach them until provenance is durably recorded. */
                    render();
                    return;
                }

                var breaker = PardIssues.evaluateBreaker(results, BREAKER_THRESHOLD);
                if (breaker.tripped) {
                    trip(breaker.code, breaker.reason, "Подряд неудач: " + breaker.count);
                }

                commitRelink(tasks, results, function (commit, error, entries) {
                    PardCopyQueue.removeQuietly(journalPath());

                    var settled = [];
                    if (error) {
                        log("Перелинковка: " + error, "bad");
                        absorbRelinkHostError(tasks, entries, error);
                    } else {
                        settled = absorbRelinkResult(tasks, commit, entries);
                        if (commit.relinked) {
                            log("Защищено и перелинковано: " + commit.relinked, "good");
                        }
                    }
                    /* The manifest just grew, so verification needs the new rows. */
                    PardVerify.attach(state.workspace);
                    state.lastWeighAt = 0;
                    recycleRelocated(tasks, results, settled, function () {
                        organiseThen(moves);
                    });
                });
            }
        );

        function organiseThen(pendingMoves) {
            if (!pendingMoves.length || state.paused) { finish(); return; }
            setBusyLabel("Раскладываю панель проекта…");
            applyPanel(pendingMoves, function (result, error) {
                if (error) {
                    log("Группировка: " + error, "bad");
                    PardIssues.record({
                        key: "sys:PANEL_FAILED",
                        id: "",
                        name: "Группировка панели",
                        code: "PANEL_FAILED",
                        detail: error
                    });
                    PardStats.add({ errorsTotal: 1 });
                } else {
                    PardIssues.clear("sys:PANEL_FAILED");
                    PardStats.add({
                        panelMoves: result.moved || 0,
                        foldersPruned: result.pruned || 0
                    });
                    if (result.moved) {
                        log("Разложено в панели: " + result.moved +
                            (result.pruned
                                ? " (пустых папок убрано: " + result.pruned + ")"
                                : ""), "good");
                    }
                }
                finish();
            });
        }

        function finish() {
            state.busy = false;
            setBusyLabel("");
            PardIssues.save();
            PardStats.save();
            publishMediaSnapshot(state.report);
            /* Paths and folders changed, so the cached report is stale. */
            tick(true);
        }
    }

    /* ------------------------------------------------------- verification */

    function sweepProtected(full) {
        if (state.userPaused && !full) return null;
        if (!state.report || !state.report.items || !state.workspace) return null;
        if (!PardCopyQueue.available()) return null;

        var outcome = full
            ? PardVerify.sweepAll(state.report.items)
            : PardVerify.sweep(state.report.items, PardVerify.DEFAULT_BUDGET);

        var i, finding;
        for (i = 0; i < outcome.findings.length; i++) {
            finding = outcome.findings[i];
            PardIssues.record({
                key: finding.key,
                id: finding.id,
                name: finding.name,
                path: finding.path,
                code: finding.code,
                detail: finding.detail,
                sourceSize: finding.sourceSize
            });
        }

        if (outcome.findings.length) {
            PardStats.add({ errorsTotal: outcome.findings.length });
            log("Сверка: расхождений " + outcome.findings.length, "warn");
            PardIssues.save();
            PardStats.save();
        } else if (full) {
            log("Сверка: проверено " + outcome.checked + ", расхождений нет.", "good");
        }
        return outcome;
    }

    /* --------------------------------------------------------- unused files */

    /*
     * A cleanup candidate has to satisfy three independent conditions:
     *
     *   1. the project does not use it in any composition;
     *   2. its file currently sits inside the workspace;
     *   3. the manifest says PardDefender put it there.
     *
     * The third is what protects the owner's own files. An asset they had
     * already filed in 01_assets before protection started has no manifest row,
     * so cleanup cannot reach it. And because only the copy inside the workspace
     * is ever touched, the original the file came from is never affected.
     */
    function unusedCandidates() {
        var out = [], i, item, record;
        var report = state.report;
        if (!report || !report.items) return out;

        for (i = 0; i < report.items.length; i++) {
            item = report.items[i];
            /* A proxy belongs to an element a composition uses. It is never
             * loose, whatever its own branch says. */
            if (item.isProxy) continue;
            if (item.category === "material") continue;
            if (/\.(sbsar|sbs|sbsprs)$/i.test(item.path || "") || /\.(sbsar|sbs|sbsprs)$/i.test(item.name || "")) continue;
            if (!item.unassigned) continue;
            /*
             * Sent to 00_UNUSED by hand, but a composition still uses it.
             * Deleting one would tear a hole in the project.
             */
            if (item.forcedUnused) continue;
            if (item.state !== "protected") continue;
            record = PardVerify.recordFor(item.path);
            if (!record) continue;

            /*
             * If the original is gone, this copy is the last surviving instance.
             * That still gets deleted if the owner confirms - it is unused, and
             * they asked - but it is counted separately and said out loud.
             */
            var ownedPaths = item.isSequence
                ? PardVerify.recordsUnder(item.path.replace(/\/[^\/]*$/, ""))
                : [record];
            if (!ownedPaths.length) ownedPaths = [record];
            var onlyCopy = false, ownedBytes = 0, op;
            for (op = 0; op < ownedPaths.length; op++) {
                ownedBytes += ownedPaths[op].size || 0;
                if (!PardCopyQueue.statOf(ownedPaths[op].sourcePath)) onlyCopy = true;
            }

            out.push({
                id: item.id,
                name: item.name,
                path: item.path,
                paths: ownedPaths.map(function (owned) { return owned.destPath; }),
                size: ownedBytes || item.size,
                sourcePath: record.sourcePath,
                onlyCopy: onlyCopy
            });
        }
        return out;
    }

    function unusedTotals() {
        var list = unusedCandidates(), i, bytes = 0, onlyCopies = 0;
        for (i = 0; i < list.length; i++) {
            bytes += list[i].size || 0;
            if (list[i].onlyCopy) onlyCopies++;
        }
        return { list: list, count: list.length, bytes: bytes, onlyCopies: onlyCopies };
    }

    function cleanUnused() {
        var totals = unusedTotals();
        if (!totals.count) { log("Неиспользуемых защищённых файлов нет.", "neutral"); return; }
        if (!PardHousekeeping.available()) {
            log("Node недоступен — удаление невозможно.", "bad");
            return;
        }

        var paths = [], ids = [], i;
        for (i = 0; i < totals.list.length; i++) {
            paths = paths.concat(totals.list[i].paths || [totals.list[i].path]);
            ids.push(totals.list[i].id);
        }

        state.busy = true;
        setBusyLabel("Отправляю в корзину " + paths.length + " файл.…");
        render();

        PardHousekeeping.recycle(paths, function (result) {
            if (!result.ok) {
                state.busy = false;
                setBusyLabel("");
                log("Корзина: " + result.error, "bad");
                render();
                return;
            }

            log("В корзину отправлено: " + result.recycled +
                (result.failed ? ", не удалось: " + result.failed : "") +
                " (" + formatBytes(totals.bytes) + ")", "good");

            /* The files are gone; the project items would now be offline
             * footage, so they go too - but only the ones still unused. */
            var planPath = tempRoot() + "/remove-plan.json";
            if (!PardCopyQueue.writeText(planPath, JSON.stringify({ ids: ids }))) {
                state.busy = false;
                setBusyLabel("");
                tick(true);
                return;
            }

            PardHostAdapter.removeItemsFromFileJson(planPath, function (raw) {
                var parsed = null;
                try { parsed = JSON.parse(String(raw || "")); } catch (e) { parsed = null; }
                if (parsed && parsed.ok && parsed.removed) {
                    log("Убрано из проекта: " + parsed.removed, "good");
                } else if (parsed && !parsed.ok) {
                    log("Не удалось убрать из проекта: " + parsed.error, "warn");
                }
                state.busy = false;
                setBusyLabel("");
                state.lastWeighAt = 0;
                tick(true);
            });
        });
    }

    function allUnusedItems() {
        var out = [], i, item;
        var report = state.report;
        if (!report || !report.items) return out;

        for (i = 0; i < report.items.length; i++) {
            item = report.items[i];
            if (item.isProxy) continue;
            if (item.category === "material") continue;
            if (/\.(sbsar|sbs|sbsprs)$/i.test(item.path || "") || /\.(sbsar|sbs|sbsprs)$/i.test(item.name || "")) continue;
            var isUnassigned = !!item.unassigned || (item.usedInCount === 0 && (!item.usedInComps || item.usedInComps.length === 0));
            if (!isUnassigned && !item.forcedUnused) continue;
            if (item.state === "missing") continue;
            out.push(item);
        }
        return out;
    }

    function checkAndSortUnusedFiles(options, callback) {
        var cb = typeof callback === "function" ? callback : (typeof options === "function" ? options : function () {});
        var opt = (typeof options === "object" && options !== null) ? options : {};
        var report = state.report;
        if (!report || !report.workspace) {
            var noWsMsg = "Проект не сохранён: невозможно определить рабочую папку.";
            log(noWsMsg, "bad");
            showActionFeedback(noWsMsg, "warn");
            cb({ ok: false, error: "no_workspace" });
            return;
        }

        var ws = report.workspace.replace(/\\/g, "/");
        var candidates = allUnusedItems();
        if (!candidates.length) {
            var zeroMsg = "Неиспользуемых файлов в проекте не обнаружено.";
            log(zeroMsg, "good");
            showActionFeedback(zeroMsg, "good");
            cb({ ok: true, sorted: 0, moved: 0, items: [] });
            return;
        }

        state.busy = true;
        setBusyLabel("Сортировка " + candidates.length + " неиспользуемых файлов в /unused…");
        render();

        if (!PardCopyQueue.available()) {
            state.busy = false;
            setBusyLabel("");
            var noNodeMsg = "Node недоступен — сортировка невозможна.";
            log(noNodeMsg, "bad");
            showActionFeedback(noNodeMsg, "bad");
            render();
            cb({ ok: false, error: "NODE_UNAVAILABLE" });
            return;
        }

        var unusedRoot = ws + "/unused";

        /*
         * ONE task list for everything, internal sources and external alike.
         * The only difference between them is what happens to the SOURCE
         * afterwards, and that is what `relocated` already means everywhere
         * else in this file.
         *
         * Through 2.3.4 this function moved internal files by hand, and it did
         * three things no other path here is allowed to do. It unlinked
         * whatever sat at the destination - permanently, not to the Recycle
         * Bin, without asking the manifest whether we had put it there. It
         * unlinked the original BEFORE the project was repointed, so a refused
         * relink left the project pointing at a path that no longer existed.
         * And it decided "this is already the same file" on SIZE alone, so a
         * different file of the same size could silently become the relink
         * target - the project would then play the wrong footage.
         *
         * PardCopyQueue answers all three correctly: .pdpart with a unique
         * name, size verified before the rename, SHA-256 before any reuse, a
         * collision-safe name when the bytes differ, and the original never
         * touched. The leftover is then dealt with exactly as runPass does it -
         * after the relink has settled, and only through the Recycle Bin.
         */
        var tasks = [], panelMoves = [], seenDestinations = {};

        var i, item, cat, subFolder, fileName, destDir;
        for (i = 0; i < candidates.length; i++) {
            item = candidates[i];
            cat = item.category || "other";
            subFolder = item.isSequence ? "SEQUENCES" : (cat.toUpperCase() || "OTHER");
            destDir = unusedRoot + "/" + subFolder;
            if (item.isSequence && item.sequence) {
                destDir = unusedRoot + "/SEQUENCES/" + (item.destName || "SEQUENCE");
            }

            fileName = item.destFile ||
                (item.path ? item.path.substring(item.path.lastIndexOf("/") + 1)
                           : ("file_" + item.id));

            var normSrc = (item.path || "").replace(/\\/g, "/");
            /*
             * A sequence route names the FOLDER - the copy layer fills it frame
             * by frame. Appending the first frame's name, as this did before,
             * made the engine treat that frame's path as the folder.
             */
            var normDest = item.isSequence === true ? destDir : (destDir + "/" + fileName);

            /*
             * Two elements of THIS batch must not aim at one path. A collision
             * with a file already on disk is deliberately not resolved here:
             * the copy layer compares bytes and either reuses that file or
             * picks a free name beside it.
             */
            var disambig = 2;
            var baseWithoutExt = fileName.replace(/\.[^.]+$/, "");
            var ext = fileName.indexOf(".") !== -1
                ? fileName.substring(fileName.lastIndexOf(".")) : "";
            while (seenDestinations[normDest.toLowerCase()]) {
                if (item.isSequence === true) {
                    normDest = destDir + " (" + disambig + ")";
                } else {
                    fileName = baseWithoutExt + " (" + disambig + ")" + ext;
                    normDest = destDir + "/" + fileName;
                }
                disambig++;
            }
            seenDestinations[normDest.toLowerCase()] = true;

            if (normSrc.toLowerCase() === normDest.toLowerCase()) {
                panelMoves.push({ id: item.id, target: "unused/" + subFolder });
                continue;
            }

            tasks.push({
                key: item.key || ("i" + item.id),
                id: item.id,
                isProxy: false,
                name: item.name,
                sourcePath: normSrc,
                destPath: normDest,
                branch: "unused",
                category: cat,
                isSequence: item.isSequence === true,
                sequence: item.sequence,
                size: item.size,
                /*
                 * The source is itself inside the workspace, so once the copy
                 * is verified AND the project points at it, the leftover is a
                 * duplicate rather than somebody's original. An external
                 * original stays where it is, always.
                 */
                relocated: normSrc.toLowerCase().indexOf(ws.toLowerCase() + "/") === 0,
                /* The Project-panel folder, which is NOT the folder on disk: a
                 * sequence lands in unused/SEQUENCES/<name> on disk and in
                 * unused/SEQUENCES in the panel. */
                panelFolder: subFolder
            });
        }

        function finishAll(sortedCount, movedBytes) {
            applyPanel(panelMoves, function (panelRes, panelErr) {
                state.busy = false;
                setBusyLabel("");
                if (panelErr) log("Группировка: " + panelErr, "warn");
                var summaryMsg = sortedCount
                    ? ("Сортировка завершена: " + sortedCount +
                        " неиспользуемых файлов перенесено в папку /unused (" +
                        formatBytes(movedBytes) + ").")
                    : "Сортировка завершена: переносить нечего.";
                log(summaryMsg, sortedCount ? "good" : "neutral");
                showActionFeedback(summaryMsg, sortedCount ? "good" : "neutral");
                tick(true);
                cb({ ok: true, sorted: sortedCount, moved: sortedCount, bytes: movedBytes });
            });
        }

        if (!tasks.length) { finishAll(0, 0); return; }

        /* Rule 7: the plan is journalled before the first byte. */
        if (!journalTasks(tasks)) {
            state.busy = false;
            setBusyLabel("");
            trip("JOURNAL_FAILED", "журнал операции недоступен для записи");
            render();
            cb({ ok: false, error: "JOURNAL_FAILED" });
            return;
        }

        PardCopyQueue.run(
            tasks,
            {
                reserveBytes: state.settings.reserveBytes,
                freeBytes: state.disk ? state.disk.freeBytes : 0,
                stallMs: PardCopyQueue.DEFAULT_STALL_MS
            },
            {
                onTask: function (task, index, total) {
                    setBusyLabel("Переношу " + index + "/" + total + " — " + task.name);
                }
            },
            function (results) {
                var totals = absorbCopyResults(tasks, results);
                if (totals.copied || totals.reused) {
                    log("Перенесено " + totals.copied + " файл. (" +
                        formatBytes(totals.bytes) + ")" +
                        (totals.reused ? ", переиспользовано " + totals.reused : ""), "good");
                }

                /*
                 * Provenance has to be durable before the relink and before
                 * anything is removed. A manifest we could not write means no
                 * deletion path may reach these copies, so the pass stops here
                 * and leaves them as harmless unowned files.
                 */
                if (!recordManifest(tasks, results)) {
                    state.busy = false;
                    setBusyLabel("");
                    trip("MANIFEST_FAILED",
                        "манифест защищённых файлов недоступен для записи");
                    render();
                    cb({ ok: false, error: "MANIFEST_FAILED" });
                    return;
                }

                commitRelink(tasks, results, function (commit, error, entries) {
                    PardCopyQueue.removeQuietly(journalPath());

                    var settled = [];
                    if (error) {
                        log("Перелинковка: " + error, "bad");
                        absorbRelinkHostError(tasks, entries, error);
                    } else {
                        settled = absorbRelinkResult(tasks, commit, entries);
                    }
                    /* The manifest just grew, so verification needs the new rows. */
                    PardVerify.attach(state.workspace);
                    state.lastWeighAt = 0;

                    /* Only an element whose relink actually settled is filed in
                     * the panel: otherwise the panel would say unused/ while
                     * the project still pointed somewhere else. */
                    var byKey = taskMap(tasks), s, doneTask, movedBytes = 0;
                    for (s = 0; s < settled.length; s++) {
                        doneTask = byKey[settled[s]];
                        if (!doneTask) continue;
                        movedBytes += Number(doneTask.size) || 0;
                        panelMoves.push({
                            id: doneTask.id,
                            target: "unused/" + doneTask.panelFolder
                        });
                    }

                    recycleRelocated(tasks, results, settled, function () {
                        finishAll(settled.length, movedBytes);
                    }, { force: true, noun: "Перенесённые оригиналы" });
                });
            }
        );
    }

    /* ------------------------------------------------------ legacy projects */

    /*
     * A project from before PardDefender existed: everything dumped in the
     * workspace root, or filed by a scheme of its own. Two answers, and the
     * owner gives exactly one per project:
     *
     *   ОСТАВИТЬ КАК ЕСТЬ    every element that is here right now is never
     *                        touched again - not its file, not its place in the
     *                        panel. New imports are still protected: this draws
     *                        a line at a moment in time, it does not switch
     *                        protection off.
     *   РАЗЛОЖИТЬ ВСЁ        keep copying misplaced files into their route
     *                        folders until none are left, and (unless the
     *                        switch is off) send each leftover to the Recycle
     *                        Bin once its replacement is verified and linked.
     *
     * Files OUTSIDE the workspace are never adopted. Leaving those where they
     * are is precisely the loss this whole extension exists to prevent.
     */
    /*
     * The host reports "this file is not in the folder its route names". That
     * is not the same as "this file is left over from before PardDefender".
     *
     * A file WE copied has a manifest row, and its place on disk is final by
     * design: renaming a composition rebuilds the folders in the Project panel
     * but never moves the file, because a move after relink is a fresh
     * transaction with fresh risk - and on a Yandex.Disk folder it means
     * re-uploading the whole thing. Without this test, renaming one comp would
     * pop the "СТАРЫЙ ПРОЕКТ" section up on a perfectly healthy project and
     * offer to shuffle files that are exactly where they were put.
     *
     * So: only a misplaced file with NO manifest row is a legacy file.
     */
    function isLegacyMisplaced(item) {
        if (item.misplaced !== true) return false;
        return !PardVerify.wasCopiedByUs(item.path);
    }

    function misplacedItems() {
        var out = [], i, item;
        var report = state.report;
        if (!report || !report.items) return out;
        for (i = 0; i < report.items.length; i++) {
            item = report.items[i];
            if (isLegacyMisplaced(item)) out.push(item);
        }
        return out;
    }

    function misplacedTotals() {
        var list = misplacedItems(), i, bytes = 0;
        for (i = 0; i < list.length; i++) bytes += list[i].size || 0;
        return { list: list, count: list.length, bytes: bytes };
    }

    function adoptInPlace() {
        var report = state.report, ids = [], i, item;
        if (!report || !report.items) return;

        for (i = 0; i < report.items.length; i++) {
            item = report.items[i];
            if (item.isProxy) continue;
            /* Only what is already inside the workspace. An element still
             * sitting in Downloads is exactly what protection is for. */
            if (item.state !== "protected") continue;
            ids.push(item.id);
        }

        if (!ids.length) {
            log("Внутри рабочей папки нечего оставлять как есть.", "neutral");
            return;
        }
        pushSettings({ adoptedItems: ids, legacyRedistribute: false });
        log("Оставлено как есть: " + ids.length +
            " элем. Новые импорты защищаются как обычно.", "good");
        state.lastAuditAt = 0;
    }

    function startRedistribute() {
        var totals = misplacedTotals();
        if (!totals.count) {
            log("Всё уже лежит по местам.", "neutral");
            return;
        }
        /* Раскладывать нечем, если копирование выключено — скажем об этом
         * вместо того, чтобы молча ничего не сделать. */
        if (state.settings && state.settings.copyEnabled === false) {
            log("Копирование выключено — включите «Копировать файлы в папку " +
                "проекта», иначе раскладывать нечем.", "warn");
            return;
        }
        pushSettings({ legacyRedistribute: true, adoptedItems: [] });
        log("Раскладываю старый проект: " + totals.count + " файл. (" +
            formatBytes(totals.bytes) + ")", "work");
        state.lastAuditAt = 0;
        runPass(true);
    }

    /*
     * The pass stops itself. Leaving the flag on would mean any file the owner
     * later files by hand gets pulled back into a route folder months later,
     * which is precisely the surprise the "place on disk is final" rule exists
     * to prevent.
     */
    function maybeFinishRedistribute() {
        if (!relocating() || !state.report || !state.report.counts) return;
        /*
         * The completion test is the FILTERED list, not the host's raw count.
         * The raw count also holds files we placed ourselves whose route name
         * changed later - a renamed composition - and those are never moved,
         * so counting them would leave the mode stuck on forever.
         *
         * A file that failed to copy is still in the filtered list, so an open
         * problem cannot let the pass declare victory either.
         */
        if (misplacedItems().length > 0) return;
        pushSettings({ legacyRedistribute: false });
        log("Старый проект разложен — режим перераспределения выключен.", "good");
    }

    /* ------------------------------------------------ forgotten layers */

    /*
     * The layer sweep is a separate host call rather than part of the audit: it
     * walks every property of every composition that has a candidate, and the
     * audit runs often enough that doubling its cost would be felt. It shares
     * the audit's cadence but is skipped entirely while the setting is off.
     */
    function runLayerScan(callback) {
        PardHostAdapter.scanLayersToFile(function (raw) {
            var text = String(raw || "");
            if (text.indexOf("OK|") !== 0) { callback(null); return; }
            var body = PardCopyQueue.readText(text.substring(3));
            if (!body) { callback(null); return; }
            var parsed = null;
            try { parsed = JSON.parse(body); } catch (e) { parsed = null; }
            callback(parsed && parsed.ok ? parsed : null);
        });
    }

    function layerFindings() {
        return state.layers && state.layers.findings ? state.layers.findings : [];
    }

    function openFindingCount() {
        var list = layerFindings(), i, count = 0;
        for (i = 0; i < list.length; i++) {
            if (list[i].status !== "forgotten") count++;
        }
        return count;
    }

    function settingsList(name) {
        if (!state.settings) return [];
        if (!state.settings[name]) state.settings[name] = [];
        return state.settings[name];
    }

    function markForgotten(finding) {
        var list = settingsList("disabledLayerForgotten"), i;
        for (i = 0; i < list.length; i++) { if (list[i] === finding.key) return; }
        list.push(finding.key);
        finding.status = "forgotten";
        invalidate("layers");
        pushSettings({ disabledLayerForgotten: list });
        log("Помечено забытым: " + (finding.layerName || finding.compName), "work");
    }

    function unmarkForgotten(finding) {
        var list = settingsList("disabledLayerForgotten"), out = [], i;
        for (i = 0; i < list.length; i++) {
            if (list[i] !== finding.key) out.push(list[i]);
        }
        finding.status = "open";
        invalidate("layers");
        pushSettings({ disabledLayerForgotten: out });
    }

    /*
     * An exception without a comment is refused. A month from now the comment is
     * the only thing that explains why a layer is allowed to sit there switched
     * off, and an unexplained exception is worse than no exception at all.
     */
    function addException(finding, comment) {
        var text = String(comment || "").replace(/^\s+|\s+$/g, "");
        if (!text) {
            log("Исключение без комментария не сохраняется — напишите, почему.", "warn");
            return false;
        }
        var list = settingsList("disabledLayerExceptions"), out = [], i;
        for (i = 0; i < list.length; i++) {
            if (list[i] && list[i].key !== finding.key) out.push(list[i]);
        }
        out.push({ key: finding.key, comment: text, at: new Date().toISOString() });

        /* Drop it from the visible list immediately; the next scan agrees. */
        var findings = layerFindings(), remaining = [];
        for (i = 0; i < findings.length; i++) {
            if (findings[i].key !== finding.key) remaining.push(findings[i]);
        }
        if (state.layers) state.layers.findings = remaining;

        invalidate("layers");
        pushSettings({ disabledLayerExceptions: out });
        log("В исключения: " + (finding.layerName || finding.compName) + " — " + text, "good");
        return true;
    }

    /*
     * Moves the FILE into 00_UNUSED while leaving the layer exactly where it is.
     * The audit honours forcedUnused by treating the element as unassigned; the
     * composition is never touched.
     */
    function forceUnused(finding) {
        if (!finding.itemId) return;
        var list = settingsList("forcedUnused"), i;
        for (i = 0; i < list.length; i++) { if (list[i] === finding.itemId) return; }
        list.push(finding.itemId);
        pushSettings({ forcedUnused: list });
        log("Файл уедет в 00_UNUSED, слой в композиции остаётся: " +
            (finding.itemName || finding.layerName), "work");
        state.lastAuditAt = 0;
    }

    function revealFinding(finding) {
        function onRevealed(raw) {
            var text = String(raw || "");
            if (text.indexOf("ERROR|") === 0) {
                var code = text.substring(6);
                if (code === "COMP_GONE") {
                    log("Композиции больше нет в проекте.", "warn");
                } else if (code === "LAYER_GONE") {
                    log("Слоя больше нет в композиции — список обновится.", "warn");
                    state.lastLayerScanAt = 0;
                } else {
                    log(code, "bad");
                }
                return;
            }
            var parts = text.split("|");
            log("Открыл композицию «" + (parts[1] || finding.compName) + "»" +
                (parts[2] ? ", выделил слой «" + parts[2] + "»" : ""), "work");
        }

        if (finding.kind === "comp") {
            PardHostAdapter.revealComp(finding.compId, onRevealed);
        } else {
            PardHostAdapter.revealLayer(finding.compId, finding.layerIndex, finding.layerName, onRevealed);
        }
    }

    var LAYER_TYPE_LABELS = { comp: "Композиции", video: "Видео", image: "Изображения",
        audio: "Аудио", model: "3D-модели", other: "Другие" };

    function layerMediaType(finding) {
        if (finding.kind === "comp" || finding.mediaType === "comp") return "comp";
        var type = finding.mediaType || "";
        if (type === "design" || type === "vector") return "image";
        if (LAYER_TYPE_LABELS[type]) return type;
        /* Compatible with a report returned by an older host. */
        var match = /\.([^./]+)$/.exec(finding.path || finding.itemName || "");
        var ext = match ? match[1].toLowerCase() : "";
        if (/^(mp4|mov|avi|mxf|mkv|webm|m4v|mpg|mpeg|mts|m2ts|r3d|braw)$/.test(ext)) return "video";
        if (/^(png|jpe?g|tiff?|exr|dpx|gif|bmp|webp|psd|psb|ai|svg|eps)$/.test(ext)) return "image";
        if (/^(wav|mp3|aiff?|m4a|aac|ogg|flac|wma|opus)$/.test(ext)) return "audio";
        if (/^(obj|c4d|fbx|abc|glb|gltf|usd|usdz|e3d)$/.test(ext)) return "model";
        return "other";
    }

    function layerGroupKey(finding) {
        if (state.layersGroup === "type") return LAYER_TYPE_LABELS[layerMediaType(finding)];
        if (state.layersGroup === "comp") return finding.compName || "Без композиции";
        return "";
    }

    function renderLayers() {
        var list = layerFindings();
        el.layersSection.hidden = list.length === 0;
        if (el.layersRefresh) {
            el.layersRefresh.disabled = !!state.layersBusy;
            el.layersRefresh.className = "icon" + (state.layersBusy ? " busy" : "");
        }
        if (!list.length) { state.commentFor = ""; return; }

        var parts = [], visible = [], i;
        for (i = 0; i < list.length; i++) {
            var finding = list[i], type = layerMediaType(finding);
            if (state.layersFilter === "all" || state.layersFilter === type ||
                (state.layersFilter === "threeD" && finding.threeD)) visible.push(finding);
            parts.push([finding.key, finding.status, type, !!finding.threeD,
                finding.kind, finding.compId, finding.compName, finding.layerName,
                finding.itemName, finding.path, finding.layerIndex, finding.size]);
        }
        el.layersVisible.textContent = visible.length + " / " + list.length;
        if (state.layersGroup !== "none") {
            visible = visible.map(function (finding, index) { return { finding: finding, index: index }; });
            visible.sort(function (a, b) {
                var left = state.layersGroup === "name" ? (a.finding.layerName || a.finding.compName) : layerGroupKey(a.finding);
                var right = state.layersGroup === "name" ? (b.finding.layerName || b.finding.compName) : layerGroupKey(b.finding);
                return String(left).localeCompare(String(right)) || a.index - b.index;
            });
            visible = visible.map(function (entry) { return entry.finding; });
        }
        var signature = JSON.stringify(parts) + "|" + (state.commentFor || "") + "|" +
            state.layersFilter + "|" + state.layersGroup + "|" + !!state.layers.truncated;
        if (!changed("layers", signature)) return;

        var scroll = el.layers.scrollTop || 0;
        el.layers.innerHTML = "";
        var previousGroup = null;
        for (i = 0; i < visible.length; i++) {
            var group = layerGroupKey(visible[i]);
            if (group && group !== previousGroup) {
                var header = document.createElement("div");
                header.className = "media-group-heading";
                header.textContent = group;
                el.layers.appendChild(header);
            }
            previousGroup = group;
            el.layers.appendChild(layerRow(visible[i]));
        }
        if (!visible.length) {
            var empty = document.createElement("div");
            empty.className = "layer-more";
            empty.textContent = "Нет элементов этого типа. Выберите «Все типы».";
            el.layers.appendChild(empty);
        }
        if (state.layers && state.layers.truncated) {
            var more = document.createElement("div");
            more.className = "layer-more";
            more.textContent = "Показаны первые находки — их слишком много для одного прохода.";
            el.layers.appendChild(more);
        }
        el.layers.scrollTop = scroll;
    }

    function layerRow(finding) {
        var row = document.createElement("div");
        var type = layerMediaType(finding);
        row.className = "layer-row media-" + type +
            (finding.kind === "layer" ? " in-comp" : "") +
            (type === "comp" && finding.kind === "layer" ? " nested-comp" : "") +
            (finding.status === "forgotten" ? " forgotten" : "");

        var head = document.createElement("div");
        head.className = "layer-head";

        var dot = document.createElement("span");
        dot.className = "dot " + (finding.status === "forgotten" ? "red" : "yellow");

        var name = document.createElement("span");
        name.className = "layer-name";
        name.textContent = finding.kind === "comp"
            ? finding.compName
            : (finding.layerName || finding.itemName);
        name.onclick = function () { revealFinding(finding); };

        var where = document.createElement("span");
        where.className = "layer-where";
        where.textContent = finding.kind === "comp"
            ? "композиция"
            : finding.compName + " · слой " + finding.layerIndex;
        where.title = where.textContent;
        name.title = name.textContent;

        head.appendChild(dot);
        head.appendChild(name);
        head.appendChild(where);

        var text = document.createElement("div");
        text.className = "layer-text";
        if (finding.kind === "comp") {
            text.textContent = "Композиция не используется и не помечена";
            text.title = "Никуда не входит и не помечена — возможно, будущая рендерная композиция. Пометьте её цветом или исключите.";
        } else {
            text.textContent = finding.status === "forgotten"
                ? "Помечен забытым."
                : (type === "comp" ? "Вложенная композиция" : LAYER_TYPE_LABELS[type]) +
                  (finding.threeD ? " · 3D-слой" : "") + " · выключен";
            text.title = "Слой выключен, не корректирующий, не маска, не родитель и ни на что не влияет.";
        }

        var foot = document.createElement("div");
        foot.className = "layer-foot";

        if (state.commentFor === finding.key) {
            row.className += " editing";
            foot.appendChild(commentEditor(finding));
        } else {
            var actions = document.createElement("span");
            actions.className = "issue-actions";

            actions.appendChild(iconButton("⌕",
                finding.kind === "comp"
                    ? "Открыть композицию"
                    : "Открыть композицию и выделить слой",
                function () { revealFinding(finding); }));

            if (finding.status === "forgotten") {
                actions.appendChild(iconButton("↺", "Снять пометку «забытый»",
                    function () { unmarkForgotten(finding); }));
            } else {
                actions.appendChild(iconButton("⚑", "Пометить забытым",
                    function () { markForgotten(finding); }));
            }

            actions.appendChild(iconButton("✎", "В исключения — с комментарием",
                function () {
                    state.commentFor = finding.key;
                    invalidate("layers");
                    renderLayers();
                }));

            if (finding.kind === "layer" && finding.itemId && finding.path) {
                actions.appendChild(iconButton("↓",
                    "Отправить файл в 00_UNUSED, не трогая слой в композиции",
                    function () { forceUnused(finding); }));
            }

            var size = document.createElement("span");
            size.className = "layer-size";
            size.textContent = finding.size ? formatBytes(finding.size) : "";

            foot.appendChild(size);
            foot.appendChild(actions);
        }

        row.appendChild(head);
        row.appendChild(text);
        row.appendChild(foot);
        return row;
    }

    function commentEditor(finding) {
        var box = document.createElement("span");
        box.className = "comment-box";

        var input = document.createElement("input");
        input.type = "text";
        input.className = "comment-input";
        input.placeholder = "Почему оставляем? Комментарий обязателен";
        input.maxLength = 300;

        var save = document.createElement("button");
        save.className = "icon act";
        save.textContent = "✓";
        save.title = "Сохранить исключение";
        save.onclick = function () {
            if (addException(finding, input.value)) state.commentFor = "";
        };

        var cancel = document.createElement("button");
        cancel.className = "icon act";
        cancel.textContent = "✕";
        cancel.title = "Отмена";
        cancel.onclick = function () {
            state.commentFor = "";
            invalidate("layers");
            renderLayers();
        };

        input.onkeydown = function (event) {
            if (event.keyCode === 13) { save.onclick(); }
            if (event.keyCode === 27) { cancel.onclick(); }
        };

        box.appendChild(input);
        box.appendChild(save);
        box.appendChild(cancel);
        /* The row was just rebuilt, so focus has to be re-applied. */
        window.setTimeout(function () { try { input.focus(); } catch (e) {} }, 0);
        return box;
    }

    /* ---------------------------------------------------------------- tick */

    function auditSignature(report) {
        if (!report) return "";
        var countPart = report.counts ? [
            report.counts.total, report.counts.protected_,
            report.counts.pending, report.counts.missing
        ].join("-") : "";
        var itemsLen = (report.items || []).length;
        return (report.projectPath || "") + "|" + (report.workspace || "") + "|" + itemsLen + "|" + countPart;
    }

    function tick(force, callback) {
        if (!state.hostReady || state.busy) {
            if (callback) callback(null, "HOST_BUSY");
            return;
        }

        if (state.userPaused && !force) {
            render();
            if (callback) callback(state.report, null);
            return;
        }

        var isUnsavedOrInitial = !state.report || !state.report.projectSaved;
        var defaultInterval = isUnsavedOrInitial ? FAST_POLL_MS : 180000;
        var configured = (state.settings && typeof state.settings.scanIntervalMs === "number")
            ? state.settings.scanIntervalMs
            : defaultInterval;
        var interval = Math.min(defaultInterval, configured);

        var due = force || (Date.now() - state.lastAuditAt) >= interval;
        if (!due) {
            render();
            if (callback) callback(state.report, null);
            return;
        }

        if (state.auditing) {
            if (callback) callback(null, "ALREADY_AUDITING");
            return;
        }

        runAudit(function (report, error) {
            state.lastAuditAt = Date.now();
            if (!report) {
                state.hostError = error;
                render();
                if (callback) callback(null, error);
                return;
            }
            state.hostError = report.ok ? "" : report.error;

            if (report.projectPath !== state.projectPath) onProjectChanged(report);

            var prevSig = state.report ? auditSignature(state.report) : "";
            var newSig = auditSignature(report);
            if (state.duplicates && state.duplicates.result && prevSig && prevSig !== newSig) {
                state.duplicates.stale = true;
            }

            state.report = report;
            state.settings = report.settings || state.settings;
            state.workspace = report.workspace;
            maybeScanFonts(report);
            if (state.fontsAutoSync && report.ok && report.projectSaved &&
                    !report.workspaceIssue && !state.fontsBusy && !state.fontsNeedScan) {
                saveFontsNow(true);
            }
            if (report.workspace && !report.workspaceIssue && report.projectPath) {
                var reg = PardWorkspaceStore.registerProject(report.workspace, {
                    host: "after-effects",
                    path: report.projectPath
                }, PardWorkspaceStore.currentSession());
                if (reg && reg.conflict) {
                    log(reg.error, "warn");
                }
                publishMediaSnapshot(report);
            }
            refreshTracking(report);
            maybeFinishRedistribute();
            refreshDisk();
            maybeWeigh();
            maybeCheckPin();
            sweepProtected(!!force);
            if (callback) {
                scanLayers(!!force, function () {
                    render();
                    callback(report, null);
                });
            } else {
                maybeScanLayers(!!force);
                render();
            }

            /*
             * The legacy pass keeps going whether or not automatic mode is on:
             * the owner asked for this project to be laid out, in as many
             * batches as that takes, and it switches itself off when the last
             * misplaced file is gone.
             */
            if (state.settings && !state.paused && !state.userPaused &&
                (state.settings.autoEnabled || relocating())) {
                runPass(false);
            }
        });
    }

    function onProjectChanged(report) {
        /* Every timer, issue and counter belongs to the project it came from. */
        PardIssues.save();
        PardStats.save();

        state.seen = {};
        state.log = [];
        state.paused = null;
        state.weight = null;
        state.lastWeighAt = 0;
        state.layers = null;
        state.lastLayerScanAt = 0;
        state.layersBusy = false;
        state.layerScanSeq++;
        state.commentFor = "";
        state.projectPath = report.projectPath;
        state.cloud = null;
        state.pin = null;
        state.pinBusy = false;
        state.lastPinCheckAt = 0;
        state.confirmCleanupUntil = 0;
        state.confirmAdoptUntil = 0;
        state.confirmRedistUntil = 0;
        state.tab = "main";
        state.fonts = [];
        state.fontsStatus = null;
        state.fontsBusy = false;
        state.fontsNeedScan = true;
        state.lastFontScanAt = 0;
        state.fontScanSeq++;
        if (state.duplicates) {
            state.duplicates.result = null;
            state.duplicates.stale = false;
            state.duplicates.error = "";
            state.duplicates.progress = null;
            state.duplicates.auditSignature = "";
        }
        painted = {};

        var workspace = report.workspaceIssue ? "" : report.workspace;
        PardIssues.attach(workspace);
        PardStats.attach(workspace);
        PardVerify.attach(workspace);
        if (workspace) {
            PardWorkspaceStore.attach(workspace);
        } else {
            PardWorkspaceStore.detach();
        }

        if (workspace) {
            var meta = workspace + "/.parddefender";
            var removed = 0;

            var recovered = PardCopyQueue.recoverJournal(PardCopyQueue.journalPath(meta));
            removed += recovered.removedPartials;

            /*
             * Журнал версий до 2.3.5 был общим для двух хостов. Берём из него
             * ТОЛЬКО свои строки - у AE их ровно четыре колонки, у Premiere
             * пять - и переписываем файл без них. Удаляется он лишь когда
             * чужих строк в нём больше не осталось: откатывать копирование
             * Premiere не наше дело.
             */
            var legacy = PardCopyQueue.recoverJournal(
                PardCopyQueue.legacyJournalPath(meta),
                { ownColumns: 4, keepForeign: true }
            );
            removed += legacy.removedPartials;

            if (removed) {
                log("После сбоя убрано незавершённых копий: " + removed, "warn");
            }
            if (recovered.unattributed || legacy.unattributed) {
                /* Чужие или неопознанные .pdpart мы не удаляем - только
                 * сообщаем, что они есть. */
                log("Недописанные файлы не из нашего журнала оставлены на месте: " +
                    (recovered.unattributed + legacy.unattributed), "neutral");
            }
        }
    }

    function refreshDisk() {
        if (!state.workspace) { state.disk = null; return; }
        PardDiskSpace.query(state.workspace, function (info) {
            state.disk = info;
            renderDisk();
        });
    }

    function scanLayers(force, callback) {
        if (state.userPaused && !force) {
            if (callback) callback(state.layers);
            return;
        }
        if (!state.settings || state.settings.scanLayersEnabled === false) {
            if (!force) state.layers = null;
            if (callback) callback(null);
            return;
        }
        if (!state.workspace) {
            if (callback) callback(null);
            return;
        }
        if (state.layersBusy) {
            if (callback) callback(state.layers);
            return;
        }
        if (!force && Date.now() - state.lastLayerScanAt < state.settings.scanIntervalMs) {
            if (callback) callback(state.layers);
            return;
        }

        state.layersBusy = true;
        var seq = ++state.layerScanSeq;
        renderLayers();

        runLayerScan(function (report) {
            if (seq !== state.layerScanSeq) {
                if (callback) callback(null);
                return;
            }
            state.layersBusy = false;
            if (!report || !report.ok) {
                log("Не удалось обновить список слоёв.", "warn");
                renderLayers();
                if (callback) callback(null);
                return;
            }
            state.layers = report;
            state.lastLayerScanAt = Date.now();
            renderLayers();
            renderTabs();
            if (callback) callback(report);
        });
    }

    function maybeScanLayers(force, callback) {
        if (state.userPaused && !force) {
            if (callback) callback(state.layers);
            return;
        }
        scanLayers(!!force, callback);
    }

    function handleManualScan() {
        if (!state.hostReady || state.busy || state.auditing) return;
        log("Ручное сканирование проекта…", "work");
        showActionFeedback("");
        var startTime = Date.now();

        if (el.scanProgressBar) el.scanProgressBar.hidden = false;
        if (el.scanProgressBox) {
            el.scanProgressBox.hidden = false;
            if (el.scanProgressLabel) el.scanProgressLabel.textContent = "Сканирование проекта…";
            if (el.scanProgressStats) el.scanProgressStats.textContent = "Проверка медиафайлов и композиций…";
        }
        if (el.scanProject) {
            el.scanProject.disabled = true;
            el.scanProject.textContent = "↺ Сканирование…";
        }
        if (el.headScanBtn) {
            el.headScanBtn.disabled = true;
        }

        state.lastAuditAt = 0;
        state.lastLayerScanAt = 0;

        tick(true, function (report, error) {
            if (el.scanProject) {
                el.scanProject.disabled = !state.hostReady || state.busy || state.auditing;
                el.scanProject.textContent = "↺ СКАНИРОВАТЬ ПРОЕКТ";
            }
            if (el.headScanBtn) {
                el.headScanBtn.disabled = !state.hostReady || state.busy || state.auditing;
            }
            if (el.scanProgressBar) {
                el.scanProgressBar.hidden = !state.auditing;
            }
            if (el.scanProgressBox) {
                el.scanProgressBox.hidden = true;
            }

            if (error) {
                log("Ошибка сканирования: " + error, "bad");
                showActionFeedback("Ошибка сканирования: " + error, "bad");
                render();
                return;
            }

            if (report && !report.projectSaved) {
                log("Проект ещё не сохранён на диск. Сохраните проект (.aep).", "warn");
                showActionFeedback("Проект ещё не сохранён на диск. Сохраните проект (.aep).", "warn");
            } else if (report && report.ok) {
                var itemsCount = (report.items || []).length;
                var queueCount = (report.queue || []).length;
                var openLayers = openFindingCount();
                var missingCount = (report.counts && report.counts.missing) || 0;
                var issuesCount = (report.issues || []).length;

                var summary = "Сканирование завершено: " + itemsCount + " элементов в проекте.";
                var feedbackMsg = "";
                var feedbackTone = "good";

                if (openLayers > 0) {
                    feedbackMsg = "⚠ Найдено выключенных объектов: " + openLayers + ". Проверьте «ВЫКЛЮЧЕНО И ЗАБЫТО».";
                    feedbackTone = "warn";
                    summary += " Выключенных слоёв: " + openLayers + ".";
                    showTab("layers");
                } else if (queueCount > 0) {
                    feedbackMsg = "✓ В очереди на раскладку: " + queueCount + " элементов.";
                    feedbackTone = "good";
                    summary += " В очереди: " + queueCount + ".";
                } else if (missingCount > 0) {
                    feedbackMsg = "⚠ Потеряно файлов на диске: " + missingCount + ".";
                    feedbackTone = "warn";
                    summary += " Потеряно: " + missingCount + ".";
                } else {
                    feedbackMsg = "✓ Все файлы защищены, выключенных слоёв не обнаружено.";
                    feedbackTone = "good";
                }

                if (issuesCount > 0) summary += " Проблем: " + issuesCount + ".";
                log(summary, (queueCount > 0 || issuesCount > 0 || openLayers > 0) ? "work" : "good");
                showActionFeedback(feedbackMsg, feedbackTone, 7000);
            }
            render();
        });
    }

    function toggleUserPause(desiredState) {
        var nextState = (typeof desiredState === "boolean") ? desiredState : !state.userPaused;
        if (state.userPaused === nextState) return;
        state.userPaused = nextState;

        if (state.userPaused) {
            log("Фоновое сканирование и процессы приостановлены.", "warn");
            showActionFeedback("⏸ Сканирование и фоновые процессы приостановлены", "warn");
            render();
        } else {
            log("Фоновое сканирование и процессы возобновлены.", "work");
            showActionFeedback("▶ Сканирование возобновлено, запуск проверки…", "good");
            render();
            tick(true);
        }
    }

    /*
     * A workspace on a cloud-synced drive is the owner's normal setup and is
     * deliberately left synced - the cloud copy is the backup. The risk is the
     * other direction: the provider evicting local files to save space. A file
     * that has become a placeholder reads to the copy queue as a source that
     * opens fine and then delivers no bytes, which is the SOURCE_STALLED case.
     *
     * The check is read-only and rare. Pinning is only ever done on a press.
     */
    var PIN_CHECK_INTERVAL_MS = 900000;

    function maybeCheckPin() {
        if (state.userPaused) return;
        if (!state.workspace || !PardHousekeeping.available()) return;
        state.cloud = PardHousekeeping.cloudInfo(state.workspace);
        if (!state.cloud.cloud) { state.pin = null; return; }
        if (state.pinBusy) return;
        if (Date.now() - state.lastPinCheckAt < PIN_CHECK_INTERVAL_MS) return;
        state.lastPinCheckAt = Date.now();
        PardHousekeeping.pinState(state.workspace, function (result) {
            state.pin = result;
            invalidate("cloud");
            renderCloud();
        });
    }

    function pinWorkspace() {
        if (!state.workspace || state.pinBusy) return;
        state.pinBusy = true;
        invalidate("cloud");
        renderCloud();
        log("Закрепляю файлы проекта на компьютере…", "work");
        PardHousekeeping.pinAlways(state.workspace, function (result) {
            state.pinBusy = false;
            state.pin = result;
            state.lastPinCheckAt = Date.now();
            if (!result.ok) {
                log("Закрепить не удалось: " + result.error, "bad");
            } else if (result.allPinned) {
                log("Файлы проекта помечены как «всегда на этом компьютере». " +
                    "Синхронизация продолжает работать — облако остаётся копией.", "good");
            } else {
                log("Windows принял пометку не для всех файлов (" + result.pinned +
                    " из " + result.sampled + "). " +
                    (state.cloud ? state.cloud.label : "Клиент облака") +
                    " может не поддерживать закрепление через проводник — " +
                    "тогда включите «Всегда на этом компьютере» в его настройках.", "warn");
            }
            invalidate("cloud");
            renderCloud();
        });
    }

    function maybeWeigh() {
        if (state.userPaused) return;
        if (!state.workspace || !PardHousekeeping.available()) return;
        if (Date.now() - state.lastWeighAt < WEIGH_INTERVAL_MS) return;
        state.lastWeighAt = Date.now();
        PardHousekeeping.measure(state.workspace, function (result) {
            if (result.ok) { state.weight = result; renderDisk(); }
        });
    }

    /* -------------------------------------------------------------- render */

    function setBusyLabel(text) {
        el.busy.textContent = text || "";
        el.busy.hidden = !text;
    }

    var actionFeedbackTimer = null;
    function showActionFeedback(text, tone, durationMs) {
        if (!el.actionFeedback) return;
        if (actionFeedbackTimer) {
            window.clearTimeout(actionFeedbackTimer);
            actionFeedbackTimer = null;
        }
        if (!text) {
            el.actionFeedback.hidden = true;
            el.actionFeedback.textContent = "";
            return;
        }
        el.actionFeedback.textContent = text;
        el.actionFeedback.className = "action-feedback " + (tone || "good");
        el.actionFeedback.hidden = false;

        var ms = durationMs || 7000;
        actionFeedbackTimer = window.setTimeout(function () {
            if (el.actionFeedback) {
                el.actionFeedback.hidden = true;
            }
            actionFeedbackTimer = null;
        }, ms);
    }

    function statusFor() {
        if (!state.hostReady) {
            return { label: "ОШИБКА ЗАГРУЗКИ", tone: "red", note: state.hostError };
        }
        if (state.auditing) {
            var isInitial = !state.report || !state.report.projectSaved;
            return {
                label: isInitial ? "ПОДГОТОВКА К СКАНИРОВАНИЮ…" : "СКАНИРОВАНИЕ…",
                tone: "blue",
                note: isInitial
                    ? "Проверка сохранения проекта и структуры папок…"
                    : "Анализ ассетов и композиций проекта…"
            };
        }
        var report = state.report;
        if (!report) return { label: "ЗАПУСК…", tone: "neutral", note: "" };
        if (!report.ok) return { label: "ОШИБКА", tone: "red", note: report.error };
        if (!report.projectSaved) {
            return {
                label: "СОХРАНИТЕ ПРОЕКТ",
                tone: "red",
                note: "Пока проект не сохранён, рабочая папка неизвестна."
            };
        }
        if (report.workspaceIssue) {
            return { label: "ПРОВЕРЬТЕ ПАПКУ", tone: "yellow", note: report.workspaceIssue };
        }
        if (state.userPaused) {
            return {
                label: "ПАУЗА",
                tone: "yellow",
                note: "Фоновое сканирование и процессы приостановлены."
            };
        }
        if (state.paused) {
            return {
                label: "ПАУЗА",
                tone: "red",
                note: state.paused.reason +
                    (state.paused.detail ? " — " + state.paused.detail : "") +
                    ". Устраните причину и нажмите «Возобновить»."
            };
        }
        if (!state.settings.autoEnabled) {
            return {
                label: "РУЧНОЙ РЕЖИМ",
                tone: "blue",
                note: "Автораспределение выключено. Нажмите «Разложить сейчас»."
            };
        }
        if (PardIssues.openCount() > 0) {
            return { label: "ЕСТЬ ПРОБЛЕМЫ", tone: "yellow", note: "" };
        }
        if (report.counts.missing > 0) {
            return {
                label: "ЕСТЬ ПОТЕРЯННЫЕ",
                tone: "yellow",
                note: "Часть исходников не найдена на диске."
            };
        }
        if (report.counts.pending > 0) {
            return { label: "В ОЧЕРЕДИ", tone: "yellow", note: "" };
        }
        return { label: "ПОД ЗАЩИТОЙ", tone: "green", note: "" };
    }

    function render() {
        var status = statusFor();
        if (changed("status", status.label + "|" + status.tone + "|" + status.note)) {
            el.status.textContent = status.label;
            el.status.className = "status " + status.tone;
            el.note.textContent = status.note || "";
            el.note.hidden = !status.note;
        }
        if (el.scanProgressBar) {
            el.scanProgressBar.hidden = !state.auditing;
        }
        if (el.scanProgressBox) {
            el.scanProgressBox.hidden = !state.auditing;
        }
        el.resume.hidden = !state.paused;

        if (el.pauseProject) {
            el.pauseProject.textContent = state.userPaused
                ? "▶ ВОЗОБНОВИТЬ СКАНИРОВАНИЕ"
                : "⏸ ПРИОСТАНОВИТЬ СКАНИРОВАНИЕ";
            el.pauseProject.title = state.userPaused
                ? "Возобновить сканирование и фоновые процессы"
                : "Приостановить фоновое сканирование и процессы";
            el.pauseProject.className = "primary btn-pause-action" + (state.userPaused ? " is-paused" : "");
        }
        if (el.headPauseBtn) {
            el.headPauseBtn.textContent = state.userPaused ? "▶" : "⏸";
            el.headPauseBtn.title = state.userPaused
                ? "Возобновить сканирование и фоновые процессы"
                : "Приостановить фоновое сканирование и процессы";
            el.headPauseBtn.className = "icon head-pause-btn" + (state.userPaused ? " is-paused" : "");
            el.headPauseBtn.setAttribute("aria-label", state.userPaused ? "Возобновить процессы" : "Приостановить процессы");
        }

        var report = state.report;
        if (el.scanNow) {
            el.scanNow.hidden = !(report && !report.projectSaved && !state.auditing);
        }
        if (report && report.workspace) {
            if (changed("workspace", report.workspace)) {
                el.workspace.textContent = report.workspace.replace(/^.*\//, "");
                el.workspace.title = report.workspace;
            }
            el.workspaceRow.hidden = false;
        } else {
            el.workspaceRow.hidden = true;
        }

        if (report && report.counts) {
            var countsText =
                "Защищено " + report.counts.protected_ +
                " · Отслеживается " + report.counts.total +
                " · В очереди " + report.counts.pending +
                " · Потеряно " + report.counts.missing;
            if (changed("counts", countsText)) el.counts.textContent = countsText;
            el.counts.hidden = false;
        } else {
            el.counts.hidden = true;
        }

        if (report && report.renderComps && report.renderComps.length) {
            var names = [], i;
            for (i = 0; i < report.renderComps.length && i < 6; i++) {
                names.push(report.renderComps[i].name);
            }
            var compsText = "Рендер-композиции в корне: " + names.join(", ") +
                (report.renderComps.length > 6 ? " …" : "");
            if (changed("renderComps", compsText)) el.renderComps.textContent = compsText;
            el.renderComps.hidden = false;
        } else {
            el.renderComps.hidden = true;
        }

        var canAct = state.hostReady && report && report.ok &&
            report.projectSaved && !report.workspaceIssue && !state.busy && !state.auditing;
        el.runNow.disabled = !canAct;
        el.verifyAll.disabled = !canAct;

        if (el.scanProject) {
            el.scanProject.disabled = !state.hostReady || state.busy || state.auditing;
            el.scanProject.textContent = state.auditing ? "↺ Сканирование…" : "↺ СКАНИРОВАТЬ ПРОЕКТ";
        }
        if (el.headScanBtn) {
            el.headScanBtn.disabled = !state.hostReady || state.busy || state.auditing;
        }

        if (state.settings) {
            el.autoEnabled.checked = state.settings.autoEnabled;
            el.copyEnabled.checked = state.settings.copyEnabled;
            el.organizeEnabled.checked = state.settings.organizePanelEnabled;
            if (document.activeElement !== el.scanInterval) {
                el.scanInterval.value = Math.round(state.settings.scanIntervalMs / 60000);
            }
            if (document.activeElement !== el.settleDelay) {
                el.settleDelay.value = Math.round(state.settings.settleDelayMs / 60000);
            }
        }
        el.settingsBlock.hidden = !(report && report.projectSaved);

        renderLegend();
        renderDisk();
        renderCloud();
        renderUnused();
        renderLegacy();
        renderDuplicates();
        renderTabs();
        renderLayers();
        renderFonts();
        renderIssues();
        renderQueue();
        renderStats();
        renderUpdate();
    }

    function renderDisk() {
        if (!state.disk || !state.disk.ok) {
            el.diskRow.hidden = true;
            return;
        }
        var signature = state.disk.freeBytes + "|" + state.disk.totalBytes + "|" +
            (state.weight ? state.weight.bytes + "|" + state.weight.files : "-");
        el.diskRow.hidden = false;
        if (!changed("disk", signature)) return;

        el.diskLabel.textContent =
            "Диск " + PardDiskSpace.volumeOf(state.workspace) + " — свободно " +
            formatBytes(state.disk.freeBytes) +
            " из " + formatBytes(state.disk.totalBytes);
        el.diskFill.style.width = Math.round(state.disk.usedRatio * 100) + "%";
        el.diskFill.className = "disk-fill" +
            (state.disk.usedRatio > 0.95 ? " critical"
                : (state.disk.usedRatio > 0.85 ? " warn" : ""));

        el.diskProject.textContent = state.weight
            ? "Проект весит " + formatBytes(state.weight.bytes) +
                " · " + state.weight.files + " файл."
            : "Проект взвешивается…";
    }

    function renderUnused() {
        var totals = unusedTotals();
        var allUnused = allUnusedItems();
        var totalCount = Math.max(totals.count, allUnused.length);
        var totalBytes = totals.bytes;
        if (!totalBytes && allUnused.length) {
            for (var ubi = 0; ubi < allUnused.length; ubi++) totalBytes += (allUnused[ubi].size || 0);
        }

        var signature = totals.count + "|" + allUnused.length + "|" + totalBytes + "|" + totals.onlyCopies +
            "|" + (state.confirmCleanupUntil > Date.now() ? "confirm" : "idle") +
            "|" + (state.busy ? "busy" : "free");

        el.unusedSection.hidden = totalCount === 0;
        if (totalCount === 0) { state.confirmCleanupUntil = 0; return; }
        if (!changed("unused", signature)) return;

        el.unusedTitle.textContent = "Не используется: " + totalCount +
            " файл. · " + formatBytes(totalBytes);

        if (el.sortUnused) {
            el.sortUnused.disabled = state.busy || totalCount === 0;
            el.sortUnused.textContent = "📁 СОРТИРОВАТЬ НЕИСПОЛЬЗУЕМЫЕ В UNUSED" +
                (totalCount > 0 ? " (" + totalCount + ")" : "");
        }

        var confirming = state.confirmCleanupUntil > Date.now();
        el.cleanUnused.className = "danger-line" + (confirming ? " confirming" : "");
        el.cleanUnused.disabled = state.busy || totals.count === 0;
        el.cleanUnused.textContent = confirming
            ? "ПОДТВЕРДИТЬ: " + totals.count + " файл. В КОРЗИНУ" +
                (totals.onlyCopies
                    ? " (из них " + totals.onlyCopies + " без оригинала)"
                    : "")
            : "УБРАТЬ НЕИСПОЛЬЗУЕМЫЕ В КОРЗИНУ";
    }

    /* ------------------------------------------------------- colour legend */

    /*
     * After Effects label colours, indexed the way AE indexes them. The panel
     * shows the swatch for whatever index the settings actually use, so the
     * legend keeps telling the truth after the owner changes pinLabel or
     * sectionLabel in the settings file.
     */
    var LABEL_COLOURS = ["", "#e24b4b", "#e3d14b", "#6fd3d3", "#f0a0c8",
        "#b7a5e0", "#f0b98a", "#9fd9b8", "#5b8fe0", "#5fb85f", "#9b5fd1",
        "#e08a3c", "#9c6b4a", "#d94fa8", "#4fc3e8", "#c9b08a", "#3e7a4e"];

    var LABEL_NAMES = ["без метки", "красный", "жёлтый", "бирюзовый", "розовый",
        "лавандовый", "персиковый", "морская пена", "синий", "зелёный",
        "фиолетовый", "оранжевый", "коричневый", "фуксия", "голубой",
        "песочный", "тёмно-зелёный"];

    function labelName(index) {
        return LABEL_NAMES[index] || ("метка " + index);
    }

    function legendRule(index, title, lines) {
        var row = document.createElement("div");
        row.className = "legend-rule";

        var head = document.createElement("div");
        head.className = "legend-rule-head";

        var swatch = document.createElement("span");
        swatch.className = "legend-swatch";
        swatch.style.background = LABEL_COLOURS[index] || "transparent";
        head.appendChild(swatch);

        var name = document.createElement("span");
        name.className = "legend-name";
        name.textContent = labelName(index).toUpperCase() + " — " + title;
        head.appendChild(name);
        row.appendChild(head);

        var i;
        for (i = 0; i < lines.length; i++) {
            var line = document.createElement("div");
            line.className = "legend-line";
            line.textContent = lines[i];
            row.appendChild(line);
        }
        return row;
    }

    function renderLegend() {
        var settings = state.settings;
        el.legend.hidden = !settings;
        if (!settings) return;

        var open = settings.legendOpen !== false;
        var signature = settings.pinLabel + "|" + settings.sectionLabel + "|" + open;
        if (!changed("legend", signature)) return;

        el.legendCaret.textContent = open ? "▾" : "▸";
        el.legendBody.hidden = !open;
        if (!open) return;

        el.legendBody.innerHTML = "";

        /*
         * Kept short on purpose. This is a reminder inside a 380px panel, not
         * the manual - the full rules live in README. Every line here costs
         * height the owner asked to get back.
         */
        if (settings.pinLabel > 0) {
            el.legendBody.appendChild(legendRule(settings.pinLabel, "РУКИ ПРОЧЬ", [
                "Композиция — рендерная, остаётся в корне.",
                "Файл и слой расширение не трогает."
            ]));
        }

        if (settings.sectionLabel > 0) {
            el.legendBody.appendChild(legendRule(settings.sectionLabel, "РАЗДЕЛ", [
                "Композиция — раздел и тоже остаётся в корне.",
                "Всё внутри неё уезжает в папку с её именем — " +
                    "и в панели, и на диске.",
                "Что в нескольких разделах сразу — в _SHARED."
            ]));
        }

        var tail = document.createElement("div");
        tail.className = "legend-tail";
        tail.textContent = "Без меток: рендерная — та, которую никто не " +
            "использует или которая в очереди рендера; ветка — композиция " +
            "сразу под ней.";
        el.legendBody.appendChild(tail);
    }

    /* --------------------------------------------------------- cloud folder */

    function renderCloud() {
        var cloud = state.cloud;
        el.cloudRow.hidden = !(cloud && cloud.cloud);
        if (!cloud || !cloud.cloud) return;

        var pin = state.pin;
        var stateText = state.pinBusy
            ? "проверяю…"
            : (!pin || !pin.ok
                ? "состояние неизвестно"
                : (pin.allPinned
                    ? "файлы всегда на этом компьютере"
                    : "часть файлов может выгружаться в облако"));

        var signature = cloud.label + "|" + stateText + "|" + state.pinBusy;
        if (!changed("cloud", signature)) return;

        el.cloudText.textContent = cloud.label + " — " + stateText;
        el.cloudText.title = "Синхронизация не выключается: облако остаётся " +
            "резервной копией. Пометка означает лишь, что локальный файл не " +
            "будет выгружен ради места на диске.";
        el.cloudPin.hidden = !!(pin && pin.ok && pin.allPinned) || state.pinBusy;
    }

    /* -------------------------------------------------------- legacy project */

    function renderLegacy() {
        var report = state.report;
        var totals = misplacedTotals();
        var adopted = state.settings ? (state.settings.adoptedItems || []).length : 0;
        var show = !!(report && report.projectSaved && !report.workspaceIssue) &&
            (totals.count > 0 || relocating());

        el.legacySection.hidden = !show;
        if (!show) {
            state.confirmAdoptUntil = 0;
            state.confirmRedistUntil = 0;
            return;
        }

        var adoptArmed = state.confirmAdoptUntil > Date.now();
        var redistArmed = state.confirmRedistUntil > Date.now();
        var signature = totals.count + "|" + totals.bytes + "|" + adopted + "|" +
            relocating() + "|" + adoptArmed + "|" + redistArmed + "|" +
            (state.busy ? "busy" : "free") + "|" +
            (state.settings && state.settings.legacyRecycleOld !== false);
        if (!changed("legacy", signature)) return;

        el.legacyTitle.textContent = relocating()
            ? "СТАРЫЙ ПРОЕКТ — РАСКЛАДЫВАЮ"
            : "СТАРЫЙ ПРОЕКТ";

        el.legacyNote.textContent = relocating()
            ? "Осталось разложить: " + totals.count + " файл. · " +
                formatBytes(totals.bytes) + ". Режим выключится сам, когда всё " +
                "будет на местах."
            : "Внутри рабочей папки " + totals.count + " файл. лежит не там, " +
                "где их положило бы расширение (" + formatBytes(totals.bytes) +
                "). Решите один раз — это запомнится для этого проекта.";

        el.legacyAdopt.disabled = state.busy || relocating();
        el.legacyAdopt.className = "wide" + (adoptArmed ? " confirming" : "");
        el.legacyAdopt.textContent = adoptArmed
            ? "ПОДТВЕРДИТЬ: НИЧЕГО НЕ ТРОГАТЬ В ЭТОМ ПРОЕКТЕ"
            : "ОСТАВИТЬ КАК ЕСТЬ";

        var recycling = !state.settings || state.settings.legacyRecycleOld !== false;
        el.legacyRedistribute.disabled = state.busy || relocating();
        el.legacyRedistribute.className = "wide danger-line" +
            (redistArmed ? " confirming" : "");
        el.legacyRedistribute.textContent = redistArmed
            ? "ПОДТВЕРДИТЬ: ПЕРЕНЕСТИ " + totals.count + " ФАЙЛ." +
                (recycling ? ", СТАРЫЕ — В КОРЗИНУ" : ", СТАРЫЕ ОСТАВИТЬ")
            : "РАЗЛОЖИТЬ ВСЁ ПО МЕСТАМ";

        el.legacyRecycle.checked = recycling;
        el.legacyRecycleNote.textContent = recycling
            ? "Старая копия уедет в Корзину только после того, как новая проверена " +
                "и проект переключён на неё. Файлы за пределами рабочей папки не " +
                "трогаются никогда."
            : "Старые копии останутся на месте — проект будет весить вдвое больше.";
    }

    /* ------------------------------------------------------------------ tabs */

    /*
     * The panel is 380 pixels of a working screen, and most of what it can show
     * is not needed at any given moment. Everything that is occasional lives
     * behind a tab, and a tab whose pane has nothing in it is not drawn at all -
     * so on a healthy project there are three tabs, not five.
     */
    var TABS = [
        { name: "main", title: "ПАНЕЛЬ" },
        { name: "fonts", title: "ШРИФТЫ" },
        { name: "layers", title: "ВЫКЛЮЧЕНО И ЗАБЫТО" },
        { name: "unused", title: "НЕ ИСПОЛЬЗУЕТСЯ" },
        { name: "duplicates", title: "ДУБЛИКАТЫ" },
        { name: "legacy", title: "СТАРЫЙ ПРОЕКТ" },
        { name: "journal", title: "ЖУРНАЛ" },
        { name: "settings", title: "НАСТРОЙКИ" }
    ];

    function tabBadge(name) {
        /* Счётчик означает "требует внимания", а не "сколько тут строк":
         * помеченное забытым остаётся в списке, но больше не считается. */
        if (name === "fonts") {
            var fCount = (state.fonts && state.fonts.length) || 0;
            return fCount ? String(fCount) : "";
        }
        if (name === "layers") {
            var open = openFindingCount();
            return open ? String(open) : "";
        }
        if (name === "unused") {
            var count = Math.max(unusedTotals().count, allUnusedItems().length);
            return count ? String(count) : "";
        }
        if (name === "duplicates") {
            var res = state.duplicates && state.duplicates.result;
            var dupGroups = ((res && res.duplicateGroups) || []).concat((res && res.projectItemGroups) || []);
            return dupGroups.length ? String(dupGroups.length) : "";
        }
        if (name === "legacy") {
            var misplaced = misplacedTotals().count;
            return misplaced ? String(misplaced) : "";
        }
        return "";
    }

    function tabAvailable(name) {
        var report = state.report;
        var live = !!(report && report.projectSaved && !report.workspaceIssue);
        if (name === "main") return true;
        if (!live) return false;
        /* These exist only while there is something to act on. */
        if (name === "fonts") {
            if (state.tab === "fonts") return true;
            return !!(state.fonts && state.fonts.length > 0);
        }
        if (name === "layers") return layerFindings().length > 0;
        if (name === "unused") return allUnusedItems().length > 0 || unusedTotals().count > 0;
        if (name === "duplicates") {
            if (state.tab === "duplicates" || (state.duplicates && state.duplicates.scanning)) return true;
            if (!state.duplicates || !state.duplicates.result) return false;
            var res = state.duplicates.result;
            var hasGroups = (res.duplicateGroups && res.duplicateGroups.length > 0) ||
                            (res.projectItemGroups && res.projectItemGroups.length > 0);
            var hasErrors = (res.errors && res.errors.length > 0) || !!state.duplicates.error;
            return hasGroups || hasErrors;
        }
        if (name === "legacy") return misplacedTotals().count > 0 || relocating();
        return true;
    }

    function showTab(name) {
        state.tab = name;
        invalidate("tabs");
        render();
    }

    function renderTabs() {
        var i, tab, available = [], signature = [];

        for (i = 0; i < TABS.length; i++) {
            tab = TABS[i];
            if (!tabAvailable(tab.name)) continue;
            available.push(tab);
            signature.push(tab.name + ":" + tabBadge(tab.name));
        }

        /* The active tab can vanish under the owner - the last unused file gets
         * cleaned up, the legacy pass finishes. Fall back rather than showing
         * an empty panel with no way back. */
        var stillThere = false;
        for (i = 0; i < available.length; i++) {
            if (available[i].name === state.tab) { stillThere = true; break; }
        }
        if (!stillThere) state.tab = "main";
        el.panel.className = "panel" + (state.tab === "layers" ? " layers-active" : "");

        for (i = 0; i < TABS.length; i++) {
            el.panes[TABS[i].name].hidden = TABS[i].name !== state.tab;
        }

        /* One tab is no choice at all; the bar only earns its height at two. */
        el.tabs.hidden = available.length < 2;
        if (el.tabs.hidden) return;
        if (!changed("tabs", signature.join(",") + "|" + state.tab)) return;

        el.tabs.innerHTML = "";
        for (i = 0; i < available.length; i++) {
            el.tabs.appendChild(tabButton(available[i]));
        }
    }

    function tabButton(tab) {
        var button = document.createElement("button");
        button.className = "tab" + (tab.name === state.tab ? " active" : "");
        button.appendChild(document.createTextNode(tab.title));

        var badge = tabBadge(tab.name);
        if (badge) {
            var mark = document.createElement("span");
            mark.className = "badge";
            mark.textContent = badge;
            button.appendChild(mark);
        }

        button.onclick = function () { showTab(tab.name); };
        return button;
    }

    function toneForIssue(record) {
        if (record.klass === "system") return "red";
        if (record.klass === "owner") return "yellow";
        if (record.klass === "permanent") return "grey";
        return "blue";
    }

    function iconButton(glyph, title, handler) {
        var button = document.createElement("button");
        button.className = "icon act";
        button.textContent = glyph;
        button.title = title;
        button.onclick = handler;
        return button;
    }

    /*
     * Where a given element physically is, on both sides:
     *
     *   internal - the copy inside the workspace, if one exists yet
     *   external - the original it came from, wherever that was
     *
     * A protected element has both: the manifest remembers where it came from.
     * A pending one has only the external original - unless a copy was already
     * made and the relink failed, in which case the copy is on disk too and is
     * exactly what the owner will want to look at.
     */
    function locationsFor(id, fallbackPath, fallbackDest) {
        var internal = "", external = "", item = null, i;
        var items = state.report && state.report.items ? state.report.items : [];

        for (i = 0; i < items.length; i++) {
            if (items[i].id === id) { item = items[i]; break; }
        }

        if (item) {
            if (item.state === "protected") {
                internal = item.path;
                var record = PardVerify.recordFor(item.path);
                external = record ? record.sourcePath : "";
            } else {
                external = item.path;
                if (item.destPath && PardCopyQueue.statOf(item.destPath)) {
                    internal = item.destPath;
                }
            }
        } else {
            /* The element is gone from the project, but the issue row still
             * remembers the paths it was recorded with. */
            external = fallbackPath || "";
            if (fallbackDest && PardCopyQueue.statOf(fallbackDest)) {
                internal = fallbackDest;
            }
        }

        /* Never offer one path twice under two different labels. */
        if (internal && external &&
            String(internal).toLowerCase() === String(external).toLowerCase()) {
            external = "";
        }
        return { internal: internal, external: external };
    }

    /*
     * Opens a location and, when it cannot, says exactly why. "Нажимаю и ничего
     * не происходит" was the entire complaint about the previous button.
     */
    function revealAndReport(target, label) {
        var result = PardHousekeeping.revealFile(target);
        if (result.code === "selected") return;
        if (result.code === "folder") {
            log(label + ": открыл папку — выделить сам файл не получилось.", "work");
            return;
        }
        if (result.code === "fileGone") {
            log(label + " недоступен: файл удалён или перемещён. Открыл его папку — " +
                result.folder, "warn");
            return;
        }
        if (result.code === "missing") {
            log(label + " недоступен: по этому пути нет ни файла, ни папки — " +
                result.path, "warn");
            return;
        }
        log(label + ": не удалось открыть проводник.", "bad");
    }

    function showInProject(id, name) {
        PardHostAdapter.selectItemById(id, function (raw) {
            var text = String(raw || "");
            if (text.indexOf("ERROR|") === 0) { log(text.substring(6), "bad"); return; }
            /*
             * There is no ExtendScript call that expands a collapsed folder, so
             * when the item is buried the panel says where it is instead of
             * pretending the selection was enough.
             */
            var parts = text.split("|");
            var folder = parts.length > 2 ? parts[2] : "";
            log("В проекте: " + (name || parts[1] || "") +
                (folder ? "  →  " + folder : "  →  корень проекта"), "work");
        });
    }

    function renderIssues() {
        var list = PardIssues.all();
        el.issuesSection.hidden = list.length === 0;
        if (!list.length) return;

        /*
         * The retry countdown is bucketed to whole minutes on purpose: a
         * per-second signature would repaint the list every tick and put the
         * scroll jitter straight back.
         */
        var parts = [], i;
        for (i = 0; i < list.length && i < 20; i++) {
            parts.push(list[i].key + ":" + list[i].code + ":" + list[i].attempts +
                ":" + (list[i].ignored ? 1 : 0) +
                ":" + Math.round((list[i].nextAttemptAt || 0) / 60000));
        }
        var signature = PardIssues.openCount() + "|" + parts.join(",");
        if (!changed("issues", signature)) return;

        el.issuesTitle.textContent = "ПРОБЛЕМЫ (" + PardIssues.openCount() + ")";
        el.issues.innerHTML = "";
        for (i = 0; i < list.length && i < 20; i++) {
            el.issues.appendChild(issueRow(list[i]));
        }
    }

    function issueRow(record) {
        var row = document.createElement("div");
        row.className = "issue-row" + (record.ignored ? " ignored" : "");
        row.title = record.detail || record.text;

        var head = document.createElement("div");
        head.className = "issue-head";

        var dot = document.createElement("span");
        dot.className = "dot " + toneForIssue(record);

        var name = document.createElement("span");
        name.className = "issue-name";
        name.textContent = record.name;
        if (record.id) {
            name.onclick = function () { showInProject(record.id, record.name); };
        }

        head.appendChild(dot);
        head.appendChild(name);

        var text = document.createElement("div");
        text.className = "issue-text";
        /* The copied-but-not-linked case is worth saying out loud: the bytes are
         * safe even though the project is not yet pointing at them. */
        text.textContent = (record.copied ? "копия готова, " : "") + record.text;

        var foot = document.createElement("div");
        foot.className = "issue-foot";

        var schedule = document.createElement("span");
        schedule.className = "issue-schedule";
        schedule.textContent = "попыток " + record.attempts + " · " +
            PardIssues.formatSchedule(record);

        var actions = document.createElement("span");
        actions.className = "issue-actions";

        actions.appendChild(iconButton("↺", "Повторить сейчас", function () {
            PardIssues.retryNow(record.key);
            PardIssues.save();
            invalidate("issues");
            log("Повтор: " + record.name, "work");
            runPass(true);
        }));

        if (record.id) {
            actions.appendChild(iconButton("⌕", "Показать в панели Project",
                function () { showInProject(record.id, record.name); }));
        }

        /*
         * Two separate destinations, because they answer different questions:
         * "где лежит копия внутри проекта" and "где лежал оригинал". A file can
         * have one, both, or neither, so each button only appears when there is
         * something to open.
         */
        var places = locationsFor(record.id, record.path, record.destPath);
        if (places.internal) {
            actions.appendChild(iconButton("⌂", "Внутренний источник — копия в папке проекта:\n" +
                places.internal,
                function () { revealAndReport(places.internal, "Внутренний источник"); }));
        }
        if (places.external) {
            actions.appendChild(iconButton("↗", "Внешний источник — оригинал:\n" + places.external,
                function () { revealAndReport(places.external, "Внешний источник"); }));
        }

        actions.appendChild(iconButton("✕", "Убрать из списка", function () {
            PardIssues.ignore(record.key);
            PardIssues.save();
            invalidate("issues");
            renderIssues();
        }));

        foot.appendChild(schedule);
        foot.appendChild(actions);

        row.appendChild(head);
        row.appendChild(text);
        row.appendChild(foot);
        return row;
    }

    function renderQueue() {
        var report = state.report;
        if (!report || !report.items) { el.queueSection.hidden = true; return; }

        var rows = [], i, item;
        for (i = 0; i < report.items.length && rows.length < 20; i++) {
            item = report.items[i];
            if (item.state !== "pending" && item.state !== "missing") continue;
            rows.push(item);
        }
        el.queueSection.hidden = rows.length === 0;
        if (!rows.length) return;

        var parts = [];
        for (i = 0; i < rows.length; i++) {
            parts.push(rows[i].id + ":" + rows[i].state + ":" + rows[i].branchResolved);
        }
        if (!changed("queue", parts.join(","))) return;

        el.queueTitle.textContent = "ОЧЕРЕДЬ (" + rows.length + ")";
        el.queue.innerHTML = "";

        for (i = 0; i < rows.length; i++) {
            var row = document.createElement("div");
            row.className = "queue-row";
            var destDisplay = rows[i].destPath || rows[i].destRel;
            if (rows[i].premiereCanonicalPath) {
                row.title = "Внешний (приоритет Premiere): " + rows[i].path + "\n→ [Premiere] " + rows[i].premiereCanonicalPath;
            } else {
                row.title = (rows[i].state === "protected" ? "Внутренний: " : "Внешний: ") +
                    rows[i].path + "\n→ " + destDisplay;
            }

            var dot = document.createElement("span");
            dot.className = "dot " + (rows[i].state === "missing" ? "red"
                : (rows[i].premiereCanonicalPath ? "green" : (rows[i].unassigned ? "grey" : "yellow")));

            var name = document.createElement("span");
            name.className = "queue-name";
            name.textContent = rows[i].name;

            var target = document.createElement("span");
            target.className = "queue-target";
            target.textContent = rows[i].state === "missing"
                ? "нет на диске"
                : (rows[i].premiereCanonicalPath
                    ? "Premiere (перелинковка)"
                    : (rows[i].unassigned ? "не в композициях" : rows[i].branchResolved));

            row.appendChild(dot);
            row.appendChild(name);
            row.appendChild(target);
            row.onclick = (function (id, itemName) {
                return function () { showInProject(id, itemName); };
            })(rows[i].id, rows[i].name);

            el.queue.appendChild(row);
        }
    }

    function statLine(text, sessionText) {
        var row = document.createElement("div");
        row.innerHTML = text;
        if (sessionText) {
            var span = document.createElement("span");
            span.className = "stat-session";
            span.textContent = "  " + sessionText;
            row.appendChild(span);
        }
        return row;
    }

    function renderStats() {
        var report = state.report;
        el.statsSection.hidden = !(report && report.projectSaved && !report.workspaceIssue);
        if (el.statsSection.hidden) return;

        var total = PardStats.total();
        var session = PardStats.session();
        var signature = [total.filesProcessed, total.bytesCopied, total.filesReused,
            total.bytesSaved, total.panelMoves, total.sequencesProcessed,
            total.errorsTotal, total.filesRelocated, PardIssues.openCount(),
            total.lastPassAt].join("|");
        if (!changed("stats", signature)) return;

        el.stats.innerHTML = "";
        el.stats.appendChild(statLine(
            "Обработано <b>" + total.filesProcessed + "</b> файл. · <b>" +
            formatBytes(total.bytesCopied) + "</b>",
            session.filesProcessed ? "+" + session.filesProcessed : ""
        ));
        el.stats.appendChild(statLine(
            "Переиспользовано <b>" + total.filesReused + "</b> · сэкономлено <b>" +
            formatBytes(total.bytesSaved) + "</b>",
            session.filesReused ? "+" + session.filesReused : ""
        ));
        el.stats.appendChild(statLine(
            "Разложено в панели <b>" + total.panelMoves + "</b> · секвенций <b>" +
            total.sequencesProcessed + "</b>",
            session.panelMoves ? "+" + session.panelMoves : ""
        ));
        el.stats.appendChild(statLine(
            "Ошибок за всё время <b>" + total.errorsTotal + "</b> · сейчас открыто <b>" +
            PardIssues.openCount() + "</b>"
        ));

        /* Only shown once the legacy pass has actually removed something. It is
         * the one counter that stands for deleted files, and it should be
         * visible for as long as the project exists. */
        if (total.filesRelocated) {
            el.stats.appendChild(statLine(
                "Старых копий убрано в Корзину <b>" + total.filesRelocated + "</b>",
                session.filesRelocated ? "+" + session.filesRelocated : ""
            ));
        }

        var since = PardStats.formatDate(total.createdAt);
        var last = PardStats.formatTime(total.lastPassAt);
        el.stats.appendChild(statLine(
            (since ? "Под защитой с <b>" + since + "</b>" : "") +
            (last ? " · последний проход <b>" + last + "</b>" : "")
        ));
    }

    function renderUpdate() {
        if (!state.update) { el.update.hidden = true; return; }
        el.update.hidden = false;
        if (!changed("update", state.update.version)) return;
        el.updateVersion.textContent = state.update.version;
        el.updateSummary.textContent = state.update.summary;

        if (el.updateChangelog && el.updateChangelogContainer) {
            var changes = state.update.changes || [];
            if (changes.length > 0) {
                el.updateChangelog.innerHTML = "";
                var ul = document.createElement("ul");
                for (var ci = 0; ci < changes.length; ci++) {
                    var li = document.createElement("li");
                    li.textContent = changes[ci];
                    ul.appendChild(li);
                }
                el.updateChangelog.appendChild(ul);
                el.updateChangelogContainer.hidden = false;
                el.updateChangelog.hidden = true;
                if (el.updateDetailsToggle) el.updateDetailsToggle.textContent = "Что нового ▾";
            } else {
                el.updateChangelogContainer.hidden = true;
            }
        }
    }

    function renderLog() {
        if (!el.log) return;
        var signature = state.log.length +
            (state.log.length ? "|" + state.log[0].time.getTime() : "");
        el.logSection.hidden = state.log.length === 0;
        if (!state.log.length || !changed("log", signature)) return;

        el.log.innerHTML = "";
        var i, entry, row;
        for (i = 0; i < state.log.length && i < 12; i++) {
            entry = state.log[i];
            row = document.createElement("div");
            row.className = "log-row " + entry.tone;
            row.textContent = pad(entry.time.getHours()) + ":" +
                pad(entry.time.getMinutes()) + "  " + entry.message;
            el.log.appendChild(row);
        }
    }

    function pad(n) { return (n < 10 ? "0" : "") + n; }

    /* ------------------------------------------------------------ settings */

    function pushSettings(changes) {
        if (!state.settings) return;
        var key;
        for (key in changes) {
            if (changes.hasOwnProperty(key)) state.settings[key] = changes[key];
        }
        var planPath = tempRoot() + "/settings.json";
        if (!PardCopyQueue.writeText(planPath, JSON.stringify(state.settings))) {
            log("Настройки не удалось записать во временный файл.", "bad");
            return;
        }
        PardHostAdapter.writeSettingsFromFile(planPath, function (raw) {
            var parsed = null;
            try { parsed = JSON.parse(String(raw || "")); } catch (e) { parsed = null; }
            if (parsed && parsed.ok) {
                state.settings = parsed.settings;
                render();
            } else {
                log("Настройки не сохранились: " +
                    (parsed ? parsed.error : "хост не ответил"), "bad");
            }
        });
    }

    function minutesFrom(input, fallbackMs) {
        var value = Number(input.value);
        if (!isFinite(value) || value < 0) return fallbackMs;
        return Math.round(value) * 60000;
    }

    /* ------------------------------------------------------------- duplicates */

    function scanDuplicates() {
        if (!state.report || !state.report.workspace || (state.duplicates && state.duplicates.scanning)) return;
        var token = { cancelled: false };
        state.duplicates.scanning = true;
        state.duplicates.error = "";
        state.duplicates.cancelToken = token;
        state.duplicates.progress = {
            phase: "init",
            scannedFiles: 0,
            totalFiles: (state.report.items || []).length,
            scannedBytes: 0,
            totalBytes: 0,
            percent: 0
        };
        invalidate("duplicates");
        invalidate("tabs");
        render();

        var scanWorkspace = state.report.workspace;
        var scanAuditSig = auditSignature(state.report);

        PardDuplicateIndex.scan({
            workspaceRoot: scanWorkspace,
            items: state.report.items || [],
            cancelToken: token,
            onProgress: function (p) {
                if (token.cancelled) return;
                state.duplicates.progress = p;
                invalidate("duplicates");
                render();
            }
        }, function (err, res) {
            state.duplicates.scanning = false;
            state.duplicates.cancelToken = null;
            if (err) {
                if (err.message === "CANCELLED") {
                    log("Поиск дубликатов отменён.", "neutral");
                } else {
                    state.duplicates.error = err.message || "Ошибка поиска дубликатов";
                    log("Ошибка поиска дубликатов: " + state.duplicates.error, "bad");
                }
            } else if (res) {
                state.duplicates.result = res;
                state.duplicates.stale = false;
                state.duplicates.auditSignature = scanAuditSig;
                var totalFound = (res.duplicateGroups || []).length + (res.projectItemGroups || []).length;
                log("Поиск дубликатов завершён. Найдено групп: " + totalFound +
                    ((res.projectItemGroups && res.projectItemGroups.length) ? " (в проекте: " + res.projectItemGroups.length + ")" : ""), "good");
                cleanObsoleteOverrides(res);
            }
            invalidate("duplicates");
            invalidate("tabs");
            render();
        });
    }

    function cancelDuplicatesScan() {
        if (state.duplicates && state.duplicates.cancelToken) {
            state.duplicates.cancelToken.cancelled = true;
        }
    }

    function cleanObsoleteOverrides(res) {
        if (!state.settings || !state.settings.duplicateCanonicalOverrides) return;
        var overrides = state.settings.duplicateCanonicalOverrides;
        var activeContentIds = {};
        var allGroups = (res.duplicateGroups || []).concat(res.projectItemGroups || []);
        for (var i = 0; i < allGroups.length; i++) {
            activeContentIds[allGroups[i].contentId] = true;
        }
        var changed = false;
        for (var cId in overrides) {
            if (overrides.hasOwnProperty(cId) && !activeContentIds[cId]) {
                delete overrides[cId];
                changed = true;
            }
        }
        if (changed) {
            pushSettings({ duplicateCanonicalOverrides: overrides });
        }
    }

    function setCanonicalOverride(contentId, filePath) {
        if (!state.settings) return;
        if (!state.settings.duplicateCanonicalOverrides) {
            state.settings.duplicateCanonicalOverrides = {};
        }
        state.settings.duplicateCanonicalOverrides[contentId] = filePath;
        pushSettings({ duplicateCanonicalOverrides: state.settings.duplicateCanonicalOverrides });
        invalidate("duplicates");
        render();
    }

    function renderDuplicates() {
        var dup = state.duplicates;
        if (!dup || !el.duplicatesScan) return;

        if (dup.scanning) {
            el.duplicatesScan.disabled = true;
            if (el.duplicatesScanSettings) el.duplicatesScanSettings.disabled = true;
            el.duplicatesProgressBox.hidden = false;
            var p = dup.progress || {};
            var pct = p.percent || 0;
            el.duplicatesProgressFill.style.width = pct + "%";
            var statsTxt = (p.scannedFiles || 0) + " из " + (p.totalFiles || 0) + " файлов";
            if (p.totalBytes) {
                statsTxt += " · " + formatBytes(p.scannedBytes || 0) + " из " + formatBytes(p.totalBytes);
            }
            el.duplicatesProgressStats.textContent = statsTxt;
        } else {
            var canScan = !!(state.report && state.report.workspace && state.report.projectSaved);
            el.duplicatesScan.disabled = !canScan;
            if (el.duplicatesScanSettings) {
                el.duplicatesScanSettings.disabled = !canScan;
            }
            el.duplicatesProgressBox.hidden = true;
        }

        el.duplicatesStale.hidden = !dup.stale;
        el.duplicatesScan.textContent = dup.stale ? "ОБНОВИТЬ ДУБЛИКАТЫ" : "НАЙТИ ДУБЛИКАТЫ";

        if (el.duplicatesRecoverable) {
            var recoverable = (typeof PardConsolidation !== "undefined" && state.report && state.report.workspace)
                ? PardConsolidation.findRecoverableOperation(state.report.workspace, state.report.projectId)
                : null;
            if (recoverable) {
                el.duplicatesRecoverable.hidden = false;
                if (el.duplicatesRecoverableText) {
                    el.duplicatesRecoverableText.textContent = "Прерванная операция объединения: " +
                        recoverable.operationId + " (" + recoverable.state + ").";
                }
                if (el.duplicatesRecoverableBtn) {
                    el.duplicatesRecoverableBtn.onclick = function () {
                        resumeRecoverableOperation(recoverable);
                    };
                }
            } else {
                el.duplicatesRecoverable.hidden = true;
            }
        }

        var res = dup.result;
        if (!res) {
            el.duplicatesSummary.hidden = true;
            el.duplicatesErrorsSection.hidden = true;
            if (changed("duplicates-list", "empty")) {
                el.duplicatesList.innerHTML = "";
            }
            return;
        }

        var groups = (res.duplicateGroups || []).concat(res.projectItemGroups || []);
        var errors = res.errors || [];
        var overrides = (state.settings && state.settings.duplicateCanonicalOverrides) || {};

        var signature = [
            dup.stale ? "stale" : "fresh",
            dup.scanning ? "scanning" : "idle",
            groups.length,
            res.reclaimableBytes,
            errors.length,
            state.consolidationGroupId || "none",
            JSON.stringify(overrides)
        ].join("|");

        if (!changed("duplicates-list", signature)) return;

        var projDupCount = 0;
        for (var g = 0; g < groups.length; g++) {
            if (groups[g].kind === "project-item") projDupCount++;
        }
        var summaryText = "Найдено групп дубликатов: " + groups.length;
        if (projDupCount > 0) {
            summaryText += " (в проекте: " + projDupCount + ")";
        }
        if (res.reclaimableBytes > 0) {
            summaryText += " · На диске освободится: " + formatBytes(res.reclaimableBytes);
        }
        el.duplicatesSummary.textContent = summaryText;

        el.duplicatesList.innerHTML = "";
        if (groups.length === 0) {
            var emptyMsg = document.createElement("div");
            emptyMsg.className = "duplicates-empty";
            emptyMsg.textContent = "Точных дубликатов не обнаружено.";
            el.duplicatesList.appendChild(emptyMsg);
        } else {
            for (var i = 0; i < groups.length; i++) {
                el.duplicatesList.appendChild(renderDuplicateGroup(groups[i], overrides));
            }
        }

        if (errors.length > 0) {
            el.duplicatesErrorsSection.hidden = false;
            el.duplicatesErrors.innerHTML = "";
            for (var e = 0; e < errors.length; e++) {
                el.duplicatesErrors.appendChild(renderDuplicateError(errors[e]));
            }
        } else {
            el.duplicatesErrorsSection.hidden = true;
        }
    }

    function renderDuplicateGroup(group, overrides) {
        var isProjItem = (group.kind === "project-item");
        var item = document.createElement("div");
        item.className = "duplicate-group" + (isProjItem ? " is-project-item" : "");

        var head = document.createElement("div");
        head.className = "duplicate-group-head";

        var title = document.createElement("span");
        title.className = "duplicate-group-title";
        if (isProjItem) {
            title.textContent = "Дубликаты в проекте · " + group.files.length + " элементов";
        } else {
            var kindName = group.kind === "sequence" ? "Секвенция" : (group.kind === "proxy" ? "Proxy" : "Файл");
            title.textContent = kindName + " · " + formatBytes(group.size) + " за копию";
        }
        head.appendChild(title);

        var reclaim = document.createElement("span");
        reclaim.className = "duplicate-group-reclaim" + (isProjItem ? " project" : "");
        reclaim.textContent = isProjItem
            ? "Один исходник"
            : ("+" + formatBytes(group.reclaimableBytes) + " освободится");
        head.appendChild(reclaim);

        item.appendChild(head);

        var recBox = document.createElement("div");
        recBox.className = "duplicate-group-rec";
        var reasonStr = (group.reasons || []).join("; ");
        recBox.textContent = "Рекомендация: " + (reasonStr ? reasonStr : "Оптимальный элемент");
        item.appendChild(recBox);

        var effectiveCanonical = overrides[group.contentId] || group.recommendedCanonical;

        var filesBox = document.createElement("div");
        filesBox.className = "duplicate-files";

        for (var f = 0; f < group.files.length; f++) {
            var file = group.files[f];
            var isCan = isProjItem
                ? (String(file.id) === String(effectiveCanonical))
                : (PardDuplicateIndex.normalizePath(file.path) === PardDuplicateIndex.normalizePath(effectiveCanonical));

            var row = document.createElement("div");
            row.className = "duplicate-file-row" + (isCan ? " is-canonical" : "");

            var top = document.createElement("div");
            top.className = "duplicate-file-top";

            var radio = document.createElement("input");
            radio.type = "radio";
            radio.setAttribute("type", "radio");
            radio.name = "canonical-" + group.groupId;
            radio.checked = isCan;
            (function (cId, canVal) {
                radio.onchange = function () {
                    setCanonicalOverride(cId, canVal);
                };
            })(group.contentId, isProjItem ? file.id : file.path);
            top.appendChild(radio);

            if (isCan) {
                var canBadge = document.createElement("span");
                canBadge.className = "canonical-badge";
                canBadge.textContent = isProjItem ? "ОСНОВНОЙ" : "КАНОНИКАЛ";
                top.appendChild(canBadge);
            }

            var pSpan = document.createElement("span");
            pSpan.className = "duplicate-file-path";
            if (isProjItem) {
                pSpan.textContent = file.name + " (ID: " + file.id + ")";
                pSpan.title = "Путь к исходнику: " + file.path;
            } else {
                pSpan.textContent = file.path;
                pSpan.title = file.path;
            }
            top.appendChild(pSpan);

            var revBtn = document.createElement("button");
            revBtn.className = "icon";
            revBtn.innerHTML = "&#128194;";
            revBtn.title = "Показать в проводнике";
            (function (fPath) {
                revBtn.onclick = function () {
                    revealAndReport(fPath, "Дубликат");
                };
            })(file.path);
            top.appendChild(revBtn);

            row.appendChild(top);

            var meta = document.createElement("div");
            meta.className = "duplicate-file-meta";
            if (isProjItem) {
                var compNames = (file.usedInComps || []).map(function (c) { return c.name; }).join(", ");
                var usageText = (Number(file.usedInCount) > 0)
                    ? ("Используется в " + file.usedInCount + " комп." + (compNames ? " (" + compNames + ")" : ""))
                    : "Не используется в композициях";
                meta.textContent = usageText + " · Исходник: " + file.path;
            } else {
                var refsCount = (file.references || []).length;
                var ownerText = file.isOwned ? "проект (assets.tsv)" : (file.inWorkspace ? "в рабочей папке" : "вне проекта");
                meta.textContent = refsCount + " ссылок в проекте · Владелец: " + ownerText;
            }
            row.appendChild(meta);

            filesBox.appendChild(row);
        }

        item.appendChild(filesBox);

        if (group.files && group.files.length > 1) {
            var actBox = document.createElement("div");
            actBox.className = "duplicate-group-actions";

            var consBtn = document.createElement("button");
            consBtn.className = "btn";

            var isArm = (state.consolidationGroupId === group.groupId && Date.now() < state.consolidationConfirmUntil);
            if (isProjItem) {
                if (isArm) {
                    consBtn.className = "btn btn-warn";
                    consBtn.textContent = "ПОДТВЕРДИТЬ: ОБЪЕДИНИТЬ В ПРОЕКТЕ (удалить " + (group.files.length - 1) + " дубликатов)";
                    consBtn.onclick = function () {
                        executeProjectItemConsolidation(group, effectiveCanonical);
                    };
                } else {
                    consBtn.textContent = "ОБЪЕДИНИТЬ ЭЛЕМЕНТЫ В ПРОЕКТЕ";
                    consBtn.onclick = function () {
                        state.consolidationGroupId = group.groupId;
                        state.consolidationConfirmUntil = Date.now() + 6000;
                        invalidate("duplicates-list");
                        render();
                        setTimeout(function () {
                            if (state.consolidationGroupId === group.groupId) {
                                state.consolidationGroupId = null;
                                state.consolidationConfirmUntil = 0;
                                invalidate("duplicates-list");
                                render();
                            }
                        }, 6050);
                    };
                }
            } else {
                if (isArm) {
                    consBtn.className = "btn btn-warn";
                    consBtn.textContent = "ПОДТВЕРДИТЬ ОБЪЕДИНЕНИЕ (оригиналы не удаляются)";
                    consBtn.onclick = function () {
                        executeConsolidation(group, effectiveCanonical);
                    };
                } else {
                    consBtn.textContent = "ОБЪЕДИНИТЬ В ОДИН ФАЙЛ";
                    consBtn.onclick = function () {
                        state.consolidationGroupId = group.groupId;
                        state.consolidationConfirmUntil = Date.now() + 6000;
                        invalidate("duplicates-list");
                        render();
                        setTimeout(function () {
                            if (state.consolidationGroupId === group.groupId) {
                                state.consolidationGroupId = null;
                                state.consolidationConfirmUntil = 0;
                                invalidate("duplicates-list");
                                render();
                            }
                        }, 6050);
                    };
                }
            }

            actBox.appendChild(consBtn);
            item.appendChild(actBox);
        }

        return item;
    }

    function executeProjectItemConsolidation(group, canonicalId) {
        if (state.busy || state.consolidationBusy) return;
        if (!state.report) return;

        state.consolidationBusy = true;
        state.consolidationGroupId = null;
        state.consolidationConfirmUntil = 0;
        showActionFeedback("");
        setBusyLabel("Объединение элементов в проекте…");
        log("Объединение дубликатов проекта в основной элемент ID " + canonicalId + "…", "work");
        render();

        var duplicateIds = [];
        for (var i = 0; i < group.files.length; i++) {
            var fId = String(group.files[i].id);
            if (fId !== String(canonicalId)) {
                duplicateIds.push(fId);
            }
        }

        var plan = {
            canonicalId: String(canonicalId),
            duplicateIds: duplicateIds
        };

        PardHostAdapter.consolidateProjectItemsJson(plan, function (raw) {
            state.consolidationBusy = false;
            setBusyLabel("");
            var res = null;
            try { res = JSON.parse(String(raw || "")); } catch (e) { res = null; }

            if (!res || !res.ok) {
                var errMsg = res ? res.error : ("Сбой хоста: " + raw);
                log("Ошибка объединения элементов проекта: " + errMsg, "bad");
                recordActionIssue("CONSOLIDATE_PROJECT_ITEMS_FAILED",
                    "Объединение элементов проекта", errMsg);
                showActionFeedback("Ошибка объединения: " + errMsg, "bad");
            } else {
                var msg = "✓ Элементы проекта объединены: перелинковано слоёв: " +
                    res.relinkedLayers + ", удалено дубликатов: " + res.removedItems + ".";
                log("✅ " + msg, "good");
                showActionFeedback(msg, "good", 8000);
                PardIssues.clear("sys:CONSOLIDATE_PROJECT_ITEMS_FAILED");
                PardIssues.save();
            }

            if (state.duplicates) {
                state.duplicates.stale = true;
            }
            invalidate("duplicates");
            invalidate("duplicates-list");
            render();
            tick(true);
        });
    }

    function executeConsolidation(group, canonicalPath) {
        if (state.busy || state.consolidationBusy) return;
        if (!state.report || !state.report.workspace) return;
        if (typeof PardConsolidation === "undefined") return;

        state.consolidationBusy = true;
        state.consolidationGroupId = null;
        state.consolidationConfirmUntil = 0;
        showActionFeedback("");
        setBusyLabel("Объединяю дубликаты…");
        log("Объединение дубликатов в " + canonicalPath + "…", "work");
        render();

        PardConsolidation.run({
            workspace: state.report.workspace,
            projectId: state.report.projectId,
            group: group,
            canonical: canonicalPath,
            auditItems: (state.report && state.report.items) || [],
            hostAdapter: PardHostAdapter
        }, function (err, res) {
            state.consolidationBusy = false;
            setBusyLabel("");
            if (err) {
                log("Ошибка объединения дубликатов: " + err.message, "bad");
                recordActionIssue("CONSOLIDATE_FAILED", "Объединение дубликатов", err.message);
                showActionFeedback("Ошибка объединения: " + err.message, "bad");
            } else if (res && res.op) {
                var r = res.op.results;
                if (res.ok) {
                    var okMsg = "✓ Дубликаты успешно объединены: перелинковано " + r.relinked + " ссылок.";
                    log(okMsg, "good");
                    showActionFeedback(okMsg, "good", 8000);
                    PardIssues.clear("sys:CONSOLIDATE_FAILED");
                    PardIssues.save();
                } else if (res.partial) {
                    var partMsg = "Частичное объединение: перелинковано " + r.relinked + ", пропущено " + r.skipped;
                    log(partMsg, "bad");
                    showActionFeedback(partMsg, "warn", 8000);
                }
            }
            if (state.duplicates) {
                state.duplicates.stale = true;
            }
            invalidate("duplicates");
            invalidate("duplicates-list");
            render();
            tick(true);
        });
    }

    function resumeRecoverableOperation(op) {
        if (state.busy || state.consolidationBusy) return;
        if (!state.report || !state.report.workspace) return;
        if (typeof PardConsolidation === "undefined") return;

        state.consolidationBusy = true;
        showActionFeedback("");
        setBusyLabel("Возобновление объединения…");
        log("Возобновление операции " + op.operationId + "…", "work");
        render();

        PardConsolidation.run({
            workspace: state.report.workspace,
            projectId: state.report.projectId,
            operation: op,
            auditItems: (state.report && state.report.items) || [],
            hostAdapter: PardHostAdapter
        }, function (err, res) {
            state.consolidationBusy = false;
            setBusyLabel("");
            if (err) {
                log("Ошибка возобновления операции: " + err.message, "bad");
                showActionFeedback("Ошибка возобновления: " + err.message, "bad");
            } else {
                var resMsg = "Операция " + op.operationId + " завершена (" + (res && res.ok ? "успешно" : "частично") + ").";
                log(resMsg, (res && res.ok) ? "good" : "bad");
                showActionFeedback(resMsg, (res && res.ok) ? "good" : "warn", 8000);
            }
            if (state.duplicates) {
                state.duplicates.stale = true;
            }
            invalidate("duplicates");
            invalidate("duplicates-list");
            render();
            tick(true);
        });
    }

    function renderDuplicateError(err) {
        var row = document.createElement("div");
        row.className = "duplicate-error-row";

        var top = document.createElement("div");
        top.className = "duplicate-error-top";

        var badge = document.createElement("span");
        badge.className = "error-code-badge";
        badge.textContent = err.code || "ERROR";
        top.appendChild(badge);

        var pathSpan = document.createElement("span");
        pathSpan.className = "duplicate-error-path";
        pathSpan.textContent = err.path;
        pathSpan.title = err.path;
        top.appendChild(pathSpan);

        if (err.path && (/[\/\\]/.test(err.path))) {
            var revBtn = document.createElement("button");
            revBtn.className = "icon";
            revBtn.innerHTML = "&#128194;";
            revBtn.title = "Показать в проводнике";
            (function (fPath) {
                revBtn.onclick = function () {
                    revealAndReport(fPath, "Проблемный файл");
                };
            })(err.path);
            top.appendChild(revBtn);
        }

        row.appendChild(top);

        var msg = document.createElement("div");
        msg.className = "duplicate-error-msg";
        msg.textContent = err.message || "";
        row.appendChild(msg);

        return row;
    }

    /* ---------------------------------------------------------------- fonts */

    function renderFonts() {
        if (!el.panes || !el.panes.fonts || el.panes.fonts.hidden) return;

        var fontsList = state.fonts || [];
        var total = fontsList.length;

        var stored = null;
        if (state.workspace && typeof PardFontEngine !== "undefined") {
            try { stored = PardFontEngine.getStoredFontsManifest(state.workspace, state.projectPath); } catch (e) {}
        }

        var signature = total + "|" + (state.fontsBusy ? "1" : "0") + "|" +
            (stored ? (stored.lastSync + ":" + (stored.fonts ? stored.fonts.length : 0)) : "0") + "|" +
            fontsList.map(function (f) { return (f.postScriptName || f.fontFamily) + ":" + (f.layers ? f.layers.length : 0); }).join(",");

        if (!changed("fonts", signature)) return;

        if (el.fontsSave) {
            el.fontsSave.disabled = state.fontsBusy || !state.workspace;
            el.fontsSave.textContent = state.fontsBusy ? "СОХРАНЕНИЕ ШРИФТОВ…" : "📁 СОХРАНИТЬ ШРИФТЫ В FONTS";
        }
        if (el.fontsRefresh) {
            el.fontsRefresh.disabled = state.fontsBusy;
            el.fontsRefresh.className = "icon" + (state.fontsBusy ? " busy" : "");
        }
        if (el.fontsAutoSync) {
            el.fontsAutoSync.checked = !!state.fontsAutoSync;
        }
        if (el.fontsCleanUnused) {
            el.fontsCleanUnused.checked = state.fontsCleanUnused !== false;
        }

        if (el.fontsSummary) {
            var syncedCount = 0;
            if (stored && stored.counts) {
                syncedCount = (stored.counts.copied || 0) + (stored.counts.existing || 0);
            }
            el.fontsSummary.innerHTML =
                "<span>Использовано в проекте: <b>" + total + "</b></span>" +
                "<span>В папке Fonts: <b>" + syncedCount + "</b></span>";
        }

        if (el.fontsList) {
            if (total === 0) {
                el.fontsList.innerHTML = '<div class="fonts-note" style="padding: 12px 0; text-align: center;">В проекте нет текстовых слоёв или шрифтов.</div>';
                return;
            }

            el.fontsList.innerHTML = "";
            var storedMap = {};
            if (stored && stored.fonts) {
                for (var s = 0; s < stored.fonts.length; s++) {
                    var sf = stored.fonts[s];
                    if (sf.postScriptName) storedMap[sf.postScriptName.toLowerCase()] = sf;
                    if (sf.fontFamily) storedMap[sf.fontFamily.toLowerCase()] = sf;
                }
            }

            for (var i = 0; i < fontsList.length; i++) {
                var f = fontsList[i];
                var card = document.createElement("div");
                card.className = "font-card";

                var head = document.createElement("div");
                head.className = "font-card-head";

                var title = document.createElement("div");
                title.className = "font-card-title";
                var dispName = f.fontFamily ? (f.fontFamily + (f.fontStyle ? " " + f.fontStyle : "")) : (f.postScriptName || "Неизвестный шрифт");
                title.textContent = dispName;

                var pill = document.createElement("span");
                var key = (f.postScriptName || f.fontFamily || "").toLowerCase();
                var st = storedMap[key];

                if (st && (st.status === "copied" || st.status === "existing")) {
                    pill.className = "font-status-pill saved";
                    pill.textContent = "✓ В папке Fonts";
                } else if (st && (st.status === "missing" || st.status === "error")) {
                    pill.className = "font-status-pill missing";
                    pill.textContent = "Не найдено точное начертание";
                    pill.title = st.error || "";
                } else if (f.fontLocation) {
                    pill.className = "font-status-pill ready";
                    pill.textContent = "⏳ В системе";
                } else {
                    pill.className = "font-status-pill ready";
                    pill.textContent = "⏳ Готов";
                }

                head.appendChild(title);
                head.appendChild(pill);
                card.appendChild(head);

                if (f.postScriptName && f.postScriptName !== dispName) {
                    var meta = document.createElement("div");
                    meta.className = "font-card-meta";
                    meta.textContent = "PostScript: " + f.postScriptName;
                    card.appendChild(meta);
                }

                if (f.layers && f.layers.length > 0) {
                    var layersDiv = document.createElement("div");
                    layersDiv.className = "font-layers-list";
                    var layerNames = f.layers.map(function (l) {
                        return l.compName + ' ("' + l.layerName + '")';
                    }).slice(0, 3);
                    if (f.layers.length > 3) layerNames.push("ещё " + (f.layers.length - 3));
                    layersDiv.textContent = "Слои: " + layerNames.join(", ");
                    card.appendChild(layersDiv);
                }

                el.fontsList.appendChild(card);
            }
        }
    }

    /* Реже, чем аудит: состав шрифтов меняется только когда правят текст. */
    var FONT_SCAN_INTERVAL_MS = 600000;

    /*
     * Шрифты собираются НЕ на каждом аудите.
     *
     * host.audit раньше отдавал report.fonts, а чтобы его собрать, обходил все
     * слои всех композиций и читал Source Text со всеми ключами — каждые три
     * минуты по умолчанию, независимо от того, открыта ли вкладка шрифтов.
     *
     * Теперь сбор запрашивает клиент: сразу после смены проекта, по кнопке
     * обновления и — если включено автосохранение или вкладка открыта — не чаще
     * раза в десять минут.
     */
    function maybeScanFonts(report) {
        if (!report || !report.ok || !report.projectSaved || report.workspaceIssue) return;
        if (state.fontsBusy) return;
        var aged = (Date.now() - state.lastFontScanAt) >= FONT_SCAN_INTERVAL_MS;
        var wanted = state.fontsNeedScan ||
            ((state.fontsAutoSync || state.tab === "fonts") && aged);
        if (!wanted) return;
        refreshFonts();
    }

    function refreshFonts() {
        if (state.fontsBusy) return;
        /* Отмечаем до запроса, а не после: иначе неудавшийся сбор
         * будет повторяться на каждом аудите. */
        state.fontsNeedScan = false;
        state.lastFontScanAt = Date.now();
        var scanSeq = ++state.fontScanSeq;
        var projectPath = state.projectPath;
        state.fontsBusy = true;
        render();

        if (typeof PardHostAdapter !== "undefined" && PardHostAdapter.scanFontsToFile) {
            PardHostAdapter.scanFontsToFile(function (raw) {
                if (scanSeq !== state.fontScanSeq || projectPath !== state.projectPath) return;
                state.fontsBusy = false;
                var text = String(raw || "");
                if (text.indexOf("OK|") === 0) {
                    var fPath = text.substring(3);
                    try {
                        var fsMod = require("fs");
                        var report = JSON.parse(fsMod.readFileSync(fPath, "utf8"));
                        if (report && report.ok && report.projectPath === projectPath && report.fonts) {
                            state.fonts = report.fonts;
                        }
                    } catch (eR) {}
                }
                invalidate("fonts");
                invalidate("tabs");
                render();
            });
        } else {
            state.fontsBusy = false;
            tick(true);
        }
    }

    function saveFontsNow(silent) {
        if (state.fontsBusy) return;
        if (!state.workspace || !state.report || !state.report.ok || !state.report.projectSaved || state.report.workspaceIssue) {
            if (!silent) log("Сохраните проект перед сохранением шрифтов.", "warn");
            return;
        }
        state.fontsBusy = true;
        render();

        try {
            var cleanUnused = state.fontsCleanUnused === true;
            if (typeof PardFontEngine !== "undefined") {
                var res = PardFontEngine.syncProjectFonts(state.workspace, state.fonts, {
                    cleanUnused: cleanUnused,
                    projectPath: state.projectPath
                });
                state.fontsStatus = res;
                state.fontsBusy = false;

                if (res && res.ok) {
                    var msg = "Шрифты проекта синхронизированы в Fonts: " +
                        res.copied.length + " скопировано, " +
                        res.existing.length + " актуально" +
                        (res.removed.length > 0 ? (", " + res.removed.length + " удалено") : "") +
                        (res.missing.length > 0 ? (", " + res.missing.length + " не найдено") : "");
                    log(msg, res.missing.length > 0 ? "warn" : "ok");
                } else {
                    log("Ошибка сохранения шрифтов: " + ((res && res.error) || "Неизвестная ошибка"), "warn");
                }
            } else {
                state.fontsBusy = false;
            }
        } catch (eSync) {
            state.fontsBusy = false;
            log("Ошибка сохранения шрифтов: " + eSync.message, "warn");
        }

        invalidate("fonts");
        invalidate("tabs");
        render();
    }

    function revealFontsFolder() {
        if (!state.workspace) {
            log("Рабочая папка проекта не определена.", "warn");
            return;
        }
        var fontsDir = state.workspace + "/Fonts";
        try {
            var pathMod = require("path");
            fontsDir = pathMod.join(state.workspace, "Fonts");
            var fsMod = require("fs");
            if (!fsMod.existsSync(fontsDir)) {
                fsMod.mkdirSync(fontsDir, { recursive: true });
            }
        } catch (e) {}

        revealAndReport(fontsDir, "Папка Fonts");
    }

    /* ---------------------------------------------------------------- boot */

    function bind() {
        var ids = {
            status: "status", note: "note", workspaceRow: "workspace-row",
            workspace: "workspace", counts: "counts", renderComps: "render-comps",
            runNow: "run-now", busy: "busy", settingsBlock: "settings",
            autoEnabled: "auto-enabled", copyEnabled: "copy-enabled",
            organizeEnabled: "organize-enabled", scanInterval: "scan-interval",
            settleDelay: "settle-delay", diskRow: "disk-row", diskLabel: "disk-label",
            diskFill: "disk-fill", diskProject: "disk-project",
            queueSection: "queue-section", queueTitle: "queue-title", queue: "queue",
            logSection: "log-section", log: "log", openFolder: "open-folder",
            version: "version", issuesSection: "issues-section",
            issuesTitle: "issues-title", issues: "issues",
            statsSection: "stats-section", stats: "stats", verifyAll: "verify-all",
            layersSection: "layers-section",
            layersTitle: "layers-title",
            layersRefresh: "layers-refresh",
            layers: "layers",
            panel: "panel", layersFilter: "layers-filter", layersGroup: "layers-group",
            layersVisible: "layers-visible",
            resume: "resume", update: "update", updateVersion: "update-version",
            updateSummary: "update-summary", updateOpen: "update-open",
            updateDismiss: "update-dismiss", updateLater: "update-later",
            updateInstall: "update-install",
            updateDetailsToggle: "update-details-toggle",
            updateChangelogContainer: "update-changelog-container",
            updateChangelog: "update-changelog",
            updateProgressBar: "update-progress-bar",
            updateProgressFill: "update-progress-fill",
            updateMessage: "update-message",
            unusedSection: "unused-section",
            unusedTitle: "unused-title", unusedReveal: "unused-reveal",
            sortUnused: "sort-unused",
            cleanUnused: "clean-unused",
            legend: "legend", legendToggle: "legend-toggle",
            legendCaret: "legend-caret", legendBody: "legend-body",
            cloudRow: "cloud-row", cloudText: "cloud-text", cloudPin: "cloud-pin",
            legacySection: "legacy-section", legacyTitle: "legacy-title",
            legacyNote: "legacy-note", legacyAdopt: "legacy-adopt",
            legacyRedistribute: "legacy-redistribute",
            legacyRecycle: "legacy-recycle", legacyRecycleNote: "legacy-recycle-note",
            tabs: "tabs",
            duplicatesSection: "duplicates-section",
            duplicatesTitle: "duplicates-title",
            duplicatesScan: "duplicates-scan",
            duplicatesScanSettings: "duplicates-scan-settings",
            duplicatesNote: "duplicates-note",
            duplicatesStale: "duplicates-stale",
            duplicatesProgressBox: "duplicates-progress-box",
            duplicatesProgressLabel: "duplicates-progress-label",
            duplicatesProgressFill: "duplicates-progress-fill",
            duplicatesProgressStats: "duplicates-progress-stats",
            duplicatesCancel: "duplicates-cancel",
            duplicatesSummary: "duplicates-summary",
            duplicatesList: "duplicates-list",
            duplicatesErrorsSection: "duplicates-errors-section",
            duplicatesErrors: "duplicates-errors",
            duplicatesRecoverable: "duplicates-recoverable",
            duplicatesRecoverableText: "duplicates-recoverable-text",
            duplicatesRecoverableBtn: "duplicates-recoverable-btn",
            scanProgressBar: "scan-progress-bar",
            scanProgressBox: "scan-progress-box",
            scanProgressLabel: "scan-progress-label",
            scanProgressStats: "scan-progress-stats",
            actionFeedback: "action-feedback",
            headScanBtn: "head-scan-btn",
            headPauseBtn: "head-pause-btn",
            pauseProject: "pause-project",
            scanProject: "scan-project",
            scanNow: "scan-now",
            fontsSection: "fonts-section",
            fontsTitle: "fonts-title",
            fontsRefresh: "fonts-refresh",
            fontsNote: "fonts-note",
            fontsSummary: "fonts-summary",
            fontsSave: "fonts-save",
            fontsReveal: "fonts-reveal",
            fontsAutoSync: "fonts-auto-sync",
            fontsCleanUnused: "fonts-clean-unused",
            fontsList: "fonts-list"
        };
        var key;
        for (key in ids) {
            if (ids.hasOwnProperty(key)) el[key] = document.getElementById(ids[key]);
        }

        el.panes = {};
        var t;
        for (t = 0; t < TABS.length; t++) {
            el.panes[TABS[t].name] = document.getElementById("pane-" + TABS[t].name);
        }

        if (el.scanNow) {
            el.scanNow.onclick = function () {
                log("Проверка сохранения проекта…", "work");
                tick(true);
            };
        }

        if (el.scanProject) {
            el.scanProject.onclick = handleManualScan;
        }

        if (el.headScanBtn) {
            el.headScanBtn.onclick = handleManualScan;
        }

        if (el.pauseProject) {
            el.pauseProject.onclick = function () {
                toggleUserPause();
            };
        }

        if (el.headPauseBtn) {
            el.headPauseBtn.onclick = function () {
                toggleUserPause();
            };
        }

        el.runNow.onclick = function () {
            log("Ручной запуск.", "work");
            runPass(true);
        };

        el.resume.onclick = function () {
            if (state.userPaused) {
                toggleUserPause(false);
                return;
            }
            if (!state.paused) return;
            PardIssues.clear("sys:" + state.paused.code);
            PardIssues.save();
            state.paused = null;
            log("Автоматический режим возобновлён.", "work");
            tick(true);
        };

        el.verifyAll.onclick = function () {
            log("Полная сверка защищённых файлов…", "work");
            sweepProtected(true);
            state.lastWeighAt = 0;
            maybeWeigh();
            render();
        };

        el.layersRefresh.onclick = function () {
            scanLayers(true);
        };
        el.layersFilter.value = state.layersFilter;
        el.layersGroup.value = state.layersGroup;
        el.layersFilter.onchange = function () {
            state.layersFilter = el.layersFilter.value;
            state.commentFor = "";
            el.layers.scrollTop = 0;
            renderLayers();
        };
        el.layersGroup.onchange = function () {
            state.layersGroup = el.layersGroup.value;
            el.layers.scrollTop = 0;
            renderLayers();
        };

        el.openFolder.onclick = function () {
            PardHostAdapter.revealWorkspace(function (raw) {
                var text = String(raw || "");
                if (text.indexOf("ERROR|") === 0) log(text.substring(6), "bad");
            });
        };

        el.unusedReveal.onclick = function () {
            if (state.report && state.report.workspace) {
                var unusedDir = state.report.workspace + "/unused";
                var fsMod = null;
                try { fsMod = require("fs"); } catch (e) {}
                if (fsMod && fsMod.existsSync(unusedDir.replace(/\//g, "\\"))) {
                    revealAndReport(unusedDir, "Папка unused");
                    return;
                }
            }
            var totals = unusedTotals();
            if (totals.count) {
                revealAndReport(totals.list[0].path, "Папка 00_UNUSED");
            } else if (state.report && state.report.workspace) {
                revealAndReport(state.report.workspace, "Рабочая папка");
            }
        };

        if (el.sortUnused) {
            el.sortUnused.onclick = function () {
                checkAndSortUnusedFiles();
            };
        }

        if (el.fontsRefresh) {
            el.fontsRefresh.onclick = function () {
                refreshFonts();
            };
        }
        if (el.fontsSave) {
            el.fontsSave.onclick = function () {
                saveFontsNow();
            };
        }
        if (el.fontsReveal) {
            el.fontsReveal.onclick = function () {
                revealFontsFolder();
            };
        }
        if (el.fontsAutoSync) {
            el.fontsAutoSync.onchange = function () {
                state.fontsAutoSync = !!el.fontsAutoSync.checked;
                if (state.fontsAutoSync) saveFontsNow();
            };
        }
        if (el.fontsCleanUnused) {
            el.fontsCleanUnused.onchange = function () {
                state.fontsCleanUnused = !!el.fontsCleanUnused.checked;
            };
        }

        /*
         * Two presses, not a modal. The first arms the button and spells out
         * exactly how many files and how many of them have no surviving
         * original; the second commits. The arming lapses on its own so a stray
         * click cannot sit there waiting to be completed later.
         */
        el.cleanUnused.onclick = function () {
            if (state.confirmCleanupUntil > Date.now()) {
                state.confirmCleanupUntil = 0;
                invalidate("unused");
                cleanUnused();
                return;
            }
            state.confirmCleanupUntil = Date.now() + CONFIRM_WINDOW_MS;
            invalidate("unused");
            renderUnused();
            window.setTimeout(function () {
                if (state.confirmCleanupUntil <= Date.now()) {
                    invalidate("unused");
                    renderUnused();
                }
            }, CONFIRM_WINDOW_MS + 200);
        };

        el.legendToggle.onclick = function () {
            if (!state.settings) return;
            pushSettings({ legendOpen: state.settings.legendOpen === false });
            invalidate("legend");
            renderLegend();
        };

        el.cloudPin.onclick = pinWorkspace;

        /*
         * Both legacy buttons are two-press, for the same reason the cleanup
         * button is: the first press spells out exactly what the second will
         * do, and the arming lapses on its own so a stray click cannot sit
         * there waiting to be completed later.
         */
        function armed(until, invalidateName, renderFn, commit) {
            return function () {
                if (state[until] > Date.now()) {
                    state[until] = 0;
                    invalidate(invalidateName);
                    commit();
                    return;
                }
                state[until] = Date.now() + CONFIRM_WINDOW_MS;
                invalidate(invalidateName);
                renderFn();
                window.setTimeout(function () {
                    if (state[until] <= Date.now()) {
                        invalidate(invalidateName);
                        renderFn();
                    }
                }, CONFIRM_WINDOW_MS + 200);
            };
        }

        el.legacyAdopt.onclick =
            armed("confirmAdoptUntil", "legacy", renderLegacy, adoptInPlace);
        el.legacyRedistribute.onclick =
            armed("confirmRedistUntil", "legacy", renderLegacy, startRedistribute);

        el.legacyRecycle.onchange = function () {
            pushSettings({ legacyRecycleOld: el.legacyRecycle.checked });
            invalidate("legacy");
            renderLegacy();
        };

        el.updateOpen.onclick = function () {
            if (state.update) PardUpdater.openReleasePage(state.update.url);
        };

        /*
         * Two ways out of the update notice, because one was not findable. The
         * old dismiss was a bare glyph in the dim text colour and the owner
         * could not close the banner at all. Now: a real close button in the
         * corner and a plain "Скрыть" beside the release link. Both remember
         * the version, so it does not come back tomorrow.
         */
        function dismissUpdate() {
            if (state.update) PardUpdater.dismiss(state.update.version);
            state.update = null;
            invalidate("update");
            renderUpdate();
        }

        el.updateDismiss.onclick = dismissUpdate;
        el.updateLater.onclick = dismissUpdate;

        if (el.updateDetailsToggle && el.updateChangelog) {
            el.updateDetailsToggle.onclick = function () {
                var isHidden = el.updateChangelog.hidden;
                el.updateChangelog.hidden = !isHidden;
                el.updateDetailsToggle.textContent = isHidden ? "Что нового ▴" : "Что нового ▾";
            };
        }

        if (el.updateInstall) {
            el.updateInstall.onclick = function () {
                if (!state.update || state.updateInstalling) return;
                state.updateInstalling = true;
                el.updateInstall.disabled = true;
                if (el.updateProgressBar) el.updateProgressBar.hidden = false;
                if (el.updateProgressFill) el.updateProgressFill.style.width = "0%";
                if (el.updateMessage) {
                    el.updateMessage.hidden = false;
                    el.updateMessage.className = "update-message";
                    el.updateMessage.textContent = "Подключение к GitHub...";
                }
                log("Начало фонового обновления до v" + state.update.version + "…", "work");

                PardUpdater.installUpdate(state.update, function (progress) {
                    if (el.updateProgressFill && typeof progress.percent === "number") {
                        el.updateProgressFill.style.width = progress.percent + "%";
                    }
                    if (el.updateMessage && progress.message) {
                        el.updateMessage.textContent = progress.message;
                    }
                }, function (err, result) {
                    state.updateInstalling = false;
                    if (err) {
                        if (el.updateInstall) el.updateInstall.disabled = false;
                        if (el.updateProgressBar) el.updateProgressBar.hidden = true;
                        if (el.updateMessage) {
                            el.updateMessage.className = "update-message error";
                            el.updateMessage.textContent = "❌ " + (err.message || "Ошибка обновления");
                        }
                        log("Ошибка фонового обновления: " + (err.message || err), "bad");
                    } else {
                        if (el.updateProgressBar) el.updateProgressBar.hidden = true;
                        if (el.updateInstall) el.updateInstall.hidden = true;
                        if (el.updateMessage) {
                            el.updateMessage.className = "update-message success";
                            el.updateMessage.textContent = "✅ Обновление до v" + result.version + " успешно установлено! После перезагрузки After Effects приложение будет обновлено до новой версии.";
                        }
                        log("✅ Обновление до v" + result.version + " установлено. После перезагрузки After Effects приложение будет обновлено до новой версии.", "good");
                    }
                });
            };
        }

        el.autoEnabled.onchange = function () {
            pushSettings({ autoEnabled: el.autoEnabled.checked });
        };
        el.copyEnabled.onchange = function () {
            pushSettings({ copyEnabled: el.copyEnabled.checked });
        };
        el.organizeEnabled.onchange = function () {
            pushSettings({ organizePanelEnabled: el.organizeEnabled.checked });
        };
        el.scanInterval.onchange = function () {
            pushSettings({
                scanIntervalMs: minutesFrom(el.scanInterval, state.settings.scanIntervalMs)
            });
        };
        el.settleDelay.onchange = function () {
            pushSettings({
                settleDelayMs: minutesFrom(el.settleDelay, state.settings.settleDelayMs)
            });
        };

        if (el.duplicatesScan) {
            el.duplicatesScan.onclick = function () {
                showTab("duplicates");
                scanDuplicates();
            };
        }
        if (el.duplicatesScanSettings) {
            el.duplicatesScanSettings.onclick = function () {
                showTab("duplicates");
                scanDuplicates();
            };
        }
        if (el.duplicatesCancel) {
            el.duplicatesCancel.onclick = function () { cancelDuplicatesScan(); };
        }
        if (el.duplicatesRecoverableBtn) {
            el.duplicatesRecoverableBtn.onclick = function () {
                var recoverable = (typeof PardConsolidation !== "undefined" && state.report && state.report.workspace)
                    ? PardConsolidation.findRecoverableOperation(state.report.workspace, state.report.projectId)
                    : null;
                if (recoverable) {
                    resumeRecoverableOperation(recoverable);
                }
            };
        }

        /* Losing the panel must not lose an hour of counters. */
        window.addEventListener("beforeunload", function () {
            PardIssues.save();
            PardStats.save();
        });
    }

    function boot() {
        bind();
        PardHostAdapter.initialize(extensionRoot(), function (ok, info) {
            state.hostReady = ok;
            if (!ok) {
                state.hostError = info;
                render();
                return;
            }
            state.version = info;
            el.version.textContent = "v" + info;
            PardUpdater.configure(info);

            if (!PardCopyQueue.available()) {
                log("Node недоступен: копирование работать не будет.", "bad");
            }

            PardUpdater.check(false, function (update) {
                state.update = update;
                renderUpdate();
            });

            tick(true);
            window.setInterval(function () { tick(false); }, TICK_MS);
            window.addEventListener("focus", function () {
                if (state.userPaused) return;
                if (!state.report || !state.report.projectSaved || (Date.now() - state.lastAuditAt) > 5000) {
                    tick(true);
                }
            });
            window.PardDefender = {
                state: state,
                showActionFeedback: showActionFeedback,
                executeProjectItemConsolidation: executeProjectItemConsolidation,
                toggleUserPause: toggleUserPause,
                enrichAudioWithPremiereLinks: enrichAudioWithPremiereLinks,
                buildCopyTasks: buildCopyTasks,
                checkAndSortUnusedFiles: checkAndSortUnusedFiles,
                allUnusedItems: allUnusedItems,
                /* Чтобы набор мог прогнать несколько проходов аудита подряд и
                 * проверить, что на каждом из них делается, а что нет. */
                tick: tick
            };
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", boot);
    } else {
        boot();
    }
})();
