import { forwardRef, memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useParticleEffect, PRESETS } from './particles';
import { motion, AnimatePresence } from 'framer-motion';
import { EASE, DURATION } from './motion';
import { ChevronDown, ChevronUp, ExternalLink, Share2, Trash2 } from 'lucide-react';
import { DEFAULT_DISRUPTION_METHOD, DEFAULT_EMBED_STATS, DisruptionMethod, IEmbedStatSettings } from './global.d';
import { getProfessionAbbrev, getProfessionEmoji } from '../shared/professionUtils';
import { getProfessionIconPath } from './classIconUtils';
import { TIMESTAMP_MS_THRESHOLD } from '../shared/constants';
import { useLogDetails } from './cache/useLogDetails';
import { buildFightLabelV2, computeFightAvgPosition } from '../shared/mapUtils';
import { WVW_TEAM_COLOR_META } from '../shared/wvwTeams';
import { detailsHaveAxilogData } from './stats/utils/axilogCoverage';
import { shareIdentity } from '../shared/shareIdentity';
import { buildLogCardData } from './logCardData';

// Track which logs have already played their arrival/success animations (survives virtualization remounts)
const seenArrivalIds = new Set<string>();
const seenSuccessIds = new Set<string>();

// The squad/enemy summary tiles read a roomier pad than a tile's default; set
// through the knob .axi-panel--tile reads, since a padding utility loses to it.
const SUMMARY_TILE_STYLE = { '--axi-panel-pad': '14px 16px' } as CSSProperties;


interface ExpandableLogCardProps {
    log: any;
    isExpanded: boolean;
    onToggle: () => void;
    onCancel?: () => void;
    onRemove?: () => void;
    /**
     * Called once a share link has been minted for this log. The card never
     * mutates `log` itself — the parent owns log state and is what persists
     * the new url, so without this prop the button is inert by design.
     */
    onShared?: (patch: { shareUrl: string; shareId?: string }) => void;
    layoutEnabled?: boolean;
    motionEnabled?: boolean;
    particlesEnabled?: boolean;
    embedStatSettings?: IEmbedStatSettings;
    disruptionMethod?: DisruptionMethod;
    useClassIcons?: boolean;
}

const ExpandableLogCardBase = forwardRef<HTMLDivElement, ExpandableLogCardProps>(
    ({ log, isExpanded, onToggle, onCancel, onRemove, onShared, layoutEnabled = true, motionEnabled = true, particlesEnabled = true, embedStatSettings, disruptionMethod, useClassIcons }, ref) => {
    const { details: cachedDetails } = useLogDetails(
        isExpanded ? log.id : undefined
    );
    const details = cachedDetails || {};
    const shouldComputeDetails = isExpanded;
    const settings = embedStatSettings || DEFAULT_EMBED_STATS;
    const method = disruptionMethod || DEFAULT_DISRUPTION_METHOD;
    const splitEnemiesByTeam = Boolean((log as any)?.splitEnemiesByTeam);
    // Unit 11d: everything the card shows is shaped from the native report by
    // `buildLogCardData` (a pure function the oracle and corpus compare against
    // the pre-migration EI shaping, src/test/legacy/logCardDataEi.ts).
    const cardData = buildLogCardData(details, log, {
        method,
        showResurrects: Boolean(settings.showResurrects),
        compute: shouldComputeDetails,
    });
    const isQueued = log.status === 'queued';
    const isPending = log.status === 'pending';
    const isParsing = log.status === 'parsing';
    const isUploading = log.status === 'uploading';
    const isRetrying = log.status === 'retrying';
    const hasError = log.status === 'error';
    const isDiscord = log.status === 'discord';
    const ds = log.detailsStatus || 'idle';
    const detailsNotReady = ds !== 'available' && ds !== 'loaded';
    const detailsLoading = ds === 'loading';
    // Treat the post-upload "success but details still loading" window as calculating,
    // so the badge stays amber/animated until the log is actually usable.
    const isCalculating = log.status === 'calculating' || (log.status === 'success' && detailsLoading);
    // Headline total must be distinct people, not raw players[] entries (one
    // person can appear as several entries via relog/build swap/subgroup move).
    const playerCount = cardData.playerCount;
    const statusLabel = isQueued ? 'Queued'
        : isPending ? 'Pending'
            : isParsing ? 'Parsing log locally'
                : isUploading ? 'Parsing with dps.report'
                    : isRetrying ? 'Retrying upload'
                    : isCalculating ? 'Calculating statistics'
                        : isDiscord ? 'Preparing Discord preview'
                            : null;
    const statusKey = isQueued ? 'queued'
        : isPending ? 'pending'
            : isParsing ? 'parsing'
                : isUploading ? 'uploading'
                    : isRetrying ? 'retrying'
                        : isCalculating ? 'calculating'
                            : isDiscord ? 'discord'
                                : hasError ? 'error'
                                    : 'success';
    const isCancellable = Boolean(detailsNotReady && !isExpanded && onCancel && (isQueued || isPending || isParsing || isUploading || isRetrying));
    const canRemove = Boolean(onRemove && !isCancellable);
    const squadDisplayCount = cardData.squadCount;
    const nonSquadDisplayCount = cardData.nonSquadCount;
    const [relativeNow, setRelativeNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => {
            setRelativeNow(Date.now());
        }, 30000);
        return () => window.clearInterval(timer);
    }, []);

    // Particle effects
    const { emitterNode: arrivalEmitter, trigger: triggerArrival } = useParticleEffect();
    const { emitterNode: badgePuffEmitter, trigger: triggerBadgePuff } = useParticleEffect();
    const { emitterNode: snapEmitter, trigger: triggerSnap } = useParticleEffect();
    const { emitterNode: removalEmitter, trigger: triggerRemoval } = useParticleEffect();
    const { emitterNode: discordEmitter, trigger: triggerDiscord } = useParticleEffect();
    const [snapActive, setSnapActive] = useState(false);
    const [dissolving, setDissolving] = useState(false);

    const logIdentity = String(log.filePath || log.id || '');
    useEffect(() => {
        if (motionEnabled && particlesEnabled && logIdentity && !seenArrivalIds.has(logIdentity)) {
            seenArrivalIds.add(logIdentity);
            triggerArrival(PRESETS.logArrival);
        }
    }, [motionEnabled, particlesEnabled, logIdentity, triggerArrival]);

    const prevStatusRef = useRef(log.status);
    useEffect(() => {
        const statusChanged = log.status !== prevStatusRef.current;
        const prevStatus = prevStatusRef.current;
        prevStatusRef.current = log.status;

        if (!motionEnabled || !particlesEnabled || !logIdentity) return;

        // Fire upload snap when reaching success for the first time (handles both
        // live transitions and cards that mount already in success state)
        if (log.status === 'success' && !seenSuccessIds.has(logIdentity)) {
            seenSuccessIds.add(logIdentity);
            triggerSnap(PRESETS.uploadSuccess);
            setSnapActive(true);
            setTimeout(() => setSnapActive(false), PRESETS.uploadSuccess.duration + 100);
            if (statusChanged) triggerBadgePuff(PRESETS.statusBadgePuff);
        } else if (statusChanged) {
            triggerBadgePuff(PRESETS.statusBadgePuff);
            if (prevStatus === 'discord') {
                triggerDiscord(PRESETS.discordSent);
            }
        }
    }, [log.status, logIdentity, motionEnabled, particlesEnabled, triggerBadgePuff, triggerSnap, triggerDiscord]);
    const parseFilenameTimestampMs = (value: unknown) => {
        if (typeof value !== 'string' || value.trim().length === 0) return null;
        const withoutPath = value.split(/[\\\/]/).pop() || value;
        const stem = withoutPath.replace(/\.[^/.]+$/, '');

        // Formats handled:
        // YYYYMMDD-HHMMSS / YYYYMMDD_HHMMSS / YYYYMMDDHHMMSS
        // YYYY-MM-DD-HH-MM-SS / YYYY-MM-DD HH:MM:SS (and similar separators)
        const compactMatch = stem.match(/(?:^|[^\d])(20\d{2})(\d{2})(\d{2})[-_ ]?(\d{2})(\d{2})(\d{2})(?:[^\d]|$)/);
        const separatedMatch = compactMatch
            ? null
            : stem.match(/(?:^|[^\d])(20\d{2})[-_.\/ ](\d{2})[-_.\/ ](\d{2})[-_.\/ T](\d{2})[:._ -](\d{2})[:._ -](\d{2})(?:[^\d]|$)/);
        const parts = compactMatch
            ? compactMatch.slice(1, 7).map((p) => Number(p))
            : separatedMatch
                ? separatedMatch.slice(1, 7).map((p) => Number(p))
                : null;
        if (!parts) return null;
        const [year, month, day, hour, minute, second] = parts;
        if (
            !Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)
            || !Number.isFinite(hour) || !Number.isFinite(minute) || !Number.isFinite(second)
            || month < 1 || month > 12
            || day < 1 || day > 31
            || hour < 0 || hour > 23
            || minute < 0 || minute > 59
            || second < 0 || second > 59
        ) {
            return null;
        }
        const date = new Date(year, month - 1, day, hour, minute, second);
        const time = date.getTime();
        return Number.isFinite(time) ? time : null;
    };
    const resolveTimestampMs = () => {
        const raw = log.uploadTime || details.uploadTime;
        if (raw) {
            const value = Number(raw);
            if (Number.isFinite(value)) {
                return value > TIMESTAMP_MS_THRESHOLD ? value : value * 1000;
            }
        }
        return parseFilenameTimestampMs(log.filePath) || parseFilenameTimestampMs(log.fightName);
    };
    const formattedTime = () => {
        const ts = resolveTimestampMs();
        if (!ts) return 'Just now';
        const elapsedMs = Math.max(0, relativeNow - ts);
        const seconds = Math.floor(elapsedMs / 1000);
        if (seconds < 10) return 'Just now';
        if (seconds < 60) return `${seconds}s ago`;
        const minutes = Math.floor(seconds / 60);
        if (minutes === 1) return '1 minute ago';
        if (minutes < 60) return `${minutes} minutes ago`;
        const hours = Math.floor(minutes / 60);
        if (hours === 1) return '1 hour ago';
        if (hours < 24) return `${hours} hours ago`;
        const days = Math.floor(hours / 24);
        if (days === 1) return '1 day ago';
        if (days < 7) return `${days} days ago`;
        return new Date(ts).toLocaleDateString();
    };
    const formattedDateTime = () => {
        const ts = resolveTimestampMs();
        if (!ts) return 'Unknown time';
        return new Date(ts).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit'
        });
    };
    const borderlandLabel = () => {
        // Prefer pre-computed label from main process (includes nearest landmark).
        if (log.fightLabel) return log.fightLabel;
        // Fallback: the native encounter's zone, else the log record's.
        const zone = cardData.zone;
        if (zone) {
            return buildFightLabelV2({ zone, avgPosition: computeFightAvgPosition(details) });
        }
        return 'Unknown Borderland';
    };
    const cardTitle = `${formattedDateTime()} - ${borderlandLabel()}`;

    // Which link this card opens. `shareIdentity` prefers our own share link and
    // falls back to the dps.report permalink, so a log persisted before share
    // links existed keeps working untouched. The label follows the url rather
    // than being hardcoded — calling an AxiBridge link "dps.report" would name
    // the wrong site.
    const reportUrl = shareIdentity(log);
    const reportLinkLabel = log.shareUrl && reportUrl === log.shareUrl.trim()
        ? 'Open Fight Report'
        : 'Open dps.report Report';

    // Minting is otherwise ingest-only: the automatic pass in the main process
    // (`src/main/index.ts`) runs exactly once, on parse. Every log that predates
    // share links — and every log whose automatic mint failed that one time —
    // can only get a link from here, which is why this action exists for as long
    // as `shareUrl` is absent and disappears the moment one lands.
    const [isSharing, setIsSharing] = useState(false);
    const [shareError, setShareError] = useState<string | null>(null);
    // The main-process handler keys details off the log's file path, the same
    // identity `getBulkLogDetails` uses; `id` is the fallback the rest of this
    // component already treats as interchangeable with it.
    const shareTargetId = log.filePath || log.id || '';
    const canMintShareLink = Boolean(shareTargetId) && !(typeof log.shareUrl === 'string' && log.shareUrl.trim());

    const handleCreateShareLink = async () => {
        if (isSharing || !canMintShareLink) return;
        setIsSharing(true);
        setShareError(null);
        try {
            // `share-log` resolves `{ success: false, error }` for every failure
            // mode rather than rejecting, so the catch below is for a broken
            // bridge (no electronAPI), not for an ordinary failed share.
            const result = await window.electronAPI.shareLog(shareTargetId);
            if (result?.success && result.url) {
                onShared?.({ shareUrl: result.url, shareId: result.code });
            } else {
                setShareError(result?.error || 'Could not create a share link.');
            }
        } catch (err: any) {
            setShareError(err?.message || 'Could not create a share link.');
        } finally {
            setIsSharing(false);
        }
    };
    // Details only load once the card is expanded, so fall back to the ingestion
    // record while collapsed: a log from dps.report, the Elite Insights engine or
    // a JSON import definitionally has no Axilog data. A log with neither
    // details nor a recorded source (persisted before that field existed) makes
    // no claim rather than a wrong one.
    const lacksAxilogData = Object.keys(details).length > 0
        ? !detailsHaveAxilogData(details)
        : Boolean(log.parseSource) && log.parseSource !== 'axilog';
    const encounterDurationLabel = cardData.durationLabel;

    // --- Stats (shaped by buildLogCardData) ---
    const {
        totalDmgTaken, totalMiss, totalBlock, totalEvade, totalDodge,
        squadDps, squadDmg, squadDowns, squadDeaths,
        totalCCTaken, totalCCMissed, totalCCBlocked, totalStripsTaken, totalStripsMissed, totalStripsBlocked,
        enemyDowns, enemyDeaths, enemyCount, enemyDps,
    } = cardData.totals;
    const { squadClassCounts, enemyClassCounts, enemyTeamSummaryStats, enemyTeamClassSummaries } = cardData;

    const clampTopRows = (value: number) => Math.min(10, Math.max(1, Math.floor(value)));
    const maxTopRows = clampTopRows(settings.maxTopListRows ?? 5);
    const classDisplay = settings.classDisplay ?? 'off';
    const showClassIcons = classDisplay === 'emoji' && useClassIcons;
    const alwaysShowDetailedClassInfo = true;
    // Unified theme always uses the top dashboard layout; compact class names are not needed.
    const useCompactClassNamesInDetails = false;
    const getClassToken = (p: any) => {
        if (classDisplay === 'short') {
            return getProfessionAbbrev(p.profession || 'Unknown');
        }
        if (classDisplay === 'emoji') {
            return getProfessionEmoji(p.profession || 'Unknown');
        }
        return '';
    };

    const renderClassSummary = (title: string, counts: Array<{ profession: string; count: number }>, colorClass: string, compact?: boolean, fullHeight?: boolean, headerColorHex?: string) => {
        const isTile = Boolean(fullHeight);
        const isEnemy = title.toLowerCase().includes('enemy');
        const maxItems = isTile ? 20 : (isEnemy ? 30 : undefined);
        let limitedCounts = counts;
        if (maxItems && counts.length > maxItems) {
            const overflowStart = maxItems;
            const overflowTotal = counts.slice(overflowStart).reduce((sum, item) => sum + item.count, 0);
            limitedCounts = [
                ...counts.slice(0, maxItems),
                { profession: '+', count: overflowTotal, isSummary: true } as any
            ];
        }
        const maxRows = fullHeight ? 7 : 10;
        const maxColumns = !fullHeight && classColumnCount >= 3 ? 2 : Number.POSITIVE_INFINITY;
        if (Number.isFinite(maxColumns)) {
            const hardLimit = maxRows * Number(maxColumns);
            if (limitedCounts.length > hardLimit) {
                const overflowTotal = limitedCounts
                    .slice(hardLimit)
                    .reduce((sum, item: any) => sum + (item?.count || 0), 0);
                limitedCounts = [
                    ...limitedCounts.slice(0, hardLimit),
                    ...(overflowTotal > 0 ? [{ profession: '+', count: overflowTotal, isSummary: true } as any] : [])
                ];
            }
        }
        const columns: Array<Array<{ profession: string; count: number }>> = [];
        for (let i = 0; i < limitedCounts.length; i += maxRows) {
            columns.push(limitedCounts.slice(i, i + maxRows));
        }
        const forceShortLabels = compact && useCompactClassNamesInDetails && columns.length >= 3;
        const headerClass = compact
            ? `font-semibold ${colorClass} mb-2 uppercase tracking-wider text-[10px]`
            : `font-black ${colorClass} mb-3 uppercase tracking-widest ${fullHeight ? 'text-base' : 'text-xs'}`;
        return (
            <div className={`axi-panel axi-panel--tile ${fullHeight ? 'h-full' : ''}`}>
                <h5 className={`${headerClass} border-b axi-edge-rule pb-2`} style={headerColorHex ? { color: headerColorHex } : undefined}>{title}</h5>
                {limitedCounts.length > 0 ? (
                    <div className={`grid grid-flow-col auto-cols-fr gap-2 font-mono axi-ink-plain ${fullHeight ? 'text-base' : compact ? 'text-[11px]' : 'text-sm'}`}>
                        {columns.map((column, columnIndex) => (
                            <div key={`${title}-col-${columnIndex}`} className="space-y-2">
                                {column.map(({ profession, count, isSummary }: any) => {
                                    if (isSummary) {
                                        return (
                                            <div key={`${title}-summary`} className="flex items-center justify-between gap-2 axi-well axi-well--sm [--axi-well-pad:4px_8px]">
                                                <span className="axi-ink-dim min-w-0 flex-1 truncate">{`+ ${count}`}</span>
                                                <span />
                                            </div>
                                        );
                                    }
                                    const iconPath = getProfessionIconPath(profession);
                                    const label = getProfessionAbbrev(profession).toUpperCase();
                                    const displayName = profession || 'Unknown';
                                    const displayLabel = forceShortLabels
                                        ? label
                                        : (alwaysShowDetailedClassInfo ? displayName : label);
                                    const shouldShowIcon = (alwaysShowDetailedClassInfo || useClassIcons) && Boolean(iconPath);
                                    return (
                                        <div key={profession} className="flex items-center justify-between gap-2 axi-well axi-well--sm [--axi-well-pad:4px_8px]">
                                            <span className="flex items-center gap-1 axi-ink-plain min-w-0 flex-1" title={displayName}>
                                                {shouldShowIcon ? (
                                                    <img
                                                        src={iconPath ?? undefined}
                                                        alt={profession}
                                                        className={`shrink-0 ${fullHeight ? 'w-5 h-5 object-contain' : 'w-4 h-4 object-contain'}`}
                                                    />
                                                ) : (
                                                    <span className="uppercase axi-ink-dim truncate">{displayLabel}</span>
                                                )}
                                                {shouldShowIcon ? (
                                                    <span className={`${forceShortLabels || !alwaysShowDetailedClassInfo ? 'uppercase ' : ''}axi-ink-dim truncate`}>{displayLabel}</span>
                                                ) : null}
                                            </span>
                                            <span className="font-bold axi-ink-plain shrink-0">{count}</span>
                                        </div>
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="text-xs axi-ink-faint italic text-center py-2">No Data</div>
                )}
            </div>
        );
    };

    // Helper for rendering top lists
    const TopList = ({ title, fmtVal, fullHeight }: { title: string, fmtVal: (v: any) => string, fullHeight?: boolean }) => {
        const top = (cardData.topLists[title] ?? []).slice(0, maxTopRows);
        const valFn = (p: { value: number }) => p.value;
        const hasData = top.some(p => valFn(p) > 0);

        return (
            <div className={`axi-panel axi-panel--tile ${fullHeight ? 'h-full' : ''}`}>
                <h5 className={`font-semibold axi-ink-plain mb-2 border-b axi-edge-rule pb-1 uppercase tracking-tighter ${fullHeight ? 'text-sm' : 'text-[11px]'}`}>{title}</h5>
                {hasData ? (
                    <div className={`font-mono space-y-1 axi-ink-dim ${fullHeight ? 'text-base' : 'text-[10px]'}`}>
                        {top.map((p, i) => {
                            const val = valFn(p);
                            if (val <= 0) return null;
                            return (
                                <div key={`${p.account}-${i}`} className="flex justify-between gap-2 border-b axi-edge-rule last:border-0 pb-0.5">
                                    <span className="flex-1 min-w-0 flex items-center gap-2">
                                        <span className="axi-ink-faint w-5 shrink-0 text-right">{i + 1}</span>
                                        {getClassToken(p) && (
                                            <span className="axi-ink-dim w-10 shrink-0 text-center text-[10px] leading-none">
                                                {showClassIcons ? (
                                                    getProfessionIconPath(p.profession || 'Unknown') ? (
                                                        <img
                                                            src={getProfessionIconPath(p.profession || 'Unknown') as string}
                                                            alt={p.profession || 'Unknown'}
                                                            className="w-4 h-4 inline-block object-contain"
                                                        />
                                                    ) : (
                                                        getClassToken(p)
                                                    )
                                                ) : (
                                                    classDisplay === 'emoji' ? getClassToken(p) : `[${getClassToken(p)}]`
                                                )}
                                            </span>
                                        )}
                                        <span className="truncate">
                                            {p.name || p.account}
                                        </span>
                                    </span>
                                    <span className="text-right shrink-0 font-bold axi-ink-meta">{fmtVal(val)}</span>
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className="text-[10px] axi-ink-faint italic text-center py-2">No Data</div>
                )}
            </div>
        );
    };

    const topListItems = [
        {
            enabled: settings.showDamage,
            title: "Damage",
            fmtVal: (v: number) => v.toLocaleString()
        },
        {
            enabled: settings.showDownContribution,
            title: "Down Contribution",
            fmtVal: (v: number) => v.toLocaleString()
        },
        {
            enabled: settings.showHealing,
            title: "Healing",
            fmtVal: (v: number) => v.toLocaleString()
        },
        {
            enabled: settings.showBarrier,
            title: "Barrier",
            fmtVal: (v: number) => v.toLocaleString()
        },
        {
            enabled: settings.showCleanses,
            title: "Cleanses",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showBoonStrips,
            title: "Strips",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showCC,
            title: "CC",
            fmtVal: (v: number) => v.toLocaleString()
        },
        {
            enabled: settings.showStability,
            title: "Stability",
            fmtVal: (v: number) => v.toLocaleString()
        },
        {
            // hasData false means this log lacks the rotation/replay data the
            // derivation needs -- omit the column rather than render a
            // fabricated 0 for every player.
            enabled: settings.showResurrects && cardData.reviveHasData,
            title: "Revives",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showDistanceToTag,
            title: "Distance to Tag",
            fmtVal: (v: number) => v.toFixed(1)
        },
        {
            enabled: settings.showKills,
            title: "Kills",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showDowns,
            title: "Downs",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showBreakbarDamage,
            title: "Breakbar Damage",
            fmtVal: (v: number) => v.toLocaleString()
        },
        {
            enabled: settings.showDamageTaken,
            title: "Damage Taken",
            fmtVal: (v: number) => v.toLocaleString()
        },
        {
            enabled: settings.showDeaths,
            title: "Deaths",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showDodges,
            title: "Dodges",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showBlocks,
            title: "Blocks",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showEvades,
            title: "Evades",
            fmtVal: (v: number) => v.toString()
        },
        {
            enabled: settings.showInvulns,
            title: "Invulns",
            fmtVal: (v: number) => v.toString()
        }
    ];

    const visibleTopLists = topListItems.filter(item => item.enabled);
    const showClassSummary = settings.showClassSummary;
    const enemySummaryColumnCount = splitEnemiesByTeam && enemyTeamSummaryStats.length > 0
        ? enemyTeamSummaryStats.length
        : (settings.showEnemySummary ? 1 : 0);
    const summaryColumnCount = Math.max(1, (settings.showSquadSummary ? 1 : 0) + enemySummaryColumnCount);
    const enemyClassColumnCount = splitEnemiesByTeam && enemyTeamClassSummaries.length > 0
        ? enemyTeamClassSummaries.length
        : (settings.showEnemySummary ? 1 : 0);
    const classColumnCount = Math.max(1, (settings.showSquadSummary ? 1 : 0) + enemyClassColumnCount);

    const Container: any = motionEnabled ? motion.div : 'div';
    const motionProps = motionEnabled
        ? {
            initial: { opacity: 0, x: 16, scale: 0.97 },
            animate: dissolving
                ? { opacity: 0, height: 0, marginBottom: 0, transition: { duration: 0.8, ease: 'easeIn' } }
                : { opacity: 1, x: 0, scale: 1 },
            exit: { opacity: 0, x: 30, scale: 0.97, transition: { duration: DURATION.fast, ease: EASE.inExpo } },
            transition: { duration: DURATION.slow, ease: EASE.outExpo },
            layout: layoutEnabled && !dissolving
        }
        : {};

    return (
        <Container
            ref={ref}
            {...motionProps}
            className="axi-panel [--axi-panel-pad:0] transition-all mb-3 group matte-log-card"
            style={{ position: 'relative', overflow: 'visible' }}
        >
            {removalEmitter && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', zIndex: 10, overflow: 'visible' }}>
                    {removalEmitter}
                </div>
            )}
            <div style={{ position: 'relative', overflow: dissolving ? 'visible' : 'hidden' }}>
            {/* Collapsed View */}
            <div className={`p-4 flex items-center gap-4${snapActive ? ' particle-snap-active' : ''}`}>
                <div className="relative shrink-0">
                    <div
                        data-status={statusKey}
                        className={`recent-activity-status-badge w-10 h-10 axi-well axi-well--sm [--axi-well-pad:0] flex items-center justify-center transition-all ${isQueued ? 'axi-edge-rule axi-ink-dim animate-pulse' :
                        isPending ? 'axi-edge-rule axi-ink-dim animate-pulse' :
                            isParsing ? 'axi-edge-meta axi-ink-meta animate-pulse' :
                            isUploading ? 'axi-edge-meta axi-ink-meta animate-pulse' :
                            isRetrying ? 'axi-edge-meta axi-ink-meta animate-pulse' :
                                isCalculating ? 'axi-edge-warn axi-ink-warn animate-pulse' :
                                    isDiscord ? 'axi-edge-meta axi-ink-meta animate-pulse' :
                                        hasError ? 'axi-edge-danger axi-ink-danger' :
                                            'axi-edge-ok axi-ink-ok'
                        }`}
                    >
                        {badgePuffEmitter}
                        <span className="font-bold text-xs uppercase">
                            {isQueued ? 'QUE' : isPending ? 'PEN' : isParsing ? '...' : isUploading ? '...' : isRetrying ? 'RTY' : isCalculating ? 'CAL' : isDiscord ? 'DC' : hasError ? 'ERR' : 'LOG'}
                        </span>
                    </div>
                    <div style={{ position: 'absolute', top: '50%', right: 0, pointerEvents: 'none' }}>
                        {arrivalEmitter}
                        {snapEmitter}
                        {discordEmitter}
                    </div>
                </div>
                <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-start gap-3">
                        <h4 className="text-sm font-bold axi-ink-plain truncate">{cardTitle}</h4>
                        {lacksAxilogData && (
                            <span
                                className="axi-chip axi-chip--warn shrink-0"
                                title="Parsed without Axilog data — damage, positioning, boons and replay from this log are missing from the stats totals."
                            >
                                No Axilog data
                            </span>
                        )}
                        {encounterDurationLabel && (
                            <span className="text-xs font-mono font-semibold shrink-0 tabular-nums" style={{ color: 'var(--axi-accent)' }}>{encounterDurationLabel}</span>
                        )}
                    </div>
                    <div className="flex items-center gap-3 mt-1 text-xs axi-ink-faint">
                        <span>{statusLabel ? statusLabel : `${playerCount || '0'} Players${nonSquadDisplayCount > 0 ? ` (${squadDisplayCount} +${nonSquadDisplayCount})` : ''}`}</span>
                        <span>•</span>
                        <span>{formattedTime()}</span>
                    </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    {canRemove && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                if (motionEnabled && particlesEnabled) {
                                    setDissolving(true);
                                    triggerRemoval(PRESETS.logRemoval);
                                    setTimeout(() => onRemove?.(), 800);
                                } else {
                                    onRemove?.();
                                }
                            }}
                            className="axi-btn axi-btn--icon axi-edge-danger axi-ink-danger"
                            title="Remove log from recent activity"
                            aria-label="Remove log from recent activity"
                        >
                            <Trash2 className="w-3.5 h-3.5" />
                        </button>
                    )}
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            if (isCancellable) {
                                onCancel?.();
                                return;
                            }
                            onToggle();
                        }}
                        disabled={ds === 'loading' || (detailsNotReady && !isExpanded && !onCancel)}
                        className={`axi-btn axi-btn--xs flex items-center gap-1 ${isCancellable ? 'axi-ink-danger axi-edge-danger' : ''}`}
                    >
                        {isCancellable ? (
                            <><span>Cancel</span></>
                        ) : ds === 'loading' ? (
                            <><span>Loading…</span></>
                        ) : isExpanded ? (
                            <><ChevronUp className="w-3 h-3" /><span>Hide</span></>
                        ) : (
                            <><ChevronDown className="w-3 h-3" /><span>Details</span></>
                        )}
                    </button>
                </div>
            </div>

            {/* Expanded View */}
            <AnimatePresence>
                {isExpanded && (
                    <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: DURATION.slow, ease: EASE.outExpo }}
                        // Not `.axi-well`: a well is a free-standing recess with an edge
                        // all the way round and a radius. This is flush inside the card and
                        // cut from it by one line along the top. The language has no word
                        // for that band yet, so the fill and the cut stay in
                        // axi-design.css, where the reason is written down.
                        className="log-detail-drawer bg-[color:var(--axi-ground)] border-t border-t-[length:var(--axi-border-panel)] axi-edge-line" style={{ overflow: 'hidden' }}
                    >
                        <div className="p-4 space-y-4">
                            {(settings.showSquadSummary || settings.showEnemySummary) && (
                                <div
                                    className="grid gap-4 text-xs items-start"
                                    style={{ gridTemplateColumns: `repeat(${summaryColumnCount}, minmax(0, 1fr))` }}
                                >
                                    {settings.showSquadSummary && (
                                        <div className="axi-panel axi-panel--tile" style={SUMMARY_TILE_STYLE}>
                                            <h5 className="font-semibold axi-ink-ok mb-3 uppercase tracking-wider text-[10px]">Squad Summary</h5>
                                            <div className="font-mono axi-ink-dim space-y-1.5">
                                                <div className="flex justify-between"><span>Count:</span> <span>{squadDisplayCount} {nonSquadDisplayCount > 0 ? `(+${nonSquadDisplayCount})` : ''}</span></div>
                                                <div className="flex justify-between"><span>DMG:</span> <span>{squadDmg.toLocaleString()}</span></div>
                                                <div className="flex justify-between"><span>DPS:</span> <span>{Math.round(squadDps).toLocaleString()}</span></div>
                                                <div className="flex justify-between"><span>Downs:</span> <span>{squadDowns}</span></div>
                                                <div className="flex justify-between"><span>Deaths:</span> <span>{squadDeaths}</span></div>
                                            </div>
                                        </div>
                                    )}
                                    {settings.showEnemySummary && (!splitEnemiesByTeam || enemyTeamSummaryStats.length === 0) && (
                                        <div className="axi-panel axi-panel--tile" style={SUMMARY_TILE_STYLE}>
                                            <h5 className="font-semibold axi-ink-danger mb-3 uppercase tracking-wider text-[10px]">Enemy Summary</h5>
                                            <div className="font-mono axi-ink-dim space-y-1.5">
                                                <div className="flex justify-between"><span>Count:</span> <span>{enemyCount}</span></div>
                                                <div className="flex justify-between"><span>DMG:</span> <span>{totalDmgTaken.toLocaleString()}</span></div>
                                                <div className="flex justify-between"><span>DPS:</span> <span>{enemyDps.toLocaleString()}</span></div>
                                                <div className="flex justify-between"><span>Downs:</span> <span>{enemyDowns}</span></div>
                                                <div className="flex justify-between"><span>Kills:</span> <span>{enemyDeaths}</span></div>
                                            </div>
                                        </div>
                                    )}
                                    {settings.showEnemySummary && splitEnemiesByTeam && enemyTeamSummaryStats.map((team) => (
                                        <div key={`expanded-team-summary-${team.teamId}`} className="axi-panel axi-panel--tile" style={SUMMARY_TILE_STYLE}>
                                            <h5 className="font-semibold mb-3 uppercase tracking-wider text-[10px]" style={{ color: WVW_TEAM_COLOR_META[team.color].hex }}>{`${WVW_TEAM_COLOR_META[team.color].label} team`}</h5>
                                            <div className="font-mono axi-ink-dim space-y-1.5">
                                                <div className="flex justify-between"><span>Count:</span> <span>{team.count}</span></div>
                                                <div className="flex justify-between"><span>DMG:</span> <span>{team.dmg.toLocaleString()}</span></div>
                                                <div className="flex justify-between"><span>DPS:</span> <span>{team.dps.toLocaleString()}</span></div>
                                                <div className="flex justify-between"><span>Downs:</span> <span>{team.downs}</span></div>
                                                <div className="flex justify-between"><span>Kills:</span> <span>{team.kills}</span></div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {(settings.showSquadSummary || settings.showEnemySummary) && showClassSummary && (
                                <div
                                    className="grid gap-3 text-xs items-start"
                                    style={{ gridTemplateColumns: `repeat(${classColumnCount}, minmax(0, 1fr))` }}
                                >
                                    {settings.showSquadSummary && (
                                        renderClassSummary('Squad Classes', squadClassCounts, 'axi-ink-ok', true)
                                    )}
                                    {settings.showEnemySummary && (!splitEnemiesByTeam || enemyTeamClassSummaries.length === 0) && (
                                        renderClassSummary('Enemy Classes', enemyClassCounts, 'axi-ink-danger', true)
                                    )}
                                    {settings.showEnemySummary && splitEnemiesByTeam && enemyTeamClassSummaries.map((team) => (
                                        <div key={`expanded-team-classes-${team.teamId}`}>
                                            {renderClassSummary(`${WVW_TEAM_COLOR_META[team.color].label} Classes`, team.classes, 'axi-ink-danger', true, undefined, WVW_TEAM_COLOR_META[team.color].hex)}
                                        </div>
                                    ))}
                                </div>
                            )}

                            {settings.showIncomingStats && (
                                // Three tiles across, with 9px headings: denser than the
                                // stacked ones above, so they state the tile pad. It is set
                                // once here rather than three times below because a custom
                                // property inherits, and the row is the thing that is dense.
                                <div
                                    className="grid grid-cols-3 gap-2"
                                    style={{ '--axi-panel-pad': '8px' } as React.CSSProperties}
                                >
                                    <div className="axi-panel axi-panel--tile">
                                        <h5 className="font-semibold axi-ink-meta mb-1 uppercase tracking-wider text-[9px]">Incoming Attack</h5>
                                        <div className="font-mono text-[10px] axi-ink-dim">
                                            <div className="flex justify-between axi-ink-faint"><span>Miss:</span> <span className="axi-ink-dim">{totalMiss}</span></div>
                                            <div className="flex justify-between axi-ink-faint"><span>Block:</span> <span className="axi-ink-dim">{totalBlock}</span></div>
                                            <div className="flex justify-between axi-ink-faint"><span>Total:</span> <span className="axi-ink-dim">{totalMiss + totalBlock + totalEvade + totalDodge}</span></div>
                                        </div>
                                    </div>
                                    <div className="axi-panel axi-panel--tile">
                                        <h5 className="font-semibold axi-ink-meta mb-1 uppercase tracking-wider text-[9px]">Incoming CC</h5>
                                        <div className="font-mono text-[10px] axi-ink-dim">
                                            <div className="flex justify-between axi-ink-faint"><span>Miss:</span> <span className="axi-ink-dim">{totalCCMissed}</span></div>
                                            <div className="flex justify-between axi-ink-faint"><span>Block:</span> <span className="axi-ink-dim">{totalCCBlocked}</span></div>
                                            <div className="flex justify-between axi-ink-faint"><span>Total:</span> <span className="axi-ink-dim">{totalCCTaken}</span></div>
                                        </div>
                                    </div>

                                    <div className="axi-panel axi-panel--tile">
                                        <h5 className="font-semibold axi-ink-warn mb-1 uppercase tracking-wider text-[9px]">Incoming Strips</h5>
                                        <div className="font-mono text-[10px] axi-ink-dim">
                                            <div className="flex justify-between axi-ink-faint"><span>Miss:</span> <span className="axi-ink-dim">{totalStripsMissed}</span></div>
                                            <div className="flex justify-between axi-ink-faint"><span>Block:</span> <span className="axi-ink-dim">{totalStripsBlocked}</span></div>
                                            <div className="flex justify-between axi-ink-faint"><span>Total:</span> <span className="axi-ink-dim">{totalStripsTaken}</span></div>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {visibleTopLists.length > 0 && (
                                <div className="grid grid-cols-2 gap-3">
                                    {visibleTopLists.map(item => (
                                        <TopList
                                            key={item.title}
                                            title={item.title}
                                            fmtVal={item.fmtVal}
                                        />
                                    ))}
                                </div>
                            )}

                            {canMintShareLink && (
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        void handleCreateShareLink();
                                    }}
                                    disabled={isSharing}
                                    className="axi-btn w-full justify-center active:scale-[0.98] disabled:axi-ink-faint"
                                >
                                    <Share2 className="w-4 h-4" />
                                    <span>{isSharing ? 'Creating Share Link...' : 'Create Share Link'}</span>
                                </button>
                            )}

                            {shareError && (
                                <p role="alert" className="text-xs text-center" style={{ color: 'var(--danger, #f87171)' }}>
                                    {shareError}
                                </p>
                            )}

                            <button
                                onClick={async (e) => {
                                    e.stopPropagation();
                                    if (!reportUrl) {
                                        console.warn('No report link available for this log');
                                        return;
                                    }
                                    try {
                                        const result = await window.electronAPI.openExternal(reportUrl);
                                        if (!result || !result.success) {
                                            console.error('Failed to open link via Electron:', result?.error || 'No result returned');
                                            window.open(reportUrl, '_blank');
                                        }
                                    } catch (err) {
                                        console.error('Error calling openExternal:', err);
                                        window.open(reportUrl, '_blank');
                                    }
                                }}
                                disabled={!reportUrl}
                                className={`axi-btn w-full justify-center active:scale-[0.98] ${!reportUrl
                                    ? 'axi-ink-faint cursor-not-allowed'
                                    : 'axi-btn--primary'
                                    }`}
                            >
                                <ExternalLink className="w-4 h-4" />
                                <span>{reportUrl ? reportLinkLabel : 'Link Pending...'}</span>
                            </button>
                        </div>
                    </motion.div>
                )
                }
            </AnimatePresence >
            </div>
        </Container >
    );
});

const areEqual = (prev: ExpandableLogCardProps, next: ExpandableLogCardProps) => {
    return prev.log === next.log
        && prev.isExpanded === next.isExpanded
        && prev.layoutEnabled === next.layoutEnabled
        && prev.motionEnabled === next.motionEnabled
        && prev.particlesEnabled === next.particlesEnabled
        && prev.embedStatSettings === next.embedStatSettings
        && prev.disruptionMethod === next.disruptionMethod
        && prev.useClassIcons === next.useClassIcons;
    // `onShared` is deliberately absent: the call sites pass an inline arrow, so
    // comparing it would make every list render a miss and undo this memo. The
    // closure it captures is only ever stale in lockstep with `log`, which is
    // compared above.
};

export const ExpandableLogCard = memo(ExpandableLogCardBase, areEqual);

ExpandableLogCard.displayName = 'ExpandableLogCard';
