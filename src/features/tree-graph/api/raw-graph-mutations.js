/**
 * Pure mutations on rawGraphData.languages[*] for Nostr / in-memory trees.
 * Node ids are shared across languages; structure is mirrored when possible.
 */

import { randomUUIDSafe } from '../../../shared/lib/secure-web-crypto.js';

/** @param {string|null|undefined} s */
function normalizePathKey(s) {
    if (s == null || s === '') return '';
    let x = String(s).trim();
    if (x.endsWith('/README.md')) x = x.slice(0, -'/README.md'.length);
    if (x.endsWith('.md')) {
        const i = x.lastIndexOf('/');
        x = i >= 0 ? x.slice(0, i) : '';
    }
    return x
        .replace(/\s*\/\s*/g, '/')
        .replace(/\/+/g, '/')
        .replace(/\/+$/, '')
        .toLowerCase();
}

/** Folder path for a folder-like node; for leaves, parent folder path (from sourcePath/path). */
function folderPathForNode(n) {
    const p = (n.sourcePath || '').trim();
    if (!p) return (n.path || '').trim();
    if (p.endsWith('/README.md')) return p.slice(0, -'/README.md'.length);
    if (p.endsWith('.md')) {
        const i = p.lastIndexOf('/');
        return i >= 0 ? p.slice(0, i) : '';
    }
    return p.replace(/\/+$/, '');
}

export function findNodeById(root, id) {
    if (!root || id == null || id === '') return null;
    const want = String(id);
    const nativeTail = (() => {
        const sep = want.indexOf('::');
        if (sep < 0) return want;
        const tail = want.slice(sep + 2);
        return tail === 'wrapper' ? '' : tail;
    })();
    const idMatches = (nodeId) => {
        const cur = String(nodeId || '');
        if (cur === want) return true;
        if (nativeTail && cur === nativeTail) return true;
        if (nativeTail && cur.endsWith(`::${nativeTail}`)) return true;
        /* Catalog id lookup while UI passed composed id, or the reverse. */
        if (!want.includes('::') && cur.includes('::') && cur.endsWith(`::${want}`)) return true;
        return false;
    };
    if (idMatches(root.id)) return root;
    if (root.children) {
        for (const c of root.children) {
            const f = findNodeById(c, id);
            if (f) return f;
        }
    }
    return null;
}

function findParentOf(root, childId) {
    if (!(root && root.children)) return null;
    for (let i = 0; i < root.children.length; i++) {
        const c = root.children[i];
        if (String(c.id) === String(childId)) return { parent: root, index: i, child: c };
        const sub = findParentOf(c, childId);
        if (sub) return sub;
    }
    return null;
}

function collectDescendantIds(node, out = new Set()) {
    if (!node) return out;
    out.add(String(node.id));
    if (node.children) node.children.forEach((child) => collectDescendantIds(child, out));
    return out;
}

function isUnderSubtree(root, subtreeRootId, nodeId) {
    const sub = findNodeById(root, subtreeRootId);
    if (!sub) return false;
    return collectDescendantIds(sub).has(String(nodeId));
}

function pathKeysForMatch(n) {
    const keys = new Set();
    if (n.path) keys.add(normalizePathKey(n.path));
    if (n.sourcePath) keys.add(normalizePathKey(n.sourcePath));
    const fp = folderPathForNode(n);
    if (fp) keys.add(normalizePathKey(fp));
    return keys;
}

/**
 * Find a node whose path/sourcePath/folder path matches a dock/filesystem path string.
 */
export function findNodeByPathHint(root, pathStr) {
    if (!pathStr || !root) return null;
    const want = normalizePathKey(pathStr);
    if (!want) return null;
    let found = null;
    const walk = (n) => {
        const keys = pathKeysForMatch(n);
        if (keys.has(want)) found = n;
        if (Array.isArray(n.children)) n.children.forEach(walk);
    };
    walk(root);
    return found;
}

function updatePathsFromRoot(root) {
    const walk = (n, parentPath) => {
        const path = parentPath ? `${parentPath} / ${n.name}` : n.name;
        n.path = path;
        if (n.children) n.children.forEach((ch) => walk(ch, path));
    };
    walk(root, '');
}

function curriculumRootPathsMatchNames(root) {
    const walk = (n, parentPath) => {
        if (!n || typeof n !== 'object') return true;
        const path = parentPath ? `${parentPath} / ${n.name}` : n.name;
        if (n.path !== path) return false;
        if (!Array.isArray(n.children)) return true;
        return n.children.every((ch) => walk(ch, path));
    };
    return walk(root, '');
}

/**
 * Rewrite `path` on every language root so breadcrumbs follow the current names.
 * @param {object|null|undefined} data
 * @returns {boolean} true when any path changed
 */
export function rewriteCurriculumGraphPaths(data) {
    if (!data || typeof data !== 'object' || !data.languages || typeof data.languages !== 'object') {
        return false;
    }
    let changed = false;
    for (const root of Object.values(data.languages)) {
        if (!root || typeof root !== 'object') continue;
        if (curriculumRootPathsMatchNames(root)) continue;
        updatePathsFromRoot(root);
        changed = true;
    }
    return changed;
}

/**
 * @param {object} raw - rawGraphData
 * @param {string} preferredLang
 * @param {string} folderPath - directoryPathForNewChild output
 */
export function findParentByFolderPath(raw, preferredLang, folderPath) {
    if (!(raw && raw.languages) || !folderPath) return null;
    const langData = raw.languages[preferredLang] || raw.languages[Object.keys(raw.languages)[0]];
    if (!langData) return null;
    return findNodeByPathHint(langData, folderPath);
}

/**
 * @returns {{ ok: boolean, newId?: string }}
 */
export function addChildToAllLanguages(raw, parentId, { name, type, leafMarkdown }) {
    if (!(raw && raw.languages) || !parentId || !name) return { ok: false };
    const newId = randomUUIDSafe();
    const isFolder = type === 'folder';
    const isExam = type === 'exam';
    const branchType = isFolder ? 'branch' : isExam ? 'exam' : 'leaf';
    const md = typeof leafMarkdown === 'string' && leafMarkdown.trim() ? leafMarkdown : `# ${name}\n\n`;

    const langKeys = Object.keys(raw.languages);
    const present = langKeys.filter((lang) => {
        const parent = findNodeById(raw.languages[lang], parentId);
        return parent && (parent.type === 'branch' || parent.type === 'root');
    });
    if (!present.length) {
        return { ok: false, missingLangs: langKeys };
    }

    let any = false;
    for (const lang of langKeys) {
        const root = raw.languages[lang];
        const parent = findNodeById(root, parentId);
        if (!parent || (parent.type !== 'branch' && parent.type !== 'root')) continue;
        if (!parent.children) parent.children = [];
        let basePath = parent.sourcePath || '';
        if (basePath.endsWith('/README.md')) basePath = basePath.slice(0, -'/README.md'.length);
        else if (basePath.endsWith('.md')) basePath = basePath.replace(/\/[^/]+$/, '');
        const sourcePath = basePath
            ? isFolder
                ? `${basePath}/${name}`
                : `${basePath}/${name}.md`
            : isFolder
              ? name
              : `${name}.md`;
        const node = {
            id: newId,
            parentId: parent.id,
            name,
            type: branchType,
            icon: isFolder ? '📁' : isExam ? '📝' : '📄',
            path: `${parent.path || parent.name} / ${name}`,
            sourcePath,
            order: '99',
            ...(isFolder ? { children: [] } : { content: md })
        };
        parent.children.push(node);
        updatePathsFromRoot(root);
        any = true;
    }
    return any ? { ok: true, newId } : { ok: false };
}

/**
 * @returns {boolean}
 */
export function removeNodeByIdAllLanguages(raw, nodeId) {
    if (!(raw && raw.languages) || !nodeId) return false;
    let any = false;
    for (const lang of Object.keys(raw.languages)) {
        const root = raw.languages[lang];
        const hit = findNodeById(root, nodeId);
        if ((hit && hit.type) === 'root') continue;
        if (removeNodeById(root, nodeId)) {
            updatePathsFromRoot(root);
            any = true;
        }
    }
    return any;
}

function removeNodeById(root, nodeId) {
    const res = findParentOf(root, nodeId);
    if (!res) return false;
    res.parent.children.splice(res.index, 1);
    return true;
}

/**
 * @returns {boolean}
 */
export function renameNodeByIdAllLanguages(raw, nodeId, newName) {
    if (!(raw && raw.languages) || !nodeId || !newName) return false;
    let any = false;
    for (const lang of Object.keys(raw.languages)) {
        const root = raw.languages[lang];
        const n = findNodeById(root, nodeId);
        if (!n || n.type === 'root') continue;
        n.name = newName;
        updatePathsFromRoot(root);
        any = true;
    }
    return any;
}

/**
 * Move nodeId to be child of newParentId (folder/root).
 * @param {object} raw
 * @param {string} nodeId
 * @param {string} newParentId
 * @param {{ beforeNodeId?: string|null, toIndex?: number|null }} [opts]
 * @returns {boolean}
 */
export function reparentNodeByIdAllLanguages(raw, nodeId, newParentId, opts = {}) {
    if (!(raw && raw.languages) || !nodeId || !newParentId) return false;
    if (String(nodeId) === String(newParentId)) return false;
    const beforeNodeId = opts?.beforeNodeId != null ? String(opts.beforeNodeId) : null;
    const toIndex = Number.isInteger(opts?.toIndex) ? opts.toIndex : null;

    const langKeys = Object.keys(raw.languages);
    const canMove = langKeys.filter((lang) => {
        const root = raw.languages[lang];
        const moving = findNodeById(root, nodeId);
        const newParent = findNodeById(root, newParentId);
        if (!moving || !newParent || moving.type === 'root') return false;
        if (newParent.type !== 'branch' && newParent.type !== 'root') return false;
        if (isUnderSubtree(root, nodeId, newParentId)) return false;
        return !!findParentOf(root, nodeId);
    });
    /* Partial bilingual trees: move where both endpoints exist (same rule as create). */
    if (!canMove.length) return false;

    let any = false;
    for (const lang of canMove) {
        const root = raw.languages[lang];
        const moving = findNodeById(root, nodeId);
        const newParent = findNodeById(root, newParentId);
        if (!moving || !newParent || moving.type === 'root') continue;
        if (newParent.type !== 'branch' && newParent.type !== 'root') continue;
        if (isUnderSubtree(root, nodeId, newParentId)) continue;

        const sameParent = String(moving.parentId) === String(newParentId);
        const lifted = findParentOf(root, nodeId);
        if (!lifted) continue;
        lifted.parent.children.splice(lifted.index, 1);

        moving.parentId = newParent.id;
        if (!newParent.children) newParent.children = [];
        let insertAt = newParent.children.length;
        if (beforeNodeId) {
            const bi = newParent.children.findIndex((c) => String(c?.id) === beforeNodeId);
            if (bi !== -1) insertAt = bi;
        } else if (toIndex != null) {
            insertAt = Math.max(0, Math.min(toIndex, newParent.children.length));
        } else if (sameParent) {
            /* Same folder without index → append (sibling reorder to end). */
            insertAt = newParent.children.length;
        }
        newParent.children.splice(insertAt, 0, moving);
        updatePathsFromRoot(root);
        any = true;
    }
    return any;
}
