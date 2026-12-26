import { getArboritoStore as store } from '../../../core/store-singleton.js';
import { fileSystem } from '../../backup-export/api/filesystem.js';
import { parseNostrTreeUrl } from '../../nostr/api/nostr-refs.js';
import { branchIdFromBranchUrl } from '../../../shared/lib/branch-id.js';
import {
    exportBranch,
    exportComposedTree,
    exportNetworkSource,
} from '../../sources/api/modals/logic/sources-logic.js';

function branchName(branchId, fallback) {
    const entry = (store.userStore?.state?.branches || []).find((b) => String(b?.id) === String(branchId));
    return String(entry?.name || fallback || '').trim();
}

/** Active construction course as an export target, or null if nothing can be written. */
export function resolveConstructionExportTarget(activeSource) {
    if (fileSystem.isLocalComposedTree()) {
        const treeId = fileSystem.composedTreeId();
        if (!treeId) return null;
        const branchId = fileSystem.activeComposedBranchId();
        if (branchId && store.state?.constructionEditFocus === 'branch') {
            return {
                kind: 'branch',
                id: branchId,
                name: branchName(branchId, activeSource?.name),
            };
        }
        const tree = store.userStore?.getTree?.(treeId);
        return {
            kind: 'tree',
            id: treeId,
            name: String(tree?.name || activeSource?.name || '').trim(),
        };
    }

    const srcUrl = String(activeSource?.url || '');
    if (fileSystem.isLocalBranch() && srcUrl.startsWith('branch://')) {
        const id = branchIdFromBranchUrl(srcUrl);
        if (!id) return null;
        return {
            kind: 'branch',
            id,
            name: branchName(id, activeSource?.name),
        };
    }

    if (activeSource?.id && parseNostrTreeUrl(srcUrl)) {
        return {
            kind: 'network',
            id: String(activeSource.id),
            name: String(activeSource.name || '').trim(),
        };
    }

    return null;
}

export async function runConstructionExport(target, { lang = '*', scope = 'current' } = {}) {
    if (!target?.id) return;
    if (target.kind === 'tree') {
        await exportComposedTree(target.id, target.name, { lang, scope });
        return;
    }
    if (target.kind === 'network') {
        await exportNetworkSource(target.id, target.name, { lang, scope });
        return;
    }
    await exportBranch(target.id, target.name, { lang, scope });
}
