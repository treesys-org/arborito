import { useArcade } from '../hooks/useArcade.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { shouldShowMobileUI } from '../../../shared/ui/breakpoints.js';
import { buildArcadeReturnContext } from '../api/arcade-modal-nav.js';
import { loadArcadeGamesCatalog } from '../api/arcade-games-loader.js';
import {
    readArcadeCatalogSnapshot,
    writeArcadeCatalogSnapshot,
} from '../api/arcade-catalog-snapshot.js';
import { runArcadeAction } from '../api/modals/logic/arcade-actions/index.js';
import { hydrateArcadeGameMetrics } from '../api/arcade-local-storage.js';
import { refreshArcadeGameVotesFromNetwork } from '../api/arcade-vote-network.js';
import {
    getModuleStaticGameReadiness,
    resolveModuleStaticGameReadiness,
    lessonBodyHasPlayableQuiz,
} from '../../learning/api/quiz-status.js';
import {
    hasOfflineGameBundle,
    downloadAndCacheGame,
    removeOfflineGameBundle,
} from '../api/game-offline-cache.js';
import { canSaveArcadeOfflineCopy } from '../../learning/api/electron-bridge.js';
import { DockModalShell } from '../../../app/components/ModalShell.jsx';
import { DockHubPanelEmbed } from '../../../shared/ui/DockHubPanelEmbed.jsx';
import { useDockHubEmbedClose } from '../../../shared/ui/DockHubEmbedContext.jsx';
import { ModalHubHero } from '../../../app/components/ModalHero.jsx';
import { ChromeEmoji } from '../../../app/components/ChromeEmoji.jsx';
import { ArcadeGrid } from './ArcadeGrid.jsx';
import { ArcadeSetup } from './ArcadeSetup.jsx';
import { ArcadeGarden } from './ArcadeGarden.jsx';
import { ArcadeStorage } from './ArcadeStorage.jsx';
import { ArcadeAddGameSheet } from './ArcadeAddGameSheet.jsx';
import { localizedArcadeGameName } from '../api/arcade-game-display.js';
import { forgetOrphanCareMemory } from '../../garden-progress/api/care-reminders.js';

async function ensureTreeLoaded(node, loadNodeChildren, depth = 0) {
    if (depth > 4) return;
    if (node.type === 'branch' || node.type === 'root') {
        if (node.hasUnloadedChildren) await loadNodeChildren(node);
        if (node.children) {
            await Promise.all(node.children.map((c) => ensureTreeLoaded(c, loadNodeChildren, depth + 1)));
        }
    }
}

function resolveInitialTab(modal) {
    const tab = modal?.initialTab;
    if (tab === 'games' || tab === 'garden' || tab === 'storage') {
        return tab;
    }
    return 'games';
}

export function ModalArcade({ embed, dockEmbed = false, dockEmbedActive = false }) {
    const {
        ui,
        dismissModal,
        setModal,
        notify,
        confirm,
        showDialog,
        modal: appModal,
        data,
        lang,
        previewNode,
        selectedNode,
        activeSource,
        userStore,
        storage,
        arcadeActions,
    } = useArcade();

    const {
        loadNodeChildren,
        findNode,
        loadNodeContent,
        buyGardenShopItem,
        equipGardenShopItem,
        unequipGardenShopItem,
        setRankingOptIn,
    } = arcadeActions;
    const mobile = embed || dockEmbed ? true : shouldShowMobileUI();
    const modal = appModal;

    const [activeTab, setActiveTab] = useState(() => resolveInitialTab(modal));
    const [discoveredGames, setDiscoveredGames] = useState(() => readArcadeCatalogSnapshot());
    const [catalogError, setCatalogError] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isPreparingContext, setIsPreparingContext] = useState(false);
    const [selectedGame, setSelectedGame] = useState(null);
    const [selectedNodeId, setSelectedNodeId] = useState(null);
    const [aiMode, setAiMode] = useState('static');
    const [wateringTargetId, setWateringTargetId] = useState(null);
    const [filterText, setFilterText] = useState('');
    const [offlineCacheReady, setOfflineCacheReady] = useState({});
    const [offlineDownloading, setOfflineDownloading] = useState({});
    const [gameMetrics, setGameMetrics] = useState({});
    const [showAddGameSheet, setShowAddGameSheet] = useState(false);
    const [arcadeRevision, setArcadeRevision] = useState(0);
    const isPreparingRef = useRef(false);
    const actionCtxRef = useRef(null);

    const bumpArcade = useCallback(() => setArcadeRevision((n) => n + 1), []);

    actionCtxRef.current = {
        ui,
        bump: bumpArcade,
        setGameMetrics,
        setShowAddGameSheet,
    };

    const handleArcadeAction = useCallback(async (action, fields = {}) => {
        const ctx = actionCtxRef.current;
        if (!ctx) return;
        await runArcadeAction(ctx, action, fields);
    }, []);

    const close = useCallback(() => dismissModal(), []);

    const refreshOfflineCacheStatus = useCallback(async (games) => {
        const manualGames = userStore.state.installedGames || [];
        const allGames = [...games, ...manualGames];
        const next = {};
        await Promise.all(
            allGames.map(async (g) => {
                const id = g.id != null ? String(g.id) : '';
                if (!id) return;
                next[id] = await hasOfflineGameBundle(id);
            })
        );
        setOfflineCacheReady(next);
    }, []);

    const loadAllGames = useCallback(async () => {
        /* Keep jsDelivr commit pin across opens — clearing it forced a GitHub
         * round-trip before the first game could paint. Retry still refreshes. */
        setIsLoading(true);
        setCatalogError(null);
        try {
            const { games, catalogError: err } = await loadArcadeGamesCatalog(userStore, {
                onPartial: (partial) => {
                    setDiscoveredGames(partial);
                    writeArcadeCatalogSnapshot(partial);
                },
            });
            setDiscoveredGames(games);
            writeArcadeCatalogSnapshot(games);
            setCatalogError(err);
            await refreshOfflineCacheStatus(games);
        } finally {
            setIsLoading(false);
        }
    }, [refreshOfflineCacheStatus, userStore]);

    const retryCatalog = useCallback(async () => {
        const { clearJsdelivrCommitPinCache } = await import('../api/arcade-games-cdn.js');
        clearJsdelivrCommitPinCache();
        await loadAllGames();
    }, [loadAllGames]);

    useEffect(() => {
        void loadAllGames();
    }, [loadAllGames]);

    useEffect(() => {
        const manualGames = userStore.state.installedGames || [];
        const ids = [...discoveredGames, ...manualGames].map((g) => g.id).filter(Boolean);
        setGameMetrics(hydrateArcadeGameMetrics(ids));
        void refreshArcadeGameVotesFromNetwork(ids, setGameMetrics);
    }, [discoveredGames, userStore.state.installedGames, arcadeRevision]);

    useEffect(() => {
        if (selectedGame && isPreparingRef.current) return;
        const tab = resolveInitialTab(modal);
        setActiveTab(tab);
    }, [modal, selectedGame]);

    useEffect(() => {
        if (selectedGame) return;
        const m = modal;
        const preSelectedNodeId = m?.preSelectedNodeId || m?.moduleId || m?.nodeId || null;
        if (preSelectedNodeId && m?.initialTab !== 'garden') {
            const want = String(preSelectedNodeId);
            setWateringTargetId((prev) => {
                if (prev !== want) {
                    setActiveTab('games');
                    return want;
                }
                return prev;
            });
        }
    }, [modal, selectedGame]);

    const cancelLaunch = useCallback(() => {
        setSelectedGame(null);
        setSelectedNodeId(null);
        setWateringTargetId(null);
        setFilterText('');
        setAiMode('static');
        if (modal?.preSelectedGameId) {
            setModal({
                ...modal,
                type: 'arcade',
                preSelectedGameId: null,
                preSelectedNodeId: null,
            });
        }
    }, [modal, setModal]);

    const handleClose = useCallback(() => {
        if (selectedGame) cancelLaunch();
        else close();
    }, [selectedGame, cancelLaunch, close]);

    const dismissArcadeOrSheet = useCallback(() => {
        if (showAddGameSheet) {
            void handleArcadeAction('close-add-game-sheet');
            return;
        }
        handleClose();
    }, [showAddGameSheet, handleArcadeAction, handleClose]);

    useDockHubEmbedClose(dismissArcadeOrSheet, dockEmbedActive);

    const findGameById = useCallback(
        (gameId) => {
            const manualGames = userStore.state.installedGames || [];
            const allGames = [
                ...discoveredGames,
                ...manualGames.map((g) => ({ ...g, path: g.url })),
            ];
            return allGames.find((g) => String(g.id) === String(gameId)) || null;
        },
        [discoveredGames]
    );

    const prepareLaunch = useCallback(
        async (game, preSelectedNodeId = null) => {
            setSelectedGame(game);
            setIsPreparingContext(true);
            isPreparingRef.current = true;

            const root = data;
            if (root) await ensureTreeLoaded(root, loadNodeChildren);

            if (preSelectedNodeId) setSelectedNodeId(preSelectedNodeId);
            else {
                const current = previewNode || selectedNode || data;
                if (current) setSelectedNodeId(current.type === 'exam' ? current.parentId : current.id);
                else setSelectedNodeId(root ? root.id : null);
            }

            setIsPreparingContext(false);
            isPreparingRef.current = false;
        },
        []
    );

    useEffect(() => {
        const gameId = modal?.preSelectedGameId;
        if (!gameId || selectedGame || isLoading) return;
        const game = findGameById(gameId);
        if (!game) return;
        void prepareLaunch(game, modal?.preSelectedNodeId || null);
    }, [modal?.preSelectedGameId, modal?.preSelectedNodeId, selectedGame, isLoading, findGameById, prepareLaunch]);

    const handlePrepare = useCallback(
        (game, _index, _isManual) => {
            void prepareLaunch(game, wateringTargetId);
            setWateringTargetId(null);
        },
        [prepareLaunch, wateringTargetId]
    );

    const launchWateringSession = useCallback(
        (nodeId) => {
            const id = String(nodeId || '').trim();
            if (!id) return;
            const node = typeof findNode === 'function' ? findNode(id) : null;
            if (!node) {
                if (forgetOrphanCareMemory(userStore, id)) bumpArcade();
                return;
            }
            const body = node.content;
            if (body && String(body).trim() && !lessonBodyHasPlayableQuiz(body)) {
                if (forgetOrphanCareMemory(userStore, id)) bumpArcade();
                notify(
                    ui.arcadeStaticNoQuizWarn ||
                        'No complete questionnaires in this module. Finish a lesson questionnaire or switch to dynamic mode.'
                );
                return;
            }
            setWateringTargetId(id);
            setActiveTab('games');
        },
        [findNode, userStore, bumpArcade, notify, ui]
    );

    const launchGame = useCallback(async () => {
        if (!selectedGame || !selectedNodeId) return;
        const targetNode = findNode(selectedNodeId);
        if (!activeSource) return;
        if (!targetNode) {
            if (forgetOrphanCareMemory(userStore, selectedNodeId)) bumpArcade();
            return;
        }

        if (aiMode === 'static') {
            let readiness = getModuleStaticGameReadiness(targetNode);
            if (readiness && !readiness.staticReady && readiness.pendingLazy) {
                readiness = await resolveModuleStaticGameReadiness(targetNode, {
                    loadContent: loadNodeContent,
                    maxProbe: 24,
                });
            }
            if (readiness && !readiness.staticReady) {
                notify(
                    ui.arcadeStaticNoQuizWarn ||
                        'No complete questionnaires in this module. Finish a lesson questionnaire or switch to dynamic mode.'
                );
                return;
            }
        }

        const treeUrl = encodeURIComponent(activeSource.url);
        const modulePath = targetNode.apiPath || targetNode.contentPath || '';
        const encodedPath = encodeURIComponent(modulePath);

        let finalUrl = selectedGame.path;
        const separator = finalUrl.includes('?') ? '&' : '?';
        finalUrl += `${separator}source=${treeUrl}&lang=${lang}`;
        if (encodedPath) finalUrl += `&module=${encodedPath}`;
        finalUrl += `&moduleId=${selectedNodeId}`;

        setModal({
            type: 'game-player',
            url: finalUrl,
            title: localizedArcadeGameName(ui, selectedGame),
            moduleId: selectedNodeId,
            aiMode,
            gameEntryUrl: selectedGame.path,
            gameVersion: selectedGame.version || '',
            offlineGameId: String(selectedGame.id),
            playOffline: canSaveArcadeOfflineCopy() && userStore.isGameOffline(selectedGame.id),
            returnArcade: buildArcadeReturnContext({
                dockEmbed: dockEmbed || modal?.dockUi,
                activeTab,
            }),
        });
    }, [
        selectedGame,
        selectedNodeId,
        activeSource,
        findNode,
        loadNodeContent,
        aiMode,
        lang,
        notify,
        ui,
        setModal,
        userStore,
        dockEmbed,
        activeTab,
        modal?.dockUi,
        bumpArcade,
    ]);

    const toggleOffline = useCallback(
        async (gameId) => {
            if (!gameId || offlineDownloading[gameId]) return;
            if (!canSaveArcadeOfflineCopy()) return;
            const enabled = userStore.isGameOffline(gameId);

            if (enabled) {
                userStore.setGameOffline(gameId, false);
                try {
                    await removeOfflineGameBundle(gameId);
                } catch (e) {
                    console.warn('Failed to remove offline game bundle', e);
                }
                setOfflineCacheReady((prev) => ({ ...prev, [gameId]: false }));
                return;
            }

            if (localStorage.getItem('arborito-freeze-notice-seen') !== '1') {
                const ok = await showDialog({
                    type: 'confirm',
                    title: ui.arcadeOfflineFirstNoticeTitle || 'Save for offline play?',
                    body:
                        ui.arcadeOfflineFirstNotice ||
                        'Saves a copy on your device. While offline mode is on it will not update. Turn off to delete the copy.',
                    confirmText: ui.arcadeOfflineFirstNoticeConfirm || 'Save',
                    cancelText: ui.arcadeOfflineFirstNoticeCancel || ui.cancel || 'Cancel',
                });
                if (!ok) return;
                localStorage.setItem('arborito-freeze-notice-seen', '1');
            }

            const game = findGameById(gameId);
            if (!game?.path) {
                notify(ui.arcadeOfflineNoUrl || 'Could not resolve game URL.', true);
                return;
            }

            if (!offlineCacheReady[gameId]) {
                setOfflineDownloading((prev) => ({ ...prev, [gameId]: true }));
                try {
                    await downloadAndCacheGame(gameId, game.path, {
                        gameVersion: game.version || '',
                    });
                    setOfflineCacheReady((prev) => ({ ...prev, [gameId]: true }));
                } catch (e) {
                    console.error('Offline download failed', e);
                    notify(
                        e?.message || ui.arcadeOfflineDownloadFailed || 'Could not download offline copy.',
                        true
                    );
                    setOfflineDownloading((prev) => {
                        const next = { ...prev };
                        delete next[gameId];
                        return next;
                    });
                    return;
                }
                setOfflineDownloading((prev) => {
                    const next = { ...prev };
                    delete next[gameId];
                    return next;
                });
            }

            userStore.setGameOffline(gameId, true);
        },
        [offlineDownloading, offlineCacheReady, findGameById, ui]
    );

    const handleGardenClick = useCallback(
        (e) => {
            const buyBtn = e.target.closest('.js-garden-buy');
            if (buyBtn) {
                e.stopPropagation();
                const id = buyBtn.getAttribute('data-id');
                if (id) buyGardenShopItem(id);
                return;
            }
            const equipBtn = e.target.closest('.js-garden-equip');
            if (equipBtn) {
                e.stopPropagation();
                const id = equipBtn.getAttribute('data-id');
                if (id) equipGardenShopItem(id);
                return;
            }
            const unequipBtn = e.target.closest('.js-garden-unequip');
            if (unequipBtn) {
                e.stopPropagation();
                const slot = unequipBtn.getAttribute('data-slot');
                if (slot) unequipGardenShopItem(slot);
                return;
            }
            const rankingToggle = e.target.closest('.js-garden-ranking-toggle');
            if (rankingToggle) {
                e.stopPropagation();
                const on = rankingToggle.getAttribute('aria-pressed') !== 'true';
                setRankingOptIn(on);
                return;
            }
            const waterBtn = e.target.closest('.js-arcade-water-node');
            if (waterBtn) {
                e.stopPropagation();
                const nodeId = waterBtn.getAttribute('data-id');
                if (nodeId) launchWateringSession(nodeId);
            }
        },
        [launchWateringSession]
    );

    const tabs = (
        <div id="main-tabs" className="arborito-tab-strip" role="tablist" aria-label={ui.arcadeTitle || 'Arcade'}>
            <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'games'}
                className={`arborito-tab-strip__btn${activeTab === 'games' ? ' is-active' : ''}`}
                id="tab-games"
                onClick={() => setActiveTab('games')}
            >
                <ChromeEmoji emoji="🎮" size={16} />
                {ui.arcadeFeatured}
            </button>
            <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'garden'}
                className={`arborito-tab-strip__btn${activeTab === 'garden' ? ' is-active' : ''}`}
                id="tab-garden"
                onClick={() => setActiveTab('garden')}
            >
                <ChromeEmoji emoji="🍂" size={16} />
                {ui.arcadeTabCare}
            </button>
            <div className="arborito-tab-strip__divider" aria-hidden="true" />
            <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'storage'}
                className={`arborito-tab-strip__btn${activeTab === 'storage' ? ' is-active' : ''}`}
                id="tab-storage"
                onClick={() => setActiveTab('storage')}
            >
                <ChromeEmoji emoji="💾" size={16} />
                {ui.arcadeTabStorage}
            </button>
        </div>
    );

    let content;
    if (selectedGame) {
        content = (
            <ArcadeSetup
                ui={ui}
                isPreparingContext={isPreparingContext}
                selectedNodeId={selectedNodeId}
                aiMode={aiMode}
                filterText={filterText}
                onFilterChange={setFilterText}
                onSelectNode={setSelectedNodeId}
                onSetAiMode={setAiMode}
                onStartGame={launchGame}
            />
        );
    } else if (activeTab === 'games') {
        content = (
            <ArcadeGrid
                ui={ui}
                isLoading={isLoading}
                discoveredGames={discoveredGames}
                catalogError={catalogError}
                onRetryCatalog={() => void retryCatalog()}
                gameMetrics={gameMetrics}
                wateringTargetId={wateringTargetId}
                offlineCacheReady={offlineCacheReady}
                offlineDownloading={offlineDownloading}
                onCancelWatering={() => setWateringTargetId(null)}
                onPrepare={handlePrepare}
                onToggleOffline={(id) => void toggleOffline(id)}
                onRemoveGame={(id) => {
                    userStore.settings.removeGame(id);
                    bumpArcade();
                }}
                onAction={handleArcadeAction}
            />
        );
    } else if (activeTab === 'garden') {
        content = (
            <div onClick={handleGardenClick} onKeyDown={undefined} role="presentation">
                <ArcadeGarden ui={ui} />
            </div>
        );
    } else {
        content = (
            <ArcadeStorage
                ui={ui}
                onDeleteSave={async (id) => {
                    if (await confirm(ui.arcadeDeleteSaveConfirm || 'Delete save data for this game?')) {
                        storage.clearGameData(id);
                    }
                }}
                onDeleteAllSaves={async () => {
                    if (
                        await confirm(
                            ui.arcadeDeleteAllSavesConfirm || 'Delete ALL Arcade save data?'
                        )
                    ) {
                        storage.clearAll();
                    }
                }}
            />
        );
    }

    const hero = selectedGame ? (
        <ModalHubHero
            ui={ui}
            mobile={mobile}
            title={localizedArcadeGameName(ui, selectedGame)}
            subtitle={ui.arcadeSetup || 'Game Setup'}
            leadingIcon={selectedGame.icon || '🕹️'}
            tagClass="btn-close"
            onClose={dismissArcadeOrSheet}
        />
    ) : (
        <ModalHubHero
            ui={ui}
            mobile={mobile}
            title={ui.arcadeTitle}
            subtitle={ui.arcadeDesc}
            leadingIcon="🎮"
            tagClass="btn-close"
            onClose={dismissArcadeOrSheet}
        />
    );

    /* skipBodyWrap: setup keeps sticky Start CTA (overflow hidden). Lists need their own scroll host. */
    const modalContentClass = selectedGame
        ? 'flex flex-col min-h-0 flex-1 overflow-hidden'
        : 'flex flex-col min-h-0 flex-1 overflow-y-auto custom-scrollbar';

    const addGameOverlay = showAddGameSheet ? (
        <ArcadeAddGameSheet
            ui={ui}
            onCancel={() => handleArcadeAction('close-add-game-sheet')}
            onSubmit={(url) => handleArcadeAction('add-game', { url })}
        />
    ) : null;

    if (dockEmbed) {
        return (
            <DockHubPanelEmbed
                panelId="modal-arcade"
                hero={hero}
                toolbar={selectedGame ? undefined : tabs}
                overlay={addGameOverlay}
            >
                <div id="modal-content" className={modalContentClass}>
                    {content}
                </div>
            </DockHubPanelEmbed>
        );
    }

    return (
        <div data-arborito-panel="modal-arcade" data-embed={embed ? '1' : undefined}>
            <DockModalShell
                mobile={mobile}
                sizeTier="HUB"
                hero={hero}
                toolbar={selectedGame ? undefined : tabs}
                skipBodyWrap
                overlay={addGameOverlay}
                shellOpts={{ rootFlags: 'arborito-modal--arcade' }}
                onBackdropClick={dismissArcadeOrSheet}
            >
                <div id="modal-content" className={modalContentClass}>
                    {content}
                </div>
            </DockModalShell>
        </div>
    );
}
