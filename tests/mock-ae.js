/*
 *
 * @map role: Мок объектной модели After Effects: настоящие .jsx
 *           загружаются через vm.
 * @map status: ready
 * A minimal After Effects object model, just large enough to run the real host
 * modules under Node. Only the surface PardDefender actually touches is
 * implemented; anything else is deliberately absent so an accidental dependency
 * fails loudly instead of passing on a stub.
 */
"use strict";

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var nextId = 1;

function Item(name) {
    this.id = nextId++;
    this.name = name;
    this.label = 0;
    this.comment = "";
    this.parentFolder = null;
}

Item.prototype.remove = function () {
    if (this._project) {
        var idx = this._project.items.indexOf(this);
        if (idx !== -1) {
            this._project.items.splice(idx, 1);
        }
    }
};

Object.defineProperty(Item.prototype, "usedIn", {
    get: function () {
        var project = this._project;
        if (!project) return [];
        var out = [], i, j, comp;
        for (i = 0; i < project.items.length; i++) {
            comp = project.items[i];
            if (!(comp instanceof CompItem)) continue;
            for (j = 0; j < comp.layers.length; j++) {
                if (comp.layers[j].source === this) { out.push(comp); break; }
            }
        }
        return out;
    }
});

/*
 * Only the surface the scan touches: the switches that decide whether a
 * disabled layer is forgotten or disabled on purpose, plus a property tree
 * shallow enough to carry an effect layer-reference or an expression.
 */
function MockProperty(options) {
    var o = options || {};
    this.name = o.name || "prop";
    this.expressionEnabled = o.expression ? true : false;
    this.expression = o.expression || "";
    this.propertyValueType = o.propertyValueType;
    this.value = o.value;
    this._children = o.children || [];
}

Object.defineProperty(MockProperty.prototype, "numProperties", {
    get: function () { return this._children.length; }
});

MockProperty.prototype.property = function (i) { return this._children[i - 1]; };

function MockTransformValue(val) {
    this.value = val.slice();
    this._keyframes = [];
}
MockTransformValue.prototype.valueAtTime = function () { return this.value; };
MockTransformValue.prototype.setValueAtTime = function () {};
MockTransformValue.prototype.setValue = function (val) { this.value = val.slice ? val.slice() : val; };
Object.defineProperty(MockTransformValue.prototype, "numKeys", {
    get: function () { return this._keyframes.length; }
});

function MockTransform(options) {
    var o = options || {};
    this.position = new MockTransformValue(o.position || [0, 0]);
    this.anchorPoint = new MockTransformValue(o.anchorPoint || [0, 0]);
    this.scale = new MockTransformValue(o.scale || [100, 100]);
}

/* Support xform.property("ADBE Position") etc. as in real ExtendScript. */
MockTransform.prototype.property = function (matchName) {
    if (matchName === "ADBE Position") return this.position;
    if (matchName === "ADBE Anchor Point") return this.anchorPoint;
    if (matchName === "ADBE Scale") return this.scale;
    return null;
};

function isAudioItemSource(source) {
    if (!source) return false;
    var name = source.name || (source.mainSource && source.mainSource.file && source.mainSource.file.name) || "";
    return /\.(wav|mp3|aif|aiff|aifc|m4a|aac|flac|ogg|oga|wma|opus|caf|mp2|au)$/i.test(name);
}

function MockLayer(comp, source, options) {
    var o = options || {};
    this.containingComp = comp;
    this.source = source || null;
    this.name = o.name || (source ? source.name : "layer");
    var isAudio = isAudioItemSource(source);
    this.hasAudio = o.hasAudio !== undefined ? o.hasAudio === true : isAudio;
    this.hasVideo = o.hasVideo !== undefined ? o.hasVideo === true : !isAudio;
    this.enabled = o.enabled === undefined ? (this.hasVideo ? true : false) : o.enabled;
    this.audioEnabled = o.audioEnabled !== undefined ? o.audioEnabled === true : (this.hasAudio ? true : false);
    this.adjustmentLayer = o.adjustmentLayer === true;
    this.guideLayer = o.guideLayer === true;
    this.isTrackMatte = o.isTrackMatte === true;
    this.parent = o.parent || null;
    this.label = o.label || 0;
    this.locked = o.locked === true;
    this.selected = false;
    this._children = [];
    this.transform = new MockTransform(o.transform);
    this.matchName = o.matchName || (o.isText ? "ADBE Text Layer" : "ADBE Layer");
    if (o.textDocument) {
        var td = typeof o.textDocument === "object" ? o.textDocument : { font: o.textDocument };
        var keys = o.textKeys || [];
        this.textProperty = {
            name: "Source Text",
            matchName: "ADBE Text Document",
            value: td,
            numKeys: keys.length,
            keyValue: function (k) { return keys[k - 1] || td; }
        };
        this.matchName = "ADBE Text Layer";
    }
}

Object.defineProperty(MockLayer.prototype, "index", {
    get: function () { return this.containingComp.layers.indexOf(this) + 1; }
});

Object.defineProperty(MockLayer.prototype, "numProperties", {
    get: function () { return this._children.length; }
});

MockLayer.prototype.property = function (i) {
    if (typeof i === "string") {
        if (i === "Transform" || i === "ADBE Transform Group") return this.transform;
        if (i === "Source Text" || i === "ADBE Text Properties") return this.textProperty || null;
        return this._children[0];
    }
    return this._children[i - 1];
};

MockLayer.prototype.replaceSource = function (newSource, fixExpressions) {
    if (this.locked) {
        throw new Error("Cannot replace source of a locked layer");
    }
    this.source = newSource;
};

/* An effect parameter that points at another layer by index - Set Matte,
 * Displacement Map, Element 3D and the rest. */
MockLayer.prototype.referenceLayer = function (index) {
    this._children.push(new MockProperty({
        name: "Layer",
        propertyValueType: PropertyValueType.LAYER_INDEX,
        value: index
    }));
    return this;
};

MockLayer.prototype.addExpression = function (text) {
    this._children.push(new MockProperty({ name: "Opacity", expression: text }));
    return this;
};

var PropertyValueType = { LAYER_INDEX: 6 };

var ImportAsType = {
    COMP_CROPPED_LAYERS: 1,
    COMP: 2,
    FOOTAGE: 3,
    PROJECT: 4
};

function ImportOptions(file) {
    this.file = file;
    this.importAs = ImportAsType.FOOTAGE;
    this.sequence = false;
    this.forceAlphabetical = false;
}
ImportOptions.prototype.canImportAs = function (type) {
    return true;
};

function CompItem(name) {
    Item.call(this, name);
    this.layers = [];
    this.duration = 10;
}

CompItem.prototype = Object.create(Item.prototype);
CompItem.prototype.constructor = CompItem;
/* Adds a layer whose source is the given item and returns the LAYER. */
CompItem.prototype.addLayer = function (source, options) {
    var layer = new MockLayer(this, source, options);
    this.layers.push(layer);
    return layer;
};

CompItem.prototype.addTextLayer = function (textDoc, options) {
    var opts = options || {};
    opts.isText = true;
    opts.textDocument = textDoc;
    var layer = new MockLayer(this, null, opts);
    this.layers.push(layer);
    return layer;
};

CompItem.prototype.layer = function (i) { return this.layers[i - 1]; };

CompItem.prototype.openInViewer = function () { this._opened = true; return this; };


Object.defineProperty(CompItem.prototype, "numLayers", {
    get: function () { return this.layers.length; }
});

function FolderItem(name) {
    Item.call(this, name);
}
FolderItem.prototype = Object.create(Item.prototype);
FolderItem.prototype.constructor = FolderItem;

function FileSource(filePath, isStill) {
    this.file = new MockFile(filePath);
    this.isStill = isStill !== false;
    this.alphaMode = 1;
    this.conformFrameRate = 0;
    this.loop = 1;
}

function SolidSource() { this.file = null; }
function PlaceholderSource() { this.file = null; }

function FootageItem(name, filePath, options) {
    Item.call(this, name);
    var opts = options || {};
    this.mainSource = opts.solid
        ? new SolidSource()
        : new FileSource(filePath, opts.isStill !== false);
    this.duration = opts.duration === undefined ? 0 : opts.duration;
    this.footageMissing = opts.missing === true;
    this.useProxy = opts.useProxy === true;
    this.width = opts.width || 1920;
    this.height = opts.height || 1080;
    /* A proxy is its own source object with its own file, exactly as in AE. */
    this.proxySource = opts.proxy
        ? new FileSource(opts.proxy, opts.proxyIsStill !== false)
        : null;
}
FootageItem.prototype = Object.create(Item.prototype);
FootageItem.prototype.constructor = FootageItem;

FootageItem.prototype.setProxy = function (file) {
    this.proxySource = new FileSource(String(file.fsName).replace(/\\/g, "/"), true);
    this.useProxy = true;
    return this.proxySource;
};

FootageItem.prototype.setProxyWithSequence = function (file) {
    this.proxySource = new FileSource(String(file.fsName).replace(/\\/g, "/"), false);
    this.useProxy = true;
    return this.proxySource;
};

FootageItem.prototype.setProxyToNone = function () {
    this.proxySource = null;
    this.useProxy = false;
};

FootageItem.prototype.replace = function (file) {
    this.mainSource = new FileSource(String(file.fsName).replace(/\\/g, "/"), true);
};

FootageItem.prototype.replaceWithSequence = function (file) {
    this.mainSource = new FileSource(String(file.fsName).replace(/\\/g, "/"), false);
};

/* --------------------------------------------------------------- File stubs */

var virtualFiles = {};

function MockFile(p) {
    this.fsName = String(p || "").replace(/\//g, path.sep);
    this._slash = String(p || "").replace(/\\/g, "/");
}

Object.defineProperty(MockFile.prototype, "exists", {
    get: function () {
        var key = this._slash.toLowerCase();
        return virtualFiles.hasOwnProperty(key) || fs.existsSync(this.fsName);
    }
});

Object.defineProperty(MockFile.prototype, "length", {
    get: function () {
        var key = this._slash.toLowerCase();
        return virtualFiles.hasOwnProperty(key) ? virtualFiles[key] : 0;
    }
});

Object.defineProperty(MockFile.prototype, "parent", {
    get: function () {
        return new MockFolder(this._slash.replace(/\/[^\/]*$/, ""));
    }
});

/*
 * ExtendScript's File I/O, backed by real files in a real temp folder. The
 * host passes every plan and every report through a file rather than through
 * an evalScript return value, so without this the whole relink path - the
 * riskiest code in the project - could not be exercised at all.
 */
MockFile.prototype.open = function (mode) {
    this._mode = mode === "w" ? "w" : "r";
    if (this._mode === "r") {
        if (!fs.existsSync(this.fsName)) return false;
        try { this._buffer = fs.readFileSync(this.fsName, "utf8"); }
        catch (e) { return false; }
        return true;
    }
    this._buffer = "";
    return true;
};

MockFile.prototype.read = function () { return this._buffer || ""; };

MockFile.prototype.write = function (text) {
    this._buffer = (this._buffer || "") + String(text);
    return true;
};

MockFile.prototype.close = function () {
    if (this._mode === "w") {
        fs.mkdirSync(path.dirname(this.fsName), { recursive: true });
        fs.writeFileSync(this.fsName, this._buffer || "", "utf8");
    }
    this._mode = null;
    return true;
};

/* File.name в ExtendScript — это имя без папки. */
Object.defineProperty(MockFile.prototype, "name", {
    get: function () { return this._slash.substring(this._slash.lastIndexOf("/") + 1); }
});

MockFile.prototype.remove = function () {
    try { fs.unlinkSync(this.fsName); return true; } catch (e) { return false; }
};

function MockFolder(p) {
    this.fsName = String(p || "").replace(/\//g, path.sep);
    this._slash = String(p || "").replace(/\\/g, "/");
}
Object.defineProperty(MockFolder.prototype, "exists", { get: function () { return true; } });
MockFolder.prototype.create = function () {
    try { fs.mkdirSync(this.fsName, { recursive: true }); return true; }
    catch (e) { return false; }
};

/*
 * Перечисление папки: сначала виртуальные файлы набора, затем настоящие.
 * Хост спрашивает состав аудиопапок один раз за проход вместо восьми
 * проверок .exists на каждый элемент, так что мок должен это уметь.
 */
MockFolder.prototype.getFiles = function () {
    var base = this._slash.replace(/\/+$/, "");
    var prefix = base.toLowerCase() + "/";
    var out = [], seen = {}, key, rest, i, names;
    for (key in virtualFiles) {
        if (!virtualFiles.hasOwnProperty(key)) continue;
        if (key.indexOf(prefix) !== 0) continue;
        rest = key.substring(prefix.length);
        if (!rest || rest.indexOf("/") !== -1) continue;
        if (seen[rest]) continue;
        seen[rest] = true;
        out.push(new MockFile(base + "/" + rest));
    }
    try { names = fs.readdirSync(this.fsName); } catch (e) { names = []; }
    for (i = 0; i < names.length; i++) {
        if (seen[String(names[i]).toLowerCase()]) continue;
        out.push(new MockFile(base + "/" + names[i]));
    }
    return out;
};

MockFolder.temp = new MockFolder(require("os").tmpdir());
MockFolder.desktop = new MockFolder("C:/Users/tester/Desktop");
MockFolder.myDocuments = new MockFolder("C:/Users/tester/Documents");
MockFolder.userData = new MockFolder("C:/Users/tester/AppData/Roaming");

/* ------------------------------------------------------------------ project */

function Project() {
    var self = this;
    this.items = [];
    this.rootFolder = new FolderItem("Root");
    this.rootFolder._project = this;
    this.file = null;
    this.renderQueue = { numItems: 0, item: function () { return null; } };
    /* В After Effects app.project.items — это ItemCollection, и
     * ensureFolderPath создаёт папки именно через неё. */
    this.items.addFolder = function (name) {
        return self.add(new FolderItem(name));
    };
}

Object.defineProperty(Project.prototype, "numItems", {
    get: function () { return this.items.length; }
});

Project.prototype.item = function (index) { return this.items[index - 1]; };

Project.prototype.add = function (item, parent) {
    item._project = this;
    item.parentFolder = parent || this.rootFolder;
    this.items.push(item);
    return item;
};

Project.prototype.setRenderQueue = function (comps) {
    var entries = comps.map(function (c) { return { comp: c }; });
    this.renderQueue = {
        numItems: entries.length,
        item: function (i) { return entries[i - 1]; }
    };
};

Project.prototype.importFile = function (options) {
    var p = options && options.file ? String(options.file._slash || options.file.fsName) : "";
    var slashName = p.replace(/^.*[\\\/]/, "");
    var baseName = slashName.replace(/\.[^.]+$/, "");
    if (options && (options.importAs === ImportAsType.COMP_CROPPED_LAYERS || options.importAs === ImportAsType.COMP)) {
        var comp = new CompItem(baseName);
        this.add(comp);
        var folderItem = new FolderItem(baseName + " Layers");
        this.add(folderItem);
        var layers = options._mockLayers || ["Head", "Body", "Arm"];
        var self = this;
        function addLayersToTarget(targetComp, layerList) {
            for (var i = 0; i < layerList.length; i++) {
                var layerDef = layerList[i];
                if (typeof layerDef === "object" && layerDef !== null && layerDef.subLayers) {
                    var subComp = new CompItem(layerDef.name || ("Group " + i));
                    self.add(subComp);
                    targetComp.addLayer(subComp, { name: subComp.name });
                    addLayersToTarget(subComp, layerDef.subLayers);
                } else {
                    var layerName, layerW, layerH;
                    if (typeof layerDef === "object" && layerDef !== null) {
                        layerName = layerDef.name || "Layer " + i;
                        layerW = layerDef.width || 200;
                        layerH = layerDef.height || 200;
                    } else {
                        layerName = String(layerDef);
                        layerW = 200;
                        layerH = 200;
                    }
                    var fItem = new FootageItem(layerName + "/" + slashName, p, {
                        width: layerW, height: layerH
                    });
                    fItem.parentFolder = folderItem;
                    self.add(fItem);
                    targetComp.addLayer(fItem, { name: layerName });
                }
            }
        }
        addLayersToTarget(comp, layers);
        return comp;
    }
    var fItem = new FootageItem(slashName, p);
    this.add(fItem);
    return fItem;
};

/* ------------------------------------------------------------- host loading */

function loadHost(projectPath) {
    var project = new Project();
    if (projectPath) project.file = new MockFile(projectPath);

    var sandbox = {
        app: {
            project: project,
            beginUndoGroup: function () {},
            endUndoGroup: function () {}
        },
        CompItem: CompItem,
        FootageItem: FootageItem,
        FolderItem: FolderItem,
        FileSource: FileSource,
        SolidSource: SolidSource,
        PlaceholderSource: PlaceholderSource,
        PropertyValueType: PropertyValueType,
        ImportAsType: ImportAsType,
        ImportOptions: ImportOptions,
        TextLayer: MockLayer,
        File: MockFile,
        Folder: MockFolder,
        console: console
    };
    sandbox.$ = { global: sandbox, evalFile: function () {} };
    sandbox.global = sandbox;
    vm.createContext(sandbox);

    var dir = path.join(__dirname, "..", "extension", "com.pard.defender", "host");
    ["PardDefenderCore.jsx", "PardDefenderPlan.jsx", "PardDefenderAudit.jsx",
        "PardDefenderApply.jsx", "PardDefenderLayers.jsx"].forEach(function (name) {
        var code = fs.readFileSync(path.join(dir, name), "utf8");
        vm.runInContext(code, sandbox, { filename: name });
    });

    return { host: sandbox.PardDefenderHost, project: project, sandbox: sandbox };
}

module.exports = {
    loadHost: loadHost,
    CompItem: CompItem,
    FootageItem: FootageItem,
    FolderItem: FolderItem,
    MockLayer: MockLayer,
    PropertyValueType: PropertyValueType,
    ImportAsType: ImportAsType,
    ImportOptions: ImportOptions,
    virtualFiles: virtualFiles,
    registerFile: function (p, size) {
        virtualFiles[String(p).replace(/\\/g, "/").toLowerCase()] = size || 1024;
    }
};
