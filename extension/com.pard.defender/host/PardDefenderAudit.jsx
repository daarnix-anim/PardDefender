/*
 * PardDefender - the audit pass.
 *
 * @map role: \u041e\u0434\u0438\u043d \u043f\u0440\u043e\u0445\u043e\u0434 \u043f\u043e \u043f\u0440\u043e\u0435\u043a\u0442\u0443 \u2192 \u043e\u0434\u0438\u043d JSON-\u043e\u0442\u0447\u0451\u0442: \u0433\u0434\u0435 \u0447\u0442\u043e \u043b\u0435\u0436\u0438\u0442, \u043a\u0443\u0434\u0430 \u0434\u043e\u043b\u0436\u043d\u043e \u043f\u043e\u043f\u0430\u0441\u0442\u044c \u043d\u0430 \u0434\u0438\u0441\u043a\u0435 \u0438 \u0432 \u043f\u0430\u043d\u0435\u043b\u0438. \u0420\u0435\u0448\u0435\u043d\u0438\u0439 \u043e \u0432\u0440\u0435\u043c\u0435\u043d\u0438 \u043d\u0435 \u043f\u0440\u0438\u043d\u0438\u043c\u0430\u0435\u0442.
 * @map status: ready
 *
 * Produces one JSON report describing what the project looks like right now:
 * where the workspace is, which compositions are render roots, which branch each
 * item belongs to, where every unprotected file should be copied, and where every
 * item should sit in the Project panel.
 *
 * The audit decides nothing about timing. It reports state; the client owns the
 * settle delay, the inbox timeout and the auto/manual switch.
 *
 * Loaded after PardDefenderPlan.jsx. ES3 only.
 */

(function () {
    var host = $.global.PardDefenderHost;
    if (!host) return;

    function str(v) {
        try { return (v === null || v === undefined) ? "" : String(v); }
        catch (e) { return ""; }
    }
    function lower(v) { return str(v).toLowerCase(); }

    /* " - proxy" in Russian. Host sources stay pure ASCII: $.evalFile does not
     * guarantee an encoding, and Cyrillic in a .jsx breaks silently. */
    var PROXY_SUFFIX = " \u2014 \u043f\u0440\u043e\u043a\u0441\u0438";

    function baseName(path) {
        var p = host.slashes(path), i = p.lastIndexOf("/");
        return i < 0 ? p : p.substring(i + 1);
    }

    function extensionOf(name) {
        var n = baseName(name), i = n.lastIndexOf(".");
        return i <= 0 ? "" : n.substring(i + 1).toLowerCase();
    }

    /* ------------------------------------------------------------ sequences */

    /*
     * An image footage item whose source is not a still is an image sequence.
     * The host reports the numbering pattern rather than the member list: Node
     * enumerates the folder far more cheaply, and it is the layer that will have
     * to copy every frame anyway.
     */
    function sequenceDescriptor(item, file) {
        var name = baseName(file.fsName);
        var match = /^(.*?)(\d+)(\.[^.]+)$/.exec(name);
        if (!match) return null;
        return {
            folder: host.slashes(file.parent ? file.parent.fsName : ""),
            prefix: match[1],
            padding: match[2].length,
            suffix: match[3],
            firstFrame: name
        };
    }

    function isSequenceSource(source, category) {
        if (category !== "image") return false;
        try {
            if (!source) return false;
            if (source.isStill === true) return false;
            return true;
        } catch (e) { return false; }
    }

    function isSequenceItem(item, category) {
        try { return isSequenceSource(item.mainSource, category); }
        catch (e) { return false; }
    }

    /* -------------------------------------------------------- audio routing */

    /*
     * Music and sound effects share one destination folder in the owner's tree,
     * split only by length: a short file is an effect, a long one is a track.
     * The threshold is a setting because it is a heuristic, not a fact.
     */
    function audioRouteKey(item, settings) {
        var duration = 0;
        try { duration = Number(item.duration) || 0; } catch (e) { duration = 0; }

        var name = lower(item.name);
        if (/(^|[^a-z\u0430-\u044f\u04510-9])(vo|voice|voiceover|narration|dictor|speech|rec|\u0433\u043e\u043b\u043e\u0441|\u0434\u0438\u043a\u0442\u043e\u0440|\u043e\u0437\u0432\u0443\u0447\u043a\u0430|\u0440\u0435\u0447\u044c|elevenlabs|eleven|tts)([^a-z\u0430-\u044f\u04510-9]|$)/i.test(name)) {
            return "voice";
        }
        if (/(^|[^a-z\u0430-\u044f\u04510-9])(sfx|whoosh|impact|riser|swoosh|transition|foley|click|hit|effect|fx|noise|sound|\u0448\u0443\u043c|\u044d\u0444\u0444\u0435\u043a\u0442)([^a-z\u0430-\u044f\u04510-9]|$)/i.test(name)) {
            return "sfx";
        }
        if (settings.audioSplitSeconds > 0 && duration > 0 &&
            duration < settings.audioSplitSeconds) {
            return "sfx";
        }
        return "music";
    }

    /* ---------------------------------------------------------- destination */

    function applyRoute(route, branch, name) {
        var out = host.slashes(route);
        out = out.replace(/\{branch\}/g, branch);
        out = out.replace(/\{name\}/g, name);
        /*
         * A branch that resolved to nothing leaves an empty segment behind.
         * Collapsing here keeps "01_assets//VIDEO" from ever reaching mkdir.
         */
        out = out.replace(/\/+/g, "/").replace(/^\//, "").replace(/\/$/, "");
        return out;
    }

    function routeKeyForItem(category, isSequence, item, settings) {
        if (category === "audio") return audioRouteKey(item, settings);
        if (isSequence) return "sequence";
        if (settings.routes.hasOwnProperty(category)) return category;
        return "other";
    }

    /* ------------------------------------------------------- panel topology */

    function isMaterialLocation(folderPath) {
        if (!folderPath) return false;
        var low = "/" + host.slashes(str(folderPath)).toLowerCase() + "/";
        return low.indexOf("/\u043c\u0430\u0442\u0435\u0440\u0438\u0430\u043b\u044b/") !== -1 ||
               low.indexOf("/materials/") !== -1 ||
               low.indexOf("/3d/") !== -1 ||
               low.indexOf("/3d \u043c\u0430\u0442\u0435\u0440\u0438\u0430\u043b\u044b/") !== -1 ||
               low.indexOf("/3d_materials/") !== -1 ||
               low.indexOf("/3d materials/") !== -1 ||
               low.indexOf("/3d \u043e\u0431\u044a\u0435\u043a\u0442\u044b/") !== -1 ||
               low.indexOf("/3d_objects/") !== -1 ||
               low.indexOf("/3d objects/") !== -1;
    }

    /*
     * Where an audio file already lies inside the workspace, answered from ONE
     * listing of each folder per pass instead of a disk probe per element.
     *
     * The old code built up to eight File objects per audio element and asked
     * each whether it exists. On a project with two hundred audio files that is
     * sixteen hundred file-system round trips, on every audit - every three
     * minutes by default - and the workspace usually sits on a cloud-synced
     * drive where each of those round trips is slow.
     *
     * The folder order IS the priority order: the first folder holding a name
     * wins, exactly as the per-element probe did.
     */
    var AUDIO_LOOKUP_FOLDERS = ["03_audio/voice", "03_audio/music", "03_audio/sfx",
        "sound/voice", "sound/music", "sound/sfx", "sound", "03_audio"];

    function buildAudioLocationMap(workspace) {
        var map = {}, i, folder, files, j, entry, name;
        if (!workspace) return map;

        for (i = 0; i < AUDIO_LOOKUP_FOLDERS.length; i++) {
            files = null;
            try {
                folder = new Folder(workspace + "/" + AUDIO_LOOKUP_FOLDERS[i]);
                if (!folder.exists) continue;
                files = folder.getFiles();
            } catch (eFolder) { continue; }
            if (!files) continue;

            for (j = 0; j < files.length; j++) {
                entry = files[j];
                if (!entry) continue;
                /* A subfolder is not a candidate, only a file is. */
                try {
                    if (typeof File !== "undefined" && !(entry instanceof File)) continue;
                } catch (eKind) {}
                name = "";
                try { name = str(entry.name); } catch (eName) { name = ""; }
                if (!name) continue;
                /* File.name is URI-encoded in ExtendScript. */
                try { name = decodeURI(name); } catch (eDecode) {}
                name = lower(name);
                if (map[name] === undefined) map[name] = AUDIO_LOOKUP_FOLDERS[i];
            }
        }
        return map;
    }

    function isAudioLocation(folderPath) {
        if (!folderPath) return false;
        var low = "/" + host.slashes(str(folderPath)).toLowerCase() + "/";
        return low.indexOf("/03_audio/") !== -1 ||
               low.indexOf("/sound/") !== -1 ||
               low.indexOf("/audio/") !== -1;
    }

    function managedNameSet(settings, branches) {
        var set = {}, k, i;
        set[host.PANEL_COMPS] = true;
        set[host.PANEL_ASSETS] = true;
        set[host.PANEL_AUDIO] = true;
        set[host.INBOX_BRANCH] = true;
        set[host.SHARED_BRANCH] = true;
        set.MUSIC = true;
        set.SFX = true;
        set.VOICE = true;
        set["3D"] = true;
        set["\u041c\u0410\u0422\u0415\u0420\u0418\u0410\u041b\u042b"] = true;
        set["\u043c\u0430\u0442\u0435\u0440\u0438\u0430\u043b\u044b"] = true;
        set["MATERIALS"] = true;
        set["Materials"] = true;
        set["3D \u041c\u0430\u0442\u0435\u0440\u0438\u0430\u043b\u044b"] = true;
        set["3D \u043c\u0430\u0442\u0435\u0440\u0438\u0430\u043b\u044b"] = true;
        set["3D Materials"] = true;
        set["3D \u041e\u0431\u044a\u0435\u043a\u0442\u044b"] = true;
        set["3D \u043e\u0431\u044a\u0435\u043a\u0442\u044b"] = true;
        set["3D Objects"] = true;
        set["3D_OBJECTS"] = true;
        set["3D_MATERIALS"] = true;
        for (k in host.CATEGORY_PANEL_NAME) {
            if (host.CATEGORY_PANEL_NAME.hasOwnProperty(k)) {
                var pName = host.CATEGORY_PANEL_NAME[k];
                set[pName] = true;
                if (pName.indexOf("/") !== -1) {
                    var segs = pName.split("/");
                    for (var sIdx = 0; sIdx < segs.length; sIdx++) {
                        set[segs[sIdx]] = true;
                    }
                }
            }
        }
        for (i = 0; i < branches.length; i++) set[branches[i]] = true;
        return set;
    }

    /*
     * Where the item sits in the Project panel right now, as a "/" path from the
     * root. The client compares this against the target and drops the move when
     * they match. Without it every pass re-sends every eligible item, the host
     * dutifully skips them all as no-ops, and the pass reports "done" - which
     * schedules another audit, which builds the same moves again. That loop ran
     * 1873 times in thirteen minutes on a real project.
     */
    function panelPathOf(item) {
        var parts = [], folder, depth = 0;
        try { folder = item.parentFolder; } catch (e) { return ""; }
        while (folder && folder !== app.project.rootFolder && depth < 12) {
            parts.unshift(str(folder.name));
            try { folder = folder.parentFolder; } catch (e2) { break; }
            depth++;
        }
        return parts.join("/");
    }

    /*
     * An item may be reorganised only from the Project root or from inside a
     * folder tree PardDefender itself created. Anything the owner filed by hand -
     * 02_ASSETS/IMAGES/Houses, or any folder of their own - is left alone
     * permanently. The pin label opts an item out from anywhere.
     */
    function panelEligible(item, settings, managed) {
        var label = 0, folder, depth = 0;
        try { label = item.label; } catch (e) { label = 0; }
        if (settings.pinLabel > 0 && label === settings.pinLabel) return false;

        try { folder = item.parentFolder; } catch (e2) { return false; }
        if (!folder) return false;
        if (folder === app.project.rootFolder) return true;

        var pPath = panelPathOf(item);
        var fFile = host.footageFile(item);
        if (fFile) {
            var fExt = extensionOf(host.slashes(fFile.fsName));
            if (host.categoryForExtension(fExt) === "material" && isMaterialLocation(pPath)) {
                return false;
            }
        }

        while (folder && folder !== app.project.rootFolder && depth < 8) {
            if (!managed[str(folder.name)]) return false;
            try { folder = folder.parentFolder; } catch (e3) { return false; }
            depth++;
        }
        return folder === app.project.rootFolder;
    }

    function panelTargetForFootage(category, isSequence, routeKey, branch) {
        if (category === "audio") {
            var leaf = routeKey === "voice" ? "VOICE" : (routeKey === "sfx" ? "SFX" : "MUSIC");
            return host.PANEL_AUDIO + "/" + leaf;
        }
        if (category === "material") {
            return host.PANEL_ASSETS + "/" + (branch || host.SHARED_BRANCH) + "/3D/\u041c\u0410\u0422\u0415\u0420\u0418\u0410\u041b\u042b";
        }
        var name = isSequence
            ? host.CATEGORY_PANEL_NAME.sequence
            : (host.CATEGORY_PANEL_NAME[category] || host.CATEGORY_PANEL_NAME.other);
        return host.PANEL_ASSETS + "/" + (branch || host.INBOX_BRANCH) + "/" + name;
    }

    /* ---------------------------------------------------------------- fonts */

    function collectProjectFonts(project) {
        var list = [];
        if (!project) return list;
        var map = {};
        var currentComp = null;
        var currentLayer = null;

        function recordDoc(td) {
            if (!td) return;
            var ps = "";
            var fam = "";
            var style = "";
            var loc = "";

            try { ps = str(td.font); } catch (eF) {}
            try { fam = str(td.fontFamily); } catch (eFam) {}
            try { style = str(td.fontStyle); } catch (eSty) {}
            try { loc = str(td.fontLocation); } catch (eLoc) {}

            if (!ps && !fam) return;

            var key = ps ? ps : (fam + "___" + style);
            var entry = map[key];
            if (!entry) {
                entry = {
                    postScriptName: ps,
                    fontFamily: fam,
                    fontStyle: style,
                    fontLocation: loc,
                    layers: []
                };
                map[key] = entry;
                list.push(entry);
            }
            if (currentComp && currentLayer) {
                entry.layers.push({
                    compId: str(currentComp.id),
                    compName: str(currentComp.name),
                    layerIndex: currentLayer.index,
                    layerName: str(currentLayer.name)
                });
            }
        }

        var i, j, k;
        for (i = 1; i <= project.numItems; i++) {
            var item = project.item(i);
            if (!host.isCompItem(item)) continue;
            currentComp = item;

            for (j = 1; j <= currentComp.numLayers; j++) {
                currentLayer = currentComp.layer(j);
                if (!currentLayer) continue;

                var textProp = null, isTextLayer = false;
                try {
                    isTextLayer = currentLayer.matchName === "ADBE Text Layer";
                } catch (eMatch) {}

                if (isTextLayer) {
                    try { textProp = currentLayer.property("Source Text"); } catch (eDirect) {}
                }

                /*
                 * The fallback runs only for a layer that COULD be text. A
                 * layer with media has a source; a text layer never does.
                 * Without that gate every footage layer in the project paid for
                 * two property() lookups - thousands of round trips into After
                 * Effects on every pass, for layers that can never carry text.
                 */
                if (!textProp && !isTextLayer) {
                    var hasMedia = true;
                    try { hasMedia = !!currentLayer.source; } catch (eSrc) { hasMedia = false; }
                    if (!hasMedia) {
                        try {
                            textProp = currentLayer.property("Source Text") || currentLayer.property("ADBE Text Properties");
                            if (textProp && textProp.property("Source Text")) {
                                textProp = textProp.property("Source Text");
                            }
                        } catch (eProp) {}
                    }
                }

                if (!textProp) continue;

                try {
                    var cur = textProp.value;
                    recordDoc(cur);
                } catch (eCur) {}

                try {
                    var numK = textProp.numKeys;
                    if (numK && numK > 0) {
                        for (k = 1; k <= numK; k++) {
                            recordDoc(textProp.keyValue(k));
                        }
                    }
                } catch (eKeys) {}
            }
        }

        try {
            if ($.global.app && $.global.app.fonts && $.global.app.fonts.allFonts) {
                var af = $.global.app.fonts.allFonts;
                for (i = 0; i < list.length; i++) {
                    if (list[i].fontLocation) continue;
                    for (j = 0; j < af.length; j++) {
                        var fObj = af[j];
                        if (fObj && fObj.postScriptName === list[i].postScriptName) {
                            if (fObj.location) {
                                list[i].fontLocation = host.slashes(fObj.location);
                                break;
                            }
                        }
                    }
                }
            }
        } catch (eAppFonts) {}

        return list;
    }

    /* ------------------------------------------------------------- the pass */

    host.audit = function () {
        var report = {
            ok: true,
            hostVersion: host.version,
            error: "",
            projectPath: "",
            projectSaved: false,
            workspace: "",
            workspaceSource: "",
            workspaceIssue: "",
            settings: null,
            renderComps: [],
            branches: [],
            items: [],
            comps: [],
            counts: {
                total: 0, protected_: 0, pending: 0, missing: 0,
                trusted: 0, unassigned: 0, panelMoves: 0,
                misplaced: 0, adopted: 0, proxies: 0
            }
        };

        try {
            if (!app.project) {
                report.ok = false;
                report.error = "No project is open.";
                return report;
            }

            var projectFile = app.project.file;
            if (!projectFile) {
                report.settings = host.defaultSettings();
                return report;
            }

            report.projectSaved = true;
            report.projectPath = host.slashes(projectFile.fsName);

            var resolved = host.resolveWorkspace(report.projectPath);
            report.workspace = resolved.workspace;
            report.workspaceSource = resolved.source;
            report.workspaceIssue = host.unsafeWorkspaceReason(resolved.workspace);

            var settings = host.loadSettings(report.workspace);
            report.settings = settings;
            if (report.workspaceIssue) return report;

            /*
             * Fonts are NOT collected here any more.
             *
             * Collecting them walked every layer of every composition and
             * read Source Text with all of its keyframes - on every audit,
             * every three minutes by default, whether or not the owner had
             * the fonts tab open. The set of fonts changes only when the
             * owner edits text, so the client asks for it on its own
             * schedule through scanFontsToFile.
             */

            var ctx = {
                settings: settings,
                renderMarks: host.collectRenderComps(settings),
                memo: {}
            };

            var i, item, id, branchSet = {}, k;
            /*
             * The composition items themselves, in the same order as
             * report.comps. Panel eligibility needs them once `managed`
             * exists, and findItemById per composition made that loop
             * O(comps * numItems) - a fresh scan of the whole project for
             * every composition in it.
             */
            var compItems = [];

            /* Pass one: compositions, so branch names are known before folders. */
            for (i = 1; i <= app.project.numItems; i++) {
                item = app.project.item(i);
                if (!host.isCompItem(item)) continue;
                id = str(item.id);

                if (ctx.renderMarks[item.id]) {
                    report.renderComps.push({
                        id: id,
                        name: str(item.name),
                        reason: ctx.renderMarks[item.id],
                        isSection: host.isSectionComp(item, settings)
                    });
                    /*
                     * A marked render composition still names a branch, and its
                     * folder has to be recognised as one of ours. Without this
                     * the folder is unmanaged: nothing could be filed out of it
                     * later, and an emptied one would never be pruned. It only
                     * shows up when the composition holds footage but no nested
                     * comps - the nested comps would otherwise contribute the
                     * name themselves.
                     */
                    if (host.isSectionComp(item, settings)) {
                        branchSet[host.sanitizeSegment(item.name) || "COMP"] = true;
                    }
                    /*
                     * A render composition belongs at the Project root and is
                     * never filed away. It is reported so the panel pass can move
                     * it back out if a previous build had tucked it into COMPS.
                     */
                    report.comps.push({
                        id: id,
                        name: str(item.name),
                        isRender: true,
                        branch: "",
                        panelTarget: "",
                        panelPath: panelPathOf(item),
                        eligible: true
                    });
                    compItems.push(item);
                    continue;
                }

                var compBranch = host.branchForComp(item, ctx);
                var ownSet = host.branchesForComp(item, ctx, 0);
                for (k in ownSet) { if (ownSet.hasOwnProperty(k)) branchSet[k] = true; }

                report.comps.push({
                    id: id,
                    name: str(item.name),
                    isRender: false,
                    branch: compBranch,
                    panelTarget: compBranch
                        ? host.PANEL_COMPS + "/" + compBranch
                        : host.PANEL_COMPS,
                    panelPath: panelPathOf(item),
                    eligible: true
                });
                compItems.push(item);
            }

            var branchNames = [];
            for (k in branchSet) { if (branchSet.hasOwnProperty(k)) branchNames.push(k); }
            branchNames.push(host.INBOX_BRANCH);
            branchNames.push(host.SHARED_BRANCH);
            report.branches = branchNames;

            var managed = managedNameSet(settings, branchNames);

            /* Pre-pass: aggregate branches per source file path so multi-layer
             * items (e.g. PSD/AI) and shared files never split across branches. */
            /* Built on the first audio element of the pass, and only then: a
             * project without audio must not pay for the folder listings. */
            var audioMap = null;

            var fileBranches = {};
            var fileHasUsedLayer = {};
            for (i = 1; i <= app.project.numItems; i++) {
                item = app.project.item(i);
                if (!host.isFootageItem(item)) continue;
                var preFile = host.footageFile(item);
                if (!preFile) continue;
                var prePathKey = lower(host.slashes(preFile.fsName));
                if (!fileBranches[prePathKey]) fileBranches[prePathKey] = {};
                var isForced = false;
                for (var fuI = 0; fuI < settings.forcedUnused.length; fuI++) {
                    if (settings.forcedUnused[fuI] === str(item.id)) { isForced = true; break; }
                }
                var preExt = extensionOf(prePathKey);
                var preCategory = host.categoryForExtension(preExt);
                if (!isForced) {
                    var itemBranch = host.branchForItem(item, ctx);
                    if (preCategory === "material" && !itemBranch) {
                        itemBranch = host.SHARED_BRANCH;
                    }
                    if (itemBranch) {
                        fileBranches[prePathKey][itemBranch] = true;
                        fileHasUsedLayer[prePathKey] = true;
                    }
                }
            }

            /* Pass two: footage. */
            for (i = 1; i <= app.project.numItems; i++) {
                item = app.project.item(i);
                if (!host.isFootageItem(item)) continue;

                var file = host.footageFile(item);
                if (!file) continue;

                report.counts.total++;

                var path = host.slashes(file.fsName);
                var ext = extensionOf(path);
                var category = host.categoryForExtension(ext);
                var isSequence = isSequenceItem(item, category);
                /*
                 * An element the owner sent to 00_UNUSED by hand is treated as
                 * unassigned even though a composition still uses it. That is
                 * the whole point of the action: the FILE moves out of the way
                 * while the layer stays exactly where it is.
                 */
                var forced = false, fu;
                if (category !== "material") {
                    for (fu = 0; fu < settings.forcedUnused.length; fu++) {
                        if (settings.forcedUnused[fu] === str(item.id)) { forced = true; break; }
                    }
                }
                var pKey = lower(path);
                var isLayered = /\.(psd|psb|ai)$/i.test(path);
                var resolvedFileBranch = host.resolveBranchName(fileBranches[pKey]);
                var branch;
                if (category === "material") {
                    branch = resolvedFileBranch || host.SHARED_BRANCH;
                } else if (isLayered && fileHasUsedLayer[pKey]) {
                    branch = resolvedFileBranch;
                } else {
                    branch = forced ? "" : resolvedFileBranch;
                }
                var routeKey = routeKeyForItem(category, isSequence, item, settings);

                /*
                 * A legacy project the owner told us to leave alone. The element
                 * keeps its file exactly where it is and never moves in the
                 * panel either - "do not touch" means both. New imports are
                 * unaffected: adoption is a line drawn at a moment in time, not
                 * a switch that turns protection off.
                 */
                var adopted = false, ad;
                for (ad = 0; ad < settings.adoptedItems.length; ad++) {
                    if (settings.adoptedItems[ad] === str(item.id)) { adopted = true; break; }
                }

                var missing = false;
                try { missing = item.footageMissing === true || !file.exists; }
                catch (e4) { missing = true; }

                var state = "pending";
                if (missing) state = "missing";
                else if (adopted) state = "trusted";
                else if (report.workspace && host.isInside(path, report.workspace)) {
                    state = "protected";
                } else {
                    var t;
                    for (t = 0; t < settings.trustedPaths.length; t++) {
                        if (host.isInside(path, settings.trustedPaths[t])) {
                            state = "trusted";
                            break;
                        }
                    }
                }

                var size = 0;
                try { size = Number(file.length) || 0; } catch (e5) { size = 0; }

                var effectiveBranch = branch || host.INBOX_BRANCH;
                if (category === "material" && effectiveBranch === host.INBOX_BRANCH) {
                    effectiveBranch = host.SHARED_BRANCH;
                }
                var sequenceInfo = isSequence ? sequenceDescriptor(item, file) : null;

                /*
                 * A sequence gets its own folder, named after the pattern rather
                 * than the first frame: "shot_a_00012.png" must produce
                 * SEQUENCES/shot_a, not SEQUENCES/shot_a_00012.
                 */
                var rawDestName = baseName(path).replace(/\.[^.]+$/, "");
                if (sequenceInfo) {
                    rawDestName = str(sequenceInfo.prefix).replace(/[._\- ]+$/, "");
                }
                var destName = host.sanitizeSegment(rawDestName) ||
                    (isSequence ? "SEQUENCE" : "FILE");
                var destRel = applyRoute(
                    settings.routes[routeKey] || settings.routes.other,
                    category === "audio" ? "" : effectiveBranch,
                    destName
                );

                if (report.workspace && category === "audio") {
                    var audioFileName = isSequence ? "" : lower(baseName(path));
                    if (audioFileName) {
                        if (audioMap === null) {
                            audioMap = buildAudioLocationMap(report.workspace);
                        }
                        if (audioMap[audioFileName] !== undefined) {
                            destRel = audioMap[audioFileName];
                        }
                    }
                }

                var usedInArr = [];
                try {
                    var rawU = item.usedIn || [];
                    for (var uIdx = 0; uIdx < rawU.length; uIdx++) {
                        if (host.isCompItem(rawU[uIdx])) {
                            usedInArr.push({ id: str(rawU[uIdx].id), name: str(rawU[uIdx].name) });
                        }
                    }
                } catch (eUsedIn) {}

                var unusedFolder = (settings && settings.inboxFolder) ? settings.inboxFolder : "unused";
                var unusedCatName = isSequence
                    ? host.CATEGORY_PANEL_NAME.sequence
                    : (host.CATEGORY_PANEL_NAME[category] || host.CATEGORY_PANEL_NAME.other);
                var unusedRel = unusedFolder + "/" + unusedCatName;
                var unusedTarget = unusedFolder + "/" + unusedCatName;

                if (settings && settings.sortUnusedToRoot && (branch === "" || effectiveBranch === host.INBOX_BRANCH)) {
                    destRel = unusedRel;
                }

                var entry = {
                    /*
                     * The identity the client keys everything by: tracking
                     * clocks, issue records, task results. One item can produce
                     * TWO rows - itself and its proxy - so the item id alone is
                     * no longer unique.
                     */
                    key: "i" + str(item.id),
                    id: str(item.id),
                    isProxy: false,
                    name: str(item.name),
                    path: path,
                    ext: ext,
                    category: category,
                    routeKey: routeKey,
                    isSequence: isSequence,
                    sequence: sequenceInfo,
                    branch: branch,
                    branchResolved: effectiveBranch,
                    unassigned: (category === "material") ? false : (branch === ""),
                    /*
                     * Forced elements look unassigned so they file into
                     * 00_UNUSED, but a composition still USES them - deleting
                     * one would tear a hole in the project. The cleanup button
                     * must be able to tell the two apart.
                     */
                    forcedUnused: forced,
                    size: size,
                    state: state,
                    usedInCount: usedInArr.length,
                    usedInComps: usedInArr,
                    destRel: destRel,
                    destFile: isSequence ? "" : baseName(path),
                    unusedDestRel: unusedRel,
                    unusedPanelTarget: unusedTarget,
                    /*
                     * A route names a FOLDER. For an ordinary file the original
                     * file name has to be appended, or the copy lands as a file
                     * literally called "VIDEO" with no extension - which After
                     * Effects then refuses to relink, because a file with no
                     * extension is not a recognised type. A sequence is the one
                     * exception: its destination really is the folder, and the
                     * copy layer fills it frame by frame.
                     */
                    destPath: !report.workspace ? "" : (isSequence
                        ? report.workspace + "/" + destRel
                        : report.workspace + "/" + destRel + "/" + baseName(path)),
                    panelTarget: (settings && settings.sortUnusedToRoot && (branch === "" || effectiveBranch === host.INBOX_BRANCH))
                        ? unusedTarget
                        : panelTargetForFootage(category, isSequence, routeKey, branch),
                    panelPath: panelPathOf(item),
                    panelEligible: adopted
                        ? false
                        : panelEligible(item, settings, managed),
                    adopted: adopted,
                    hasProxy: false
                };

                try { entry.hasProxy = item.useProxy === true; } catch (e6) {}

                /*
                 * "Misplaced" compares FOLDERS, never whole paths. A copy that
                 * had to take a different name to avoid a collision is still
                 * exactly where it belongs; comparing names would report it as
                 * misplaced forever, and the legacy pass would copy it again on
                 * every run, each time under a new name.
                 */
                entry.misplaced = false;
                if (state === "protected" && entry.destPath) {
                    var destFolder = isSequence
                        ? entry.destPath
                        : entry.destPath.replace(/\/[^\/]*$/, "");
                    var curFolder = path.replace(/\/[^\/]*$/, "");
                    if (category === "material") {
                        if (!isMaterialLocation(curFolder)) {
                            entry.misplaced = lower(curFolder) !== lower(destFolder);
                        }
                    } else if (category === "audio") {
                        if (!isAudioLocation(curFolder)) {
                            entry.misplaced = lower(curFolder) !== lower(destFolder);
                        }
                    } else {
                        entry.misplaced = lower(curFolder) !== lower(destFolder);
                    }
                }

                if (entry.misplaced) report.counts.misplaced++;
                if (adopted) report.counts.adopted++;
                if (state === "pending") report.counts.pending++;
                else if (state === "protected") report.counts.protected_++;
                else if (state === "missing") report.counts.missing++;
                else if (state === "trusted") report.counts.trusted++;
                if (entry.unassigned) report.counts.unassigned++;

                report.items.push(entry);

                /*
                 * A proxy is a real file on a real disk and is lost exactly as
                 * easily as anything else, so it is protected too - but it is
                 * never a problem to report and never filed by format. Owner's
                 * decision, 2026-08-29: a proxy is an automatic exception that
                 * still moves inside the project, into the PROXY folder of the
                 * branch whose composition uses it.
                 */
                var proxySource = null, proxyFile = null;
                try {
                    if (item.useProxy === true && item.proxySource) {
                        proxySource = item.proxySource;
                        proxyFile = proxySource.file || null;
                    }
                } catch (eProxy) { proxySource = null; proxyFile = null; }

                if (proxyFile) {
                    var pPath = host.slashes(proxyFile.fsName);
                    var pExt = extensionOf(pPath);
                    var pCategory = host.categoryForExtension(pExt);
                    var pIsSequence = isSequenceSource(proxySource, pCategory);

                    var pMissing = false;
                    try { pMissing = !proxyFile.exists; } catch (eP1) { pMissing = true; }

                    var pState = "pending";
                    if (pMissing) pState = "missing";
                    else if (adopted) pState = "trusted";
                    else if (report.workspace && host.isInside(pPath, report.workspace)) {
                        pState = "protected";
                    } else {
                        var pt;
                        for (pt = 0; pt < settings.trustedPaths.length; pt++) {
                            if (host.isInside(pPath, settings.trustedPaths[pt])) {
                                pState = "trusted";
                                break;
                            }
                        }
                    }

                    var pSize = 0;
                    try { pSize = Number(proxyFile.length) || 0; } catch (eP2) { pSize = 0; }

                    var pSequence = pIsSequence
                        ? sequenceDescriptor(item, proxyFile)
                        : null;
                    var pRawName = baseName(pPath).replace(/\.[^.]+$/, "");
                    if (pSequence) {
                        pRawName = str(pSequence.prefix).replace(/[._\- ]+$/, "");
                    }
                    var pDestRel = applyRoute(
                        settings.routes.proxy || settings.routes.other,
                        effectiveBranch,
                        host.sanitizeSegment(pRawName) || "PROXY"
                    );
                    var pDestPath = !report.workspace ? "" : (pIsSequence
                        ? report.workspace + "/" + pDestRel
                        : report.workspace + "/" + pDestRel + "/" + baseName(pPath));

                    var pMisplaced = false;
                    if (pState === "protected" && pDestPath) {
                        var pDestFolder = pIsSequence
                            ? pDestPath
                            : pDestPath.replace(/\/[^\/]*$/, "");
                        pMisplaced =
                            lower(pPath.replace(/\/[^\/]*$/, "")) !== lower(pDestFolder);
                    }

                    report.counts.total++;
                    report.counts.proxies++;
                    if (pMisplaced) report.counts.misplaced++;
                    if (pState === "pending") report.counts.pending++;
                    else if (pState === "protected") report.counts.protected_++;
                    else if (pState === "missing") report.counts.missing++;
                    else if (pState === "trusted") report.counts.trusted++;

                    report.items.push({
                        key: "p" + str(item.id),
                        id: str(item.id),
                        isProxy: true,
                        name: str(item.name) + PROXY_SUFFIX,
                        path: pPath,
                        ext: pExt,
                        category: pCategory,
                        routeKey: "proxy",
                        isSequence: pIsSequence,
                        sequence: pSequence,
                        branch: branch,
                        branchResolved: effectiveBranch,
                        /*
                         * Never a cleanup candidate: a composition uses the
                         * element this proxy belongs to.
                         */
                        unassigned: false,
                        forcedUnused: false,
                        adopted: adopted,
                        size: pSize,
                        state: pState,
                        usedInCount: usedInArr.length,
                        usedInComps: usedInArr,
                        destRel: pDestRel,
                        destFile: pIsSequence ? "" : baseName(pPath),
                        destPath: pDestPath,
                        misplaced: pMisplaced,
                        /*
                         * A proxy is not an item in the Project panel - only the
                         * footage element it hangs off is.
                         */
                        panelTarget: "",
                        panelPath: "",
                        panelEligible: false,
                        hasProxy: false
                    });
                }
            }

            /* Panel eligibility for compositions, now that `managed` exists. */
            for (i = 0; i < report.comps.length; i++) {
                var compItem = compItems[i];
                report.comps[i].eligible = compItem
                    ? panelEligible(compItem, settings, managed)
                    : false;
                if (report.comps[i].eligible) report.counts.panelMoves++;
            }
            for (i = 0; i < report.items.length; i++) {
                if (report.items[i].panelEligible) report.counts.panelMoves++;
            }
        } catch (error) {
            report.ok = false;
            report.error = str(error) + " (line " + str(error.line) + ")";
        }

        return report;
    };

    /*
     * The report can run to hundreds of kilobytes on a real project, so it goes
     * to a file and evalScript returns only the path. Passing it back as an
     * evalScript return value works until the day a project is large enough that
     * it silently truncates.
     */
    host.auditToFile = function () {
        var report = host.audit();
        var path = host.tempFolder() + "/audit.json";
        if (!host.writeTextFile(path, host.jsonEncode(report))) {
            return "ERROR|The audit report could not be written to " + path;
        }
        return "OK|" + path;
    };

    host.findItemById = function (id) {
        var wanted = str(id), i, item;
        for (i = 1; i <= app.project.numItems; i++) {
            item = app.project.item(i);
            if (item && str(item.id) === wanted) return item;
        }
        return null;
    };

    host.collectProjectFonts = collectProjectFonts;

    host.scanFonts = function () {
        var report = {
            ok: true,
            error: "",
            projectSaved: false,
            projectPath: "",
            workspace: "",
            fonts: []
        };
        try {
            if (!app.project) {
                report.ok = false;
                report.error = "No project is open.";
                return report;
            }
            var projectFile = app.project.file;
            if (projectFile) {
                report.projectSaved = true;
                report.projectPath = host.slashes(projectFile.fsName);
                report.workspace = host.resolveWorkspace(report.projectPath).workspace;
            }
            report.fonts = host.collectProjectFonts(app.project);
        } catch (err) {
            report.ok = false;
            report.error = str(err);
        }
        return report;
    };

    host.scanFontsToFile = function () {
        var report = host.scanFonts();
        var path = host.tempFolder() + "/fonts.json";
        if (!host.writeTextFile(path, host.jsonEncode(report))) {
            return "ERROR|The fonts report could not be written to " + path;
        }
        return "OK|" + path;
    };

    $.global.PardDefenderHost = host;
})();
