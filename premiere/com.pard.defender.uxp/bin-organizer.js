/*
 * PardDefender - Premiere Pro UXP Project Bin Organizer
 *
 * @map role: Раскладка панели проекта Premiere Pro по папкам: свой бин на каждую секвенцию,
 *           внутри — VIDEO, IMAGES, VOICE & MUSIC, SFX, AFTER EFFECTS, OTHER; файлы из
 *           нескольких секвенций уходят в SHARED, не попавшие ни в одну — в UNUSED.
 * @map status: ready
 *
 * Only official asynchronous UXP APIs: FolderItem.createBinAction и
 * FolderItem.createMoveItemAction внутри Project.executeTransaction.
 * Проектные элементы и файлы на диске не удаляются и не перемещаются никогда:
 * меняется только то, в какой папке панели проекта лежит элемент.
 */
var PardPremiereBinOrganizer = (function () {
    "use strict";

    var api = {};

    var ppro = null;
    try { ppro = require("premierepro"); } catch (ePpro) {}

    /* Соседние модули панели: в UXP они уже глобальны, в Node — подгружаются. */
    var copyEngine = (typeof PardPremiereCopyEngine !== "undefined") ? PardPremiereCopyEngine : null;
    if (!copyEngine) { try { copyEngine = require("./copy-engine.js"); } catch (eCe) {} }
    var adapter = (typeof PardPremiereAdapter !== "undefined") ? PardPremiereAdapter : null;
    if (!adapter) { try { adapter = require("./adapter.js"); } catch (eAd) {} }

    api.setPpro = function (customPpro) { ppro = customPpro; };
    api.setCopyEngine = function (customEngine) { copyEngine = customEngine; };
    api.setAdapter = function (customAdapter) { adapter = customAdapter; };

    /* --------------------------------------------------------- имена папок */

    var GROUP_SHARED = "SHARED";
    var GROUP_UNUSED = "UNUSED";

    var CAT_VIDEO = "VIDEO";
    var CAT_IMAGES = "IMAGES";
    var CAT_VOICE_MUSIC = "VOICE & MUSIC";
    var CAT_SFX = "SFX";
    var CAT_AE = "AFTER EFFECTS";
    var CAT_OTHER = "OTHER";

    api.GROUP_SHARED = GROUP_SHARED;
    api.GROUP_UNUSED = GROUP_UNUSED;
    api.CATEGORIES = [CAT_VIDEO, CAT_IMAGES, CAT_VOICE_MUSIC, CAT_SFX, CAT_AE, CAT_OTHER];

    var RE_VIDEO = /^(mp4|mov|avi|mkv|mxf|wmv|flv|webm|m4v|prores|r3d|braw|mts|m2ts|vob|mpg|mpeg|3gp|gif|m2v|f4v|ts)$/;
    var RE_IMAGE = /^(png|jpg|jpeg|tga|tiff|tif|exr|bmp|webp|dpx|cr2|cr3|nef|arw|dng|psd|psb|ai|eps|svg|heic|hdr|sgi)$/;
    var RE_AUDIO = /^(mp3|wav|aif|aiff|aifc|m4a|aac|flac|ogg|oga|wma|opus|caf|mp2|au)$/;
    var RE_AE = /^(aep|aepx|aet)$/;

    /* Папка SFX выигрывает у «голоса и музыки»: эффект, попавший в голос,
     * владелец заметит сразу, а музыка среди эффектов потеряется. */
    var RE_HINT_SFX = /(^|[^a-zа-яё0-9])(sfx|fx|whoosh|hit|impact|foley|noise|riser|swoosh|boom|шум|эффект|звуки)([^a-zа-яё0-9]|$)/i;
    var RE_HINT_VOICE = /(^|[^a-zа-яё0-9])(vo|voice|voiceover|narration|dialogue|dialog|dictor|speech|голос|диктор|озвучка|речь|elevenlabs|tts)([^a-zа-яё0-9]|$)/i;
    var RE_HINT_MUSIC = /(^|[^a-zа-яё0-9])(music|song|track|bgm|музыка|песня)([^a-zа-яё0-9]|$)/i;

    function normalizeBinPath(p) {
        if (!p) return "";
        var s = String(p).replace(/\\/g, "/").replace(/\/+/g, "/");
        s = s.replace(/^\//, "").replace(/\/$/, "");
        if (s === "Root" || s === "root") return "";
        s = s.replace(/^Root\//, "");
        return s;
    }
    api.normalizeBinPath = normalizeBinPath;

    /* Имя бина не может содержать разделитель пути: binPath склеивается через «/»,
     * и секвенция «Intro/Final» иначе превратилась бы в два уровня папок. */
    function sanitizeBinName(name) {
        var s = String(name == null ? "" : name).replace(/[\\\/]+/g, "-");
        s = s.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
        if (s.length > 80) s = s.substring(0, 80).replace(/\s+$/, "");
        if (!s || s === "." || s === "..") s = "SEQUENCE";
        return s;
    }
    api.sanitizeBinName = sanitizeBinName;

    function extensionOf(item) {
        var src = (item && item.path) ? String(item.path) : "";
        if (!src && item && item.name) src = String(item.name);
        if (!src) return "";
        var base = src.replace(/\\/g, "/");
        base = base.substring(base.lastIndexOf("/") + 1);
        if (base.indexOf(".") === -1) return "";
        return base.substring(base.lastIndexOf(".") + 1).toLowerCase();
    }

    function hintsOf(item) {
        if (!item) return "";
        var parts = [item.name || "", item.binPath || "", item.path || ""];
        var tracks = item.audioTrackNames;
        if (tracks && tracks.length) parts = parts.concat(tracks);
        return parts.join("/");
    }

    /* Роль аудио: явный выбор владельца → подсказки движка копирования →
     * имена звуковых дорожек, на которых клип лежит. Неопознанное аудио
     * попадает к голосу и музыке: это папка по умолчанию, а не вердикт. */
    function audioRoleOf(item) {
        var explicit = item && item.audioRole ? String(item.audioRole) : "";
        if (/^(voice|music|sfx)$/.test(explicit)) return explicit;

        if (copyEngine && typeof copyEngine.audioRole === "function") {
            var engineRole = "";
            try { engineRole = copyEngine.audioRole(item) || ""; } catch (eRole) {}
            if (/^(voice|music|sfx)$/.test(engineRole)) return engineRole;
        }

        var hints = hintsOf(item);
        if (RE_HINT_SFX.test(hints)) return "sfx";
        if (RE_HINT_VOICE.test(hints)) return "voice";
        if (RE_HINT_MUSIC.test(hints)) return "music";
        return "unknown";
    }
    api.audioRoleOf = audioRoleOf;

    function categoryOf(item) {
        var ext = extensionOf(item);
        if (RE_AE.test(ext)) return CAT_AE;
        if (RE_AUDIO.test(ext)) {
            return audioRoleOf(item) === "sfx" ? CAT_SFX : CAT_VOICE_MUSIC;
        }
        if (RE_VIDEO.test(ext)) return CAT_VIDEO;
        if (RE_IMAGE.test(ext)) return CAT_IMAGES;

        var classification = item && item.classification ? String(item.classification) : "";
        if (classification === "multicam" || classification === "merged") return CAT_VIDEO;

        return CAT_OTHER;
    }
    api.categoryOf = categoryOf;

    function isSequenceItem(item) {
        if (!item) return false;
        return item.isSequence === true || item.classification === "sequence";
    }

    function movableRef(item) {
        if (!item) return null;
        return item._projectItem || item._nativeItem || item.projectItem || null;
    }

    function sequenceNamesOf(item) {
        var raw = (item && item.usedBySequences) || [];
        if (!raw.length) return [];
        var seen = {};
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var n = sanitizeBinName(raw[i]);
            if (!n || seen[n]) continue;
            seen[n] = true;
            out.push(n);
        }
        return out;
    }

    /* Папка считается ручной, если её верхний уровень не создавал PardDefender.
     * Элемент в корне проекта ручным не считается: там он лежит просто так. */
    function isManualBinPath(currentPath, groupNames) {
        if (!currentPath) return false;
        var top = currentPath.indexOf("/") === -1 ? currentPath : currentPath.substring(0, currentPath.indexOf("/"));
        if (top === GROUP_SHARED || top === GROUP_UNUSED) return false;
        return !(groupNames && groupNames[top]);
    }
    api.isManualBinPath = isManualBinPath;

    /* ------------------------------------------------------------- планирование */

    api.planLayout = function (report, options) {
        var opts = options || {};
        var keepManual = !!opts.keepManualBins;

        var plan = {
            ok: false,
            reason: "",
            keepManualBins: keepManual,
            moves: [],
            binsToCreate: [],
            tree: [],
            skippedManual: [],
            skipped: [],
            stats: { total: 0, moving: 0, inPlace: 0, skippedManual: 0, skipped: 0, sequences: 0 }
        };

        if (!report || !report.ok) {
            plan.reason = "NO_REPORT";
            return plan;
        }
        if (!report.projectSaved) {
            plan.reason = "PROJECT_NOT_SAVED";
            return plan;
        }

        var items = report.items || [];
        var groupNames = {};
        var i;

        for (i = 0; i < items.length; i++) {
            if (isSequenceItem(items[i])) {
                groupNames[sanitizeBinName(items[i].name)] = true;
                plan.stats.sequences++;
            }
        }

        var treeIndex = {};
        var binsNeeded = {};

        function groupKind(group) {
            if (group === GROUP_SHARED) return "shared";
            if (group === GROUP_UNUSED) return "unused";
            return "sequence";
        }

        function noteInTree(group, bin, name, moving) {
            var gKey = group;
            if (!treeIndex[gKey]) {
                treeIndex[gKey] = { group: group, kind: groupKind(group), total: 0, moving: 0, bins: [], binIndex: {} };
                plan.tree.push(treeIndex[gKey]);
            }
            var g = treeIndex[gKey];
            g.total++;
            if (moving) g.moving++;
            var bKey = bin || "";
            if (!g.binIndex[bKey]) {
                g.binIndex[bKey] = { bin: bKey, total: 0, moving: 0, items: [] };
                g.bins.push(g.binIndex[bKey]);
            }
            var b = g.binIndex[bKey];
            b.total++;
            if (moving) b.moving++;
            b.items.push({ name: name, moving: !!moving });
        }

        function needBin(binPath) {
            if (!binPath) return;
            var parts = binPath.split("/");
            var acc = "";
            for (var k = 0; k < parts.length; k++) {
                acc = acc ? (acc + "/" + parts[k]) : parts[k];
                binsNeeded[acc] = true;
            }
        }

        for (i = 0; i < items.length; i++) {
            var it = items[i];
            if (!it) continue;

            var group;
            var category = "";
            var target;

            if (isSequenceItem(it)) {
                /* Секвенция живёт в собственном бине, рядом со своими медиа. */
                group = sanitizeBinName(it.name);
                target = group;
            } else {
                var seqs = sequenceNamesOf(it);
                if (seqs.length === 1) {
                    group = seqs[0];
                } else if (seqs.length > 1) {
                    group = GROUP_SHARED;
                } else if (it.usedOnTimeline) {
                    /* Клип на таймлайне есть, но какая секвенция его держит —
                     * не определилось. В UNUSED такой файл отправлять нельзя. */
                    group = GROUP_SHARED;
                } else {
                    group = GROUP_UNUSED;
                }
                category = categoryOf(it);
                target = group + "/" + category;
            }

            plan.stats.total++;

            var current = normalizeBinPath(it.binPath);
            if (current === target) {
                plan.stats.inPlace++;
                noteInTree(group, category, it.name || "—", false);
                continue;
            }

            if (keepManual && isManualBinPath(current, groupNames)) {
                plan.skippedManual.push({ id: it.id, name: it.name || "—", binPath: current });
                plan.stats.skippedManual++;
                continue;
            }

            if (!movableRef(it)) {
                plan.skipped.push({ id: it.id, name: it.name || "—", reason: "NO_PROJECT_ITEM" });
                plan.stats.skipped++;
                continue;
            }

            needBin(target);
            plan.moves.push({
                id: it.id,
                name: it.name || "—",
                from: current,
                to: target,
                group: group,
                category: category,
                item: it
            });
            plan.stats.moving++;
            noteInTree(group, category, it.name || "—", true);
        }

        var needed = [];
        for (var p in binsNeeded) {
            if (binsNeeded.hasOwnProperty(p)) needed.push(p);
        }
        /* Родители раньше детей: создавать «Intro/VIDEO» до «Intro» нельзя. */
        needed.sort(function (a, b) {
            var da = a.split("/").length, db = b.split("/").length;
            if (da !== db) return da - db;
            return a < b ? -1 : (a > b ? 1 : 0);
        });
        plan.binsToCreate = needed;

        plan.tree.sort(function (a, b) {
            var rank = { sequence: 0, shared: 1, unused: 2 };
            if (rank[a.kind] !== rank[b.kind]) return rank[a.kind] - rank[b.kind];
            return a.group < b.group ? -1 : (a.group > b.group ? 1 : 0);
        });
        for (i = 0; i < plan.tree.length; i++) {
            var order = api.CATEGORIES;
            plan.tree[i].bins.sort(function (a, b) {
                var ia = order.indexOf(a.bin), ib = order.indexOf(b.bin);
                if (ia === -1) ia = -1; // сама секвенция («») идёт первой
                if (ib === -1) ib = -1;
                if (ia !== ib) return ia - ib;
                return 0;
            });
            delete plan.tree[i].binIndex;
        }

        plan.ok = true;
        return plan;
    };

    /* ------------------------------------------------------------- применение */

    function resolveMaybe(value) {
        if (value && typeof value.then === "function") return value;
        return Promise.resolve(value);
    }

    /*
     * getRootItem() и getItems() отдают ProjectItem, а методы папки —
     * createBinAction и createMoveItemAction — живут на FolderItem. Без
     * приведения их на узле просто нет: первый живой прогон сообщил
     * NO_CREATE_BIN_API на каждую папку и не создал ни одной, после чего все
     * перемещения остались без папки назначения. Приведение делается там же,
     * где узел кладётся в индекс, чтобы ниже по коду оно уже не требовалось.
     */
    function asFolder(node) {
        if (!node) return null;
        if (typeof node.createBinAction === "function") return node;
        if (ppro && ppro.FolderItem) {
            if (typeof ppro.FolderItem.cast === "function") {
                try {
                    var casted = ppro.FolderItem.cast(node);
                    if (casted) return casted;
                } catch (eCast) {}
            }
            if (typeof ppro.FolderItem.queryCast === "function") {
                try {
                    var queried = ppro.FolderItem.queryCast(node);
                    if (queried) return queried;
                } catch (eQuery) {}
            }
        }
        return node;
    }
    api.asFolder = asFolder;

    function looksLikeBin(node, root) {
        if (!node) return false;
        if (adapter && typeof adapter.isBinNode === "function") {
            try { return !!adapter.isBinNode(node, root); } catch (eIs) {}
        }
        if (node === root) return true;
        if (node.isBin === true || node.isFolder === true) return true;
        if (node.isBin === false || node.isFolder === false) return false;
        if (node.type === 2 || node.type === 3 || node.type === "bin" || node.type === "root") return true;
        if (ppro && ppro.FolderItem && typeof ppro.FolderItem.queryCast === "function") {
            try { if (ppro.FolderItem.queryCast(node)) return true; } catch (eQc) {}
        }
        if (typeof node.createBinAction === "function") return true;
        return false;
    }

    async function childrenOf(rawNode) {
        /* getItems() живёт на FolderItem: без приведения вложенный бин
         * выглядит пустым и его содержимое не попадает в индекс. */
        var node = asFolder(rawNode);
        if (!node) return [];
        if (adapter && typeof adapter.resolveChildren === "function") {
            try {
                return await new Promise(function (resolve) {
                    adapter.resolveChildren(node, function (list) { resolve(Array.isArray(list) ? list : []); });
                });
            } catch (eRc) {}
        }
        var raw = null;
        if (typeof node.getItems === "function") {
            try { raw = await resolveMaybe(node.getItems()); } catch (eGi) {}
        }
        if (!raw && typeof node.getChildren === "function") {
            try { raw = await resolveMaybe(node.getChildren()); } catch (eGc) {}
        }
        if (!raw) raw = node.children || node.items;
        if (!raw) return [];
        if (Array.isArray(raw)) return raw;
        var out = [];
        var count = (typeof raw.numItems === "number") ? raw.numItems : (typeof raw.length === "number" ? raw.length : 0);
        for (var i = 0; i < count; i++) {
            var child = (typeof raw.item === "function") ? raw.item(i) : raw[i];
            if (child) out.push(child);
        }
        return out;
    }

    async function indexBins(root) {
        var index = {};
        index[""] = asFolder(root);
        var queue = [{ node: root, path: "" }];
        var guard = 0;
        while (queue.length > 0 && guard++ < 5000) {
            var cur = queue.shift();
            var kids = await childrenOf(cur.node);
            for (var i = 0; i < kids.length; i++) {
                var kid = kids[i];
                if (!looksLikeBin(kid, root)) continue;
                var nm = sanitizeBinName(kid.name || "");
                if (!nm || nm === "SEQUENCE" && !kid.name) continue;
                var full = cur.path ? (cur.path + "/" + nm) : nm;
                if (!index[full]) index[full] = asFolder(kid);
                queue.push({ node: kid, path: full });
            }
        }
        return index;
    }
    api.indexBins = indexBins;

    function runTransaction(project, actions, label) {
        if (!project || typeof project.executeTransaction !== "function") return false;
        var added = 0;
        var result;
        try {
            result = project.executeTransaction(function (compound) {
                for (var i = 0; i < actions.length; i++) {
                    if (!actions[i]) continue;
                    try {
                        if (compound && typeof compound.addAction === "function") {
                            /* addAction возвращает boolean: отказ не считается
                             * добавленным действием, иначе отвергнутая
                             * транзакция отчитается об успехе. */
                            if (compound.addAction(actions[i]) !== false) added++;
                        }
                    } catch (eAdd) {}
                }
            }, label);
        } catch (eTx) {
            return false;
        }
        if (result === false) return false;
        return added > 0;
    }

    function makeBinAction(parent, name) {
        var folder = asFolder(parent);
        if (!folder || typeof folder.createBinAction !== "function") return null;
        var action = null;
        try { action = folder.createBinAction(name, false); } catch (eB1) {}
        if (!action) {
            try { action = folder.createBinAction(name); } catch (eB2) {}
        }
        return action || null;
    }

    function makeMoveAction(owner, item, target) {
        var folder = asFolder(owner);
        var dest = asFolder(target);
        if (!folder || typeof folder.createMoveItemAction !== "function") return null;
        try { return folder.createMoveItemAction(item, dest) || null; } catch (eMv) { return null; }
    }

    /*
     * Документация UXP описывает createMoveItemAction(item, newParent), но не
     * говорит, на каком FolderItem его вызывать: на текущем родителе элемента
     * или на папке-получателе. Соседний createRemoveItemAction документирован
     * как "removes the given item from this folder", значит скорее первое, —
     * но полагаться на догадку нельзя. Получатели пробуются по очереди: если
     * перемещение не состоялось, следующий проход строит действие на следующем.
     */
    function moveOwners(candidates) {
        var owners = [];
        var keys = [];
        for (var i = 0; i < candidates.length; i++) {
            var node = asFolder(candidates[i] ? candidates[i].node : null);
            if (!node || typeof node.createMoveItemAction !== "function") continue;
            var key = candidates[i].key || "";
            if (key && keys.indexOf(key) !== -1) continue;
            if (!key && owners.indexOf(node) !== -1) continue;
            owners.push(node);
            keys.push(key);
        }
        return owners;
    }

    /*
     * UXP на каждый вызов отдаёт новую JS-обёртку вокруг одного и того же
     * элемента проекта, поэтому сравнение по ссылке (===) в живом Premiere
     * почти никогда не сработает. Опознавать бин нужно по его идентификатору.
     */
    /*
     * getId() документирован у ProjectItem и отсутствует у FolderItem. Папка,
     * приведённая к FolderItem ради createBinAction, теряет идентификатор, и
     * ключ скатывается к имени без пути: ручная папка VIDEO в корне и целевая
     * «Секвенция/VIDEO» становятся неотличимы. Обратное приведение к
     * ProjectItem возвращает идентификатор, не отнимая методов папки.
     */
    function asProjectItem(node) {
        if (!node) return null;
        if (typeof node.getId === "function") return node;
        if (ppro && ppro.ProjectItem && typeof ppro.ProjectItem.cast === "function") {
            try {
                var casted = ppro.ProjectItem.cast(node);
                if (casted && typeof casted.getId === "function") return casted;
            } catch (eCast) {}
        }
        return node;
    }
    api.asProjectItem = asProjectItem;

    /* Ключ, построенный на настоящем идентификаторе, а не на имени. Только
     * такой ключ имеет право решать, что два узла — один и тот же бин. */
    function isStrongKey(key) {
        return !!key && (key.indexOf("id:") === 0 || key.indexOf("tree:") === 0);
    }

    async function nodeKey(node) {
        if (!node) return "";
        var identified = asProjectItem(node);
        if (identified && typeof identified.getId === "function") {
            try {
                var gid = await resolveMaybe(identified.getId());
                if (gid) return "id:" + String(gid);
            } catch (eId) {}
        }
        if (node.guid) return "id:" + String(node.guid);
        if (node.nodeId) return "id:" + String(node.nodeId);
        if (node.treePath) return "tree:" + String(node.treePath);
        return "name:" + sanitizeBinName(node.name || "");
    }

    /* Путь бина снизу вверх: им проверяется, что элемент попал именно туда,
     * а не в одноимённую папку под другим родителем. */
    async function binPathOf(node, root, rootKey) {
        var parts = [];
        var cur = node;
        var guard = 0;
        while (cur && guard++ < 32) {
            if (cur === root) break;
            var curKey = await nodeKey(cur);
            /* Корень опознаётся по идентификатору. По имени нельзя: папка,
             * названная как корень, оборвала бы путь на полпути. */
            if (isStrongKey(rootKey) && curKey === rootKey) break;
            var nm = sanitizeBinName(cur.name || "");
            if (!nm) break;
            parts.unshift(nm);
            var next = null;
            if (typeof cur.getParentBin === "function") {
                try { next = await resolveMaybe(cur.getParentBin()); } catch (ePp) {}
            }
            if (!next) next = cur.parent || null;
            cur = next;
        }
        return parts.join("/");
    }

    async function parentBinOf(item, index, fromPath, root) {
        if (item && typeof item.getParentBin === "function") {
            try {
                var pb = await resolveMaybe(item.getParentBin());
                if (pb) return pb;
            } catch (ePb) {}
        }
        if (item && item.parent) return item.parent;
        var known = index[normalizeBinPath(fromPath)];
        if (known) return known;
        return root;
    }

    api.applyLayout = async function (project, plan, options) {
        var opts = options || {};
        var result = {
            ok: false,
            reason: "",
            binsCreated: [],
            moved: [],
            failed: []
        };

        if (!project) {
            result.reason = "NO_PROJECT";
            return result;
        }
        if (!plan || !plan.ok) {
            result.reason = plan && plan.reason ? plan.reason : "NO_PLAN";
            return result;
        }
        if (!plan.moves || plan.moves.length === 0) {
            result.ok = true;
            result.reason = "NOTHING_TO_DO";
            return result;
        }

        var root = null;
        try {
            root = await resolveMaybe(typeof project.getRootItem === "function" ? project.getRootItem() : project.rootItem);
        } catch (eRoot) {}
        if (!root) {
            result.reason = "NO_ROOT_ITEM";
            return result;
        }
        root = asFolder(root);

        var index = await indexBins(root);
        var i;

        /*
         * Папки создаются уровнями: все бины одной глубины — одна транзакция.
         * По транзакции на бин владелец получил бы сотню шагов отмены за один
         * проход, а дочерний бин всё равно нельзя создать раньше родителя.
         */
        var toCreate = [];
        var maxDepth = 0;
        for (i = 0; i < plan.binsToCreate.length; i++) {
            if (index[plan.binsToCreate[i]]) continue;
            toCreate.push(plan.binsToCreate[i]);
            var d = plan.binsToCreate[i].split("/").length;
            if (d > maxDepth) maxDepth = d;
        }

        for (var level = 1; level <= maxDepth; level++) {
            var levelActions = [];
            var levelTargets = [];
            var touchedParents = [];

            for (i = 0; i < toCreate.length; i++) {
                var binPath = toCreate[i];
                if (binPath.split("/").length !== level || index[binPath]) continue;
                var slash = binPath.lastIndexOf("/");
                var parentPath = slash === -1 ? "" : binPath.substring(0, slash);
                var binName = slash === -1 ? binPath : binPath.substring(slash + 1);
                var parent = index[parentPath];
                if (!parent) {
                    result.failed.push({ target: binPath, reason: "NO_PARENT_BIN" });
                    continue;
                }
                var action = makeBinAction(parent, binName);
                if (!action) {
                    result.failed.push({ target: binPath, reason: "NO_CREATE_BIN_API" });
                    continue;
                }
                levelActions.push(action);
                levelTargets.push({ path: binPath, name: binName, parent: parent });
                if (touchedParents.indexOf(parent) === -1) touchedParents.push(parent);
            }

            if (levelActions.length === 0) continue;

            if (!runTransaction(project, levelActions, "PardDefender: папки раскладки")) {
                for (i = 0; i < levelTargets.length; i++) {
                    result.failed.push({ target: levelTargets[i].path, reason: "CREATE_BIN_REJECTED" });
                }
                continue;
            }

            /* Созданный бин ищется в проекте, а не предполагается: Action
             * объекта не возвращает, и дерево читается заново. */
            var childCache = [];
            for (i = 0; i < touchedParents.length; i++) {
                childCache.push({ parent: touchedParents[i], kids: await childrenOf(touchedParents[i]) });
            }

            for (i = 0; i < levelTargets.length; i++) {
                var target = levelTargets[i];
                var kids = [];
                for (var c = 0; c < childCache.length; c++) {
                    if (childCache[c].parent === target.parent) { kids = childCache[c].kids; break; }
                }
                var created = null;
                for (var k = 0; k < kids.length; k++) {
                    if (looksLikeBin(kids[k], root) && sanitizeBinName(kids[k].name || "") === target.name) created = kids[k];
                }
                if (!created) {
                    result.failed.push({ target: target.path, reason: "CREATED_BIN_NOT_FOUND" });
                    continue;
                }
                index[target.path] = asFolder(created);
                result.binsCreated.push(target.path);
            }
        }

        var chunkSize = typeof opts.chunkSize === "number" && opts.chunkSize > 0 ? opts.chunkSize : 100;
        var moves = plan.moves;

        var rootKey = await nodeKey(root);

        for (var start = 0; start < moves.length; start += chunkSize) {
            var batch = moves.slice(start, start + chunkSize);
            var queue = [];

            for (i = 0; i < batch.length; i++) {
                var move = batch[i];
                var item = movableRef(move.item);
                if (!item) {
                    result.failed.push({ id: move.id, name: move.name, reason: "NO_PROJECT_ITEM" });
                    continue;
                }
                var target = index[move.to];
                if (!target) {
                    result.failed.push({ id: move.id, name: move.name, reason: "NO_TARGET_BIN" });
                    continue;
                }
                var currentParent = await parentBinOf(item, index, move.from, root);
                /*
                 * Операция, которая окажется no-op, хосту не отправляется.
                 * «Та же папка» — это совпадение идентификаторов или полного
                 * пути. Совпадение имён не годится: без идентификатора ключ
                 * сводится к имени, и элемент из ручной папки VIDEO никогда
                 * не уехал бы в «Секвенция/VIDEO» — молча, без отказа.
                 */
                var currentKey = await nodeKey(currentParent);
                var targetKey = await nodeKey(target);
                var currentPath = await binPathOf(currentParent, root, rootKey);
                var sameById = isStrongKey(currentKey) && currentKey === targetKey;
                if (currentParent === target || sameById || currentPath === move.to) continue;

                var owners = moveOwners([
                    { node: currentParent, key: currentKey },
                    { node: target, key: targetKey },
                    { node: root, key: rootKey }
                ]);
                if (owners.length === 0) {
                    result.failed.push({ id: move.id, name: move.name, reason: "NO_MOVE_API" });
                    continue;
                }
                queue.push({ move: move, item: item, target: target, owners: owners, round: 0 });
            }

            while (queue.length > 0) {
                var actions = [];
                var pending = [];
                var deferred = [];

                for (i = 0; i < queue.length; i++) {
                    var task = queue[i];
                    var action = null;
                    while (!action && task.round < task.owners.length) {
                        action = makeMoveAction(task.owners[task.round], task.item, task.target);
                        task.round++;
                    }
                    if (!action) {
                        result.failed.push({ id: task.move.id, name: task.move.name, reason: "NO_MOVE_API" });
                        continue;
                    }
                    actions.push(action);
                    pending.push(task);
                }

                if (actions.length === 0) break;

                var okTx = runTransaction(project, actions, "PardDefender: раскладка по папкам");

                /* Перемещение проверяется по факту, а не по возвращённому значению:
                 * сверяется весь путь бина, в котором элемент оказался. */
                for (i = 0; i < pending.length; i++) {
                    var done = pending[i];
                    var sameBin = false;
                    if (okTx) {
                        var landed = await parentBinOf(done.item, index, done.move.to, root);
                        var landedPath = await binPathOf(landed, root, rootKey);
                        sameBin = landedPath === done.move.to;
                        if (!sameBin) {
                            var landedKey = await nodeKey(landed);
                            var wantedKey = await nodeKey(done.target);
                            sameBin = landed === done.target ||
                                (isStrongKey(landedKey) && landedKey === wantedKey);
                        }
                    }
                    if (sameBin) {
                        result.moved.push({ id: done.move.id, name: done.move.name, to: done.move.to });
                    } else if (done.round < done.owners.length) {
                        deferred.push(done);
                    } else {
                        result.failed.push({
                            id: done.move.id,
                            name: done.move.name,
                            reason: okTx ? "VERIFY_FAILED" : "TRANSACTION_REJECTED"
                        });
                    }
                }

                queue = deferred;
            }
        }

        result.ok = result.failed.length === 0;
        if (!result.ok) result.reason = "PARTIAL";
        return result;
    };

    return api;
})();

if (typeof module !== "undefined" && module.exports) {
    module.exports = PardPremiereBinOrganizer;
}
