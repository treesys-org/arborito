import { useEffect, useState } from 'react';
import { useVersionUpdates } from '../hooks/useVersionUpdates.js';
import { shouldShowMobileUI } from '../../../shared/ui/breakpoints.js';
import { DockModalShell, ModalCenteredShell } from '../../../app/components/ModalShell.jsx';
import { ModalHubHero } from '../../../app/components/ModalHero.jsx';
import { CommunityBrandIcon } from '../../../shared/ui/CommunityBrandIcon.jsx';
import { isElectronDesktop, isCapacitorNative } from '../../learning/api/electron-bridge.js';
import { getReleaseDownloadPlatforms, GITHUB_RELEASES, fetchNewestGithubReleaseTag } from '../../../shared/lib/release-downloads.js';
import { PRODUCT_SCREENSHOT_FILES, productScreenshotSrc } from '../../../shared/lib/product-screenshots.js';
import { useShellModalLang } from '../../../app/hooks/useHookShell.js';
import { ModalBinaryFooter } from '../../../shared/ui/ModalBinaryFooter.jsx';

function DownloadScreenshotStrip({ lang }) {
    const files = PRODUCT_SCREENSHOT_FILES.slice(0, 4);
    if (!files.length) return null;
    return (
        <div className="arborito-download-shots" aria-hidden="true">
            {files.map((file) => (
                <div key={file} className="arborito-download-shots__item arborito-surface-tile">
                    <img src={productScreenshotSrc(file, lang)} alt="" loading="lazy" decoding="async" />
                </div>
            ))}
        </div>
    );
}

function DownloadAppCompare({ ui }) {
    if (isElectronDesktop() || isCapacitorNative()) return null;
    const webTitle = ui.downloadCompareWeb || 'Browser (now)';
    const appTitle = ui.downloadCompareApp || 'Installed app';
    const rows = [
        { web: true, app: true, label: ui.downloadCompareTrees || 'Same trees & progress' },
        { web: false, app: true, label: ui.downloadCompareSage || 'Private AI + read-aloud' },
        { web: false, app: true, label: ui.downloadCompareFreeze || ui.downloadCompareOffline || 'Freeze games & trees offline' },
    ];
    const caption = ui.downloadCompareCaption || 'Web vs app';

    return (
        <div className="arborito-download-compare arborito-surface-tile" role="table" aria-label={caption}>
            <div className="arborito-download-compare__head" role="row">
                <span role="columnheader" />
                <span role="columnheader" className="arborito-download-compare__col">{webTitle}</span>
                <span role="columnheader" className="arborito-download-compare__col arborito-download-compare__col--app">{appTitle}</span>
            </div>
            <table className="arborito-download-compare__table">
                <thead>
                    <tr>
                        <th scope="col" />
                        <th scope="col" className="arborito-download-compare__cell">{webTitle}</th>
                        <th scope="col" className="arborito-download-compare__cell arborito-download-compare__cell--app">{appTitle}</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.label}>
                            <th scope="row" className="arborito-download-compare__feature">{r.label}</th>
                            <td className="arborito-download-compare__cell">{r.web ? '✓' : '—'}</td>
                            <td className="arborito-download-compare__cell arborito-download-compare__cell--app">{r.app ? '✓' : '—'}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function DownloadAppPanel({ ui }) {
    const [publishedVersion, setPublishedVersion] = useState('');

    useEffect(() => {
        let cancelled = false;
        fetchNewestGithubReleaseTag()
            .then((tag) => {
                if (!cancelled && tag) setPublishedVersion(tag);
            })
            .catch(() => {
                /* Windows/Android stay on the releases page until a tag is known. */
            });
        return () => {
            cancelled = true;
        };
    }, []);
    const platforms = getReleaseDownloadPlatforms(publishedVersion || undefined).map((p) => {
        if (publishedVersion || p.id === 'linux') return p;
        return { ...p, url: GITHUB_RELEASES };
    });
    const title = ui.downloadVignetteTitle || ui.downloadAppChip || 'Get the app';
    const hint = ui.downloadVignetteHint || ui.downloadAppChipHint || '';
    const allLabel = ui.downloadVignetteAll || 'All releases';

    return (
        <div className="arborito-download-app-panel" role="region" aria-label={title}>
            {hint ? <p className="arborito-download-app-panel__hint">{hint}</p> : null}
            <div className="arborito-download-app-panel__grid">
                {platforms.map((p) => {
                    const label = ui[p.labelKey] || p.fallbackLabel;
                    const sub = ui[p.subKey] || p.fallbackSub;
                    return (
                        <a
                            key={p.id}
                            className="arborito-download-app-panel__platform arborito-surface-tile"
                            data-brand={p.brand}
                            href={p.url}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            title={`${label}, ${sub}`}
                            aria-label={`${label} (${sub})`}
                        >
                            <span className="arborito-download-app-panel__platform-ic" aria-hidden="true">
                                <CommunityBrandIcon brand={p.brand} size={22} />
                            </span>
                            <span className="arborito-download-app-panel__platform-txt">
                                <span className="arborito-download-app-panel__platform-label">{label}</span>
                                <span className="arborito-download-app-panel__platform-sub">{sub}</span>
                            </span>
                        </a>
                    );
                })}
            </div>
            <a className="arborito-download-app-panel__all" href={GITHUB_RELEASES} target="_blank" rel="noopener noreferrer nofollow">
                {allLabel} ↗
            </a>
        </div>
    );
}

export function ModalDownloadApp() {
    const version = useVersionUpdates();
    const { ui, dismissModal } = version;
    const { lang, modal } = useShellModalLang();

    const mobile = shouldShowMobileUI();
    const close = () => dismissModal();
    const fromOnboarding = !!(modal && typeof modal === 'object' && modal.fromOnboarding);

    const title = ui.downloadModalTitle || ui.downloadAppChip || 'Download Arborito';
    const badge = ui.downloadModalBadge || ui.downloadAppOptionalShort || '';
    const lead = isElectronDesktop()
        ? (ui.downloadModalLeadDesktop || ui.downloadModalLead || '')
        : (ui.downloadModalLead || '');

    const hero = (
        <ModalHubHero
            ui={ui}
            mobile={mobile}
            title={title}
            subtitle={badge || undefined}
            leadingIcon="🌳"
            tagClass="btn-close"
            showClose={!mobile}
            showBack={mobile}
            onClose={close}
            onBack={close}
        />
    );

    /* Same body chrome as Language — no nested shell / no double inset. */
    const body = (
        <div className="arborito-download-modal__body px-4 pb-6 pt-2 flex flex-col gap-2 flex-1 min-h-0 overflow-y-auto custom-scrollbar">
            {lead ? <p className="arborito-download-app-lead">{lead}</p> : null}
            <DownloadScreenshotStrip lang={lang || 'EN'} />
            <DownloadAppCompare ui={ui} />
            <p className="arborito-download-modal__platforms-label">{ui.downloadModalPlatformsLabel || 'Choose your platform'}</p>
            <DownloadAppPanel ui={ui} />
        </div>
    );

    const footer = (
        <ModalBinaryFooter
            hideCancel
            fullWidthConfirm
            confirmTone="slate"
            confirmLabel={fromOnboarding ? ui.navBack || ui.close || 'Back' : ui.close || 'Close'}
            onConfirm={close}
            footerVariant="blend"
        />
    );

    if (mobile) {
        return (
            <div data-arborito-panel="modal-download-app">
                <DockModalShell
                    mobile
                    layout={fromOnboarding ? 'dock' : 'dock-bottom'}
                    sizeTier="COMPACT"
                    onBackdropClick={close}
                    shellOpts={{
                        rootFlags: 'arborito-modal--download-app',
                        panelRadius: 'none',
                        scrim: 'translucent',
                    }}
                    panelClass="arborito-modal-dock-panel w-full max-h-full"
                    hero={hero}
                    footer={footer}
                >
                    {body}
                </DockModalShell>
            </div>
        );
    }

    return (
        <div data-arborito-panel="modal-download-app">
            <ModalCenteredShell
                mobile={false}
                layout="centered"
                sizeTier="COMPACT"
                hero={hero}
                footer={footer}
                panelRadius="2xl"
                shellOpts={{
                    rootFlags: 'arborito-modal--download-app',
                    enter: 'fade-fast',
                    scrim: 'translucent',
                }}
                onBackdropClick={close}
            >
                {body}
            </ModalCenteredShell>
        </div>
    );
}
