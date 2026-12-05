import type { ColorPalette } from '../shared/webThemes';
import type { IReportWebhook } from '../shared/reportWebhooks';
import type { SliceSidecar } from './stats/slice/sliceTypes';
import type { IGithubSite, ISiteDetails, SiteRef } from '../shared/githubSites';

export type { IGithubSite, ISiteDetails, SiteRef };

export interface IRepoCollaborator { login: string; avatarUrl: string | null }
export interface IRepoInvite { id: number; login: string; avatarUrl: string | null; createdAt: string }
export interface ISiteInvite { id: number; owner: string; repo: string; fullName: string; inviter: string; createdAt: string; dismissed: boolean }
export interface ISiteJoinTarget { owner: string; repo: string; fullName: string; branch: string; pagesUrl: string; pagesSourcePath: string; madeDefault: boolean; sites: IGithubSite[] }

export interface IWebhook {
    id: string;
    name: string;
    /** Webhook destinations only. */
    url?: string;
    /** Absent means 'webhook', so stored destinations need no migration. */
    kind?: 'webhook' | 'bridge';
    /** Bridge destinations: decoded from the axb1 key at link time. */
    relayUrl?: string;
    token?: string;
    guildName?: string;
    channelName?: string;
    /**
     * N3: stable identity for re-link matching. Not secrets -- fine to
     * persist and display. Absent on entries persisted before this field
     * existed.
     */
    guildId?: string;
    channelId?: string;
}

// Discord embed stat toggle settings
export interface IEmbedStatSettings {
    // Summary sections
    showSquadSummary: boolean;
    showEnemySummary: boolean;
    showIncomingStats: boolean;
    showClassSummary: boolean;

    // Top 10 lists (default enabled)
    showDamage: boolean;
    showDownContribution: boolean;
    showHealing: boolean;
    showBarrier: boolean;
    showCleanses: boolean;
    showBoonStrips: boolean;
    showCC: boolean;
    showStability: boolean;

    // Top 10 lists (default disabled)
    showResurrects: boolean;
    showDistanceToTag: boolean;
    showKills: boolean;
    showDowns: boolean;
    showBreakbarDamage: boolean;
    showDamageTaken: boolean;
    showDeaths: boolean;
    showDodges: boolean;
    showDamageMitigation: boolean;
    showBlocks: boolean;
    showEvades: boolean;
    showInvulns: boolean;
    maxTopListRows: number;
    classDisplay: 'off' | 'short' | 'emoji';
    /** Attach a map slice showing where the fight happened. */
    includeMapSlice: boolean;
}

export interface IMvpWeights {
    offensiveDownContribution: number;
    offensiveDps: number;
    offensiveDamage: number;
    generalStrips: number;
    generalCc: number;
    generalDistanceToTag: number;
    generalParticipation: number;
    generalDodging: number;
    defensiveHealing: number;
    defensiveDownedHealing: number;
    defensiveCleanses: number;
    defensiveStability: number;
    defensiveRevives: number;
    defensiveDistanceToTag: number;
    defensiveParticipation: number;
    defensiveDodging: number;
}

type LegacyMvpWeights = {
    downContribution?: number;
    healing?: number;
    cleanses?: number;
    strips?: number;
    stability?: number;
    cc?: number;
    offensiveCc?: number;
    revives?: number;
    distanceToTag?: number;
    participation?: number;
    dodging?: number;
    dps?: number;
    damage?: number;
    offensiveStrips?: number;
};

export interface IStatsViewSettings {
    showTopStats: boolean;
    showMvp: boolean;
    roundCountStats: boolean;
    splitPlayersByClass: boolean;
    topStatsMode: 'total' | 'perSecond' | 'perMinute';
    topSkillDamageSource: 'total' | 'target';
    topSkillsMetric: 'damage' | 'downContribution';
    minParticipationPercent: number;
    boonBucketIntervalMs: number;
    stackingBoonBucketIntervalMs: number;
    interruptMode: 'ccOnly' | 'separate' | 'combined';
    enabledTopStats: string[];
    // How boons are scored in MVP weighting: 'average' (gen/sec), 'uptime' (%/avg stacks), or 'total' (total gen, "count").
    mvpBoonMetric: 'total' | 'average' | 'uptime';
    // No Ego mode: removes ranking/MVP framing everywhere; shows squad
    // average/deviation/needs-improvement outliers instead. Overrides
    // showTopStats/showMvp when true.
    noEgoMode: boolean;
}

export interface IDiscordEnemySplitSettings {
    image: boolean;
    embed: boolean;
    tiled: boolean;
}

export type WebUploadBuildStatus = 'idle' | 'checking' | 'building' | 'built' | 'errored' | 'unknown';

/**
 * State of the trailing "post to Discord" step. This step runs detached from the
 * upload itself (see the `upload-web-report` handler), so it has to be tracked
 * separately from `uploading` — the upload can be done while the post is pending.
 */
export type WebUploadPostStatus = 'idle' | 'pending' | 'done' | 'warn';

export interface IWebUploadState {
    uploading: boolean;
    postStatus: WebUploadPostStatus;
    message: string | null;
    stage: string | null;
    progress: number | null;
    detail: string | null;
    url: string | null;
    buildStatus: WebUploadBuildStatus;
    buildStatusRepo: string | null;
}

export interface IUploadRetryQueueEntry {
    filePath: string;
    error: string;
    statusCode?: number;
    category: 'network' | 'auth' | 'rate-limit' | 'file' | 'unknown';
    failedAt: string;
    attempts: number;
    state: 'failed' | 'retrying';
}

export interface IUploadRetryQueueState {
    failed: number;
    retrying: number;
    resolved: number;
    paused: boolean;
    pauseReason: string | null;
    pausedAt: string | null;
    entries: IUploadRetryQueueEntry[];
}

export type DisruptionMethod = 'count' | 'duration' | 'tiered';

export const DEFAULT_DISRUPTION_METHOD: DisruptionMethod = 'count';

// Default embed stat settings
export const DEFAULT_EMBED_STATS: IEmbedStatSettings = {
    showSquadSummary: true,
    showEnemySummary: true,
    showIncomingStats: true,
    showClassSummary: true,
    showDamage: true,
    showDownContribution: true,
    showHealing: true,
    showBarrier: true,
    showCleanses: true,
    showBoonStrips: true,
    showCC: true,
    showStability: true,
    // Default disabled - optional stats
    showResurrects: false,
    showDistanceToTag: false,
    showKills: false,
    showDowns: false,
    showBreakbarDamage: false,
    showDamageTaken: false,
    showDeaths: false,
    showDodges: false,
    showDamageMitigation: false,
    showBlocks: false,
    showEvades: false,
    showInvulns: false,
    maxTopListRows: 10,
    classDisplay: 'off',
    includeMapSlice: true,
};

export const DEFAULT_MVP_WEIGHTS: IMvpWeights = {
    offensiveDownContribution: 1,
    offensiveDps: 0.2,
    offensiveDamage: 0.2,
    generalStrips: 1,
    generalCc: 0.7,
    generalDistanceToTag: 0.7,
    generalParticipation: 0.7,
    generalDodging: 0.4,
    defensiveHealing: 1,
    defensiveDownedHealing: 0.7,
    defensiveCleanses: 1,
    defensiveStability: 1,
    defensiveRevives: 0.7,
    defensiveDistanceToTag: 0.7,
    defensiveParticipation: 0.7,
    defensiveDodging: 0.4
};

export interface IMvpWeightProfiles {
    general: Record<string, number>;
    offensive: Record<string, number>;
    defensive: Record<string, number>;
}

// Keep in sync with the catalog-derived value in stats/mvpWeightProfiles.ts
// (a unit test enforces this). Inlined as plain data so global.d.ts does not
// import the lucide-bearing catalog (which breaks the audit TS sandbox).
export const DEFAULT_MVP_WEIGHT_PROFILES: IMvpWeightProfiles = {
    offensive: { downContrib: 1, dps: 0.2, damage: 0.2 },
    general: { strips: 1, cc: 0.7, closestToTag: 0.7, participation: 0.7, dodges: 0.4 },
    defensive: { healing: 1, downedHealing: 0.7, cleanses: 1, stability: 1, revives: 0.7 },
};

export const normalizeMvpWeights = (weights: unknown): IMvpWeights => {
    const input = (weights && typeof weights === 'object') ? (weights as Partial<IMvpWeights> & LegacyMvpWeights) : {};
    const toNum = (value: unknown, fallback: number) => {
        const next = Number(value);
        return Number.isFinite(next) ? next : fallback;
    };
    return {
        offensiveDownContribution: toNum(input.offensiveDownContribution ?? input.downContribution, DEFAULT_MVP_WEIGHTS.offensiveDownContribution),
        offensiveDps: toNum(input.offensiveDps ?? input.dps, DEFAULT_MVP_WEIGHTS.offensiveDps),
        offensiveDamage: toNum(input.offensiveDamage ?? input.damage, DEFAULT_MVP_WEIGHTS.offensiveDamage),
        generalStrips: toNum(input.generalStrips ?? input.offensiveStrips ?? input.strips, DEFAULT_MVP_WEIGHTS.generalStrips),
        generalCc: toNum(input.generalCc ?? input.offensiveCc ?? input.cc, DEFAULT_MVP_WEIGHTS.generalCc),
        generalDistanceToTag: toNum(input.generalDistanceToTag ?? input.defensiveDistanceToTag ?? input.distanceToTag, DEFAULT_MVP_WEIGHTS.generalDistanceToTag),
        generalParticipation: toNum(input.generalParticipation ?? input.defensiveParticipation ?? input.participation, DEFAULT_MVP_WEIGHTS.generalParticipation),
        generalDodging: toNum(input.generalDodging ?? input.defensiveDodging ?? input.dodging, DEFAULT_MVP_WEIGHTS.generalDodging),
        defensiveHealing: toNum(input.defensiveHealing ?? input.healing, DEFAULT_MVP_WEIGHTS.defensiveHealing),
        defensiveDownedHealing: toNum(input.defensiveDownedHealing, DEFAULT_MVP_WEIGHTS.defensiveDownedHealing),
        defensiveCleanses: toNum(input.defensiveCleanses ?? input.cleanses, DEFAULT_MVP_WEIGHTS.defensiveCleanses),
        defensiveStability: toNum(input.defensiveStability ?? input.stability, DEFAULT_MVP_WEIGHTS.defensiveStability),
        defensiveRevives: toNum(input.defensiveRevives ?? input.revives, DEFAULT_MVP_WEIGHTS.defensiveRevives),
        defensiveDistanceToTag: toNum(input.defensiveDistanceToTag ?? input.generalDistanceToTag ?? input.distanceToTag, DEFAULT_MVP_WEIGHTS.defensiveDistanceToTag),
        defensiveParticipation: toNum(input.defensiveParticipation ?? input.generalParticipation ?? input.participation, DEFAULT_MVP_WEIGHTS.defensiveParticipation),
        defensiveDodging: toNum(input.defensiveDodging ?? input.generalDodging ?? input.dodging, DEFAULT_MVP_WEIGHTS.defensiveDodging)
    };
};

export const DEFAULT_STATS_VIEW_SETTINGS: IStatsViewSettings = {
    showTopStats: true,
    showMvp: true,
    roundCountStats: false,
    splitPlayersByClass: false,
    topStatsMode: 'total',
    topSkillDamageSource: 'target',
    topSkillsMetric: 'damage',
    minParticipationPercent: 0,
    boonBucketIntervalMs: 5000,
    stackingBoonBucketIntervalMs: 5000,
    interruptMode: 'separate',
    mvpBoonMetric: 'uptime',
    noEgoMode: false,
    // Keep in sync with DEFAULT_ENABLED_TOP_STATS in stats/topStatsCatalog.ts
    // (a unit test enforces this). Inlined as plain strings so this module does
    // not import the catalog, which pulls in lucide-react and breaks the
    // require-less TS sandbox used by the audit scripts.
    enabledTopStats: [
        'downContrib', 'healing', 'barrier', 'cleanses', 'strips',
        'stability', 'cc', 'interrupts', 'dodges', 'closestToTag',
    ],
};

export const DEFAULT_WEB_UPLOAD_STATE: IWebUploadState = {
    uploading: false,
    postStatus: 'idle',
    message: null,
    stage: null,
    progress: null,
    detail: null,
    url: null,
    buildStatus: 'idle',
    buildStatusRepo: null
};

export const DEFAULT_DISCORD_ENEMY_SPLIT_SETTINGS: IDiscordEnemySplitSettings = {
    image: false,
    embed: false,
    tiled: false
};

/* The axi design language is unconditional now, so there is no boolean for it.
   The theme is the one appearance choice beyond the accent: which of upstream's
   [data-axi-theme="<id>"] token overrides is on, or none of them. The set and the
   default live in src/shared/webThemes.ts next to the accents, because the settings
   UI, the applier and the report reader all have to clamp against the same list —
   import DEFAULT_AXI_THEME from there rather than re-spelling it here. */
export const DEFAULT_PARTICLES_ENABLED = true;

export interface CloudflareStatus {
    connected: boolean;
    accountId: string;
    accountName: string;
    bucketName: string;
    publicUrl: string;
    /** False in a build with no OAuth client baked in — the connect button cannot work. */
    clientConfigured: boolean;
}

export interface CloudflareAccountOption {
    id: string;
    name: string;
}

export type CloudflareConnectResult =
    | { success: true; status: CloudflareStatus; adoptedExisting?: boolean; needsAccountChoice?: undefined }
    | { success: true; needsAccountChoice: true; accounts: CloudflareAccountOption[]; status?: undefined }
    | { success: false; error: string; helpUrl?: string; cancelled?: boolean };

export interface IElectronAPI {
    selectDirectory: () => Promise<string | null>;
    startWatching: (path: string) => void;
    onLogDetected: (callback: (path: string) => void) => () => void;
    onUploadComplete: (callback: (data: any) => void) => () => void;
    onUploadPermalink: (callback: (data: { id: string; filePath: string; permalink: string }) => void) => () => void;
    onUploadStatus: (callback: (data: any) => void) => () => void;
    onMapSlicePaint: (callback: (value: { requestId: string; drawList: import('../shared/sliceGeometry').SliceDrawList }) => void) => () => void;
    sendMapSliceResult: (payload: { requestId: string; png: Uint8Array | null }) => void;
    resolveDroppedFilePath: (file: File) => string;
    setDiscordWebhook: (url: string) => void;
    windowControl: (action: 'minimize' | 'maximize' | 'close') => void;
    getSettings: () => Promise<{
        logDirectory: string | null;
        discordWebhookUrl: string | null;
        discordNotificationType: 'embed';
        discordEnemySplitSettings: IDiscordEnemySplitSettings;
        discordSplitEnemiesByTeam?: boolean;
        webhooks: IWebhook[];
        selectedWebhookId: string | null;
        enabledWebhookIds?: string[];
        dpsReportToken: string | null;
        /** Keep uploading logs to dps.report for a permalink. Off = share links only. */
        dpsReportEnabled: boolean;
        closeBehavior: 'minimize' | 'quit';
        embedStatSettings: IEmbedStatSettings;
        mvpWeights: IMvpWeights;
        mvpWeightProfiles?: IMvpWeightProfiles;
        statsViewSettings: IStatsViewSettings;
        disruptionMethod: DisruptionMethod;
        commanderThresholds?: Partial<import('../shared/commanderThresholds').CommanderThresholds>;
        colorPalette?: ColorPalette;
        axiTheme?: import('../shared/webThemes').AxiTheme;
        /* The boolean the theme setting was before there was more than one theme.
           Still on this shape because a store or an exported settings file written by
           an older build carries it and nothing else; read at the boundary, never
           written. See axiThemeFromLegacyGlass. */
        glass?: boolean;
        particlesEnabled?: boolean;
        autoUpdateSupported?: boolean;
        autoUpdateDisabledReason?: string | null;
        githubRepoOwner?: string | null;
        githubRepoName?: string | null;
        githubBranch?: string | null;
        githubPagesBaseUrl?: string | null;
        githubToken?: string | null;
        githubLogoPath?: string | null;
        /** Frozen at migration; read only by the one-time migration in main. */
        githubFavoriteRepos?: string[] | null;
        githubSites?: IGithubSite[];
        walkthroughSeen?: boolean;
        allowLocalJson?: boolean;
        r2AccountId?: string | null;
        r2AccessKeyId?: string | null;
        r2SecretAccessKey?: string | null;
        r2BucketName?: string | null;
        r2PublicUrl?: string | null;
        r2PreciseReplay?: boolean;
        r2HostingEnabled?: boolean;
        r2SliceEnabled?: boolean;
        r2ReplayUrls?: Record<string, string>;
        reportWebhooks?: IReportWebhook[];
        reportWebhookSelection?: string[];
        reportWebhookSeen?: string[];
    }>;
    clearDpsReportCache: () => Promise<{ success: boolean; clearedEntries?: number; error?: string }>;
    onClearDpsReportCacheProgress: (callback: (data: { stage?: string; message?: string; progress?: number; current?: number; total?: number }) => void) => () => void;
    manualUpload: (path: string) => void;
    manualUploadBatch: (paths: string[]) => void;
    getUploadRetryQueue: () => Promise<{ success: boolean; queue?: IUploadRetryQueueState; error?: string }>;
    retryFailedUploads: () => Promise<{ success: boolean; retried?: number; queue?: IUploadRetryQueueState; error?: string }>;
    resumeUploadRetries: () => Promise<{ success: boolean; queue?: IUploadRetryQueueState; error?: string }>;
    onUploadRetryQueueUpdated: (callback: (data: IUploadRetryQueueState) => void) => () => void;
    saveSettings: (settings: {
        logDirectory?: string | null;
        discordWebhookUrl?: string | null;
        discordNotificationType?: 'embed';
        discordEnemySplitSettings?: IDiscordEnemySplitSettings;
        discordSplitEnemiesByTeam?: boolean;
        webhooks?: IWebhook[];
        selectedWebhookId?: string | null;
        dpsReportToken?: string | null;
        dpsReportEnabled?: boolean;
        closeBehavior?: 'minimize' | 'quit';
        embedStatSettings?: IEmbedStatSettings;
        mvpWeights?: IMvpWeights;
        mvpWeightProfiles?: IMvpWeightProfiles;
        statsViewSettings?: IStatsViewSettings;
        disruptionMethod?: DisruptionMethod;
        commanderThresholds?: Partial<import('../shared/commanderThresholds').CommanderThresholds>;
        colorPalette?: ColorPalette;
        axiTheme?: import('../shared/webThemes').AxiTheme;
        /* The boolean the theme setting was before there was more than one theme.
           Still on this shape because a store or an exported settings file written by
           an older build carries it and nothing else; read at the boundary, never
           written. See axiThemeFromLegacyGlass. */
        glass?: boolean;
        particlesEnabled?: boolean;
        githubRepoOwner?: string | null;
        githubRepoName?: string | null;
        githubBranch?: string | null;
        githubPagesBaseUrl?: string | null;
        githubToken?: string | null;
        githubLogoPath?: string | null;
        /** Frozen at migration; read only by the one-time migration in main. */
        githubFavoriteRepos?: string[] | null;
        githubSites?: IGithubSite[];
        walkthroughSeen?: boolean;
        allowLocalJson?: boolean;
        r2AccountId?: string | null;
        r2AccessKeyId?: string | null;
        r2SecretAccessKey?: string | null;
        r2BucketName?: string | null;
        r2PublicUrl?: string | null;
        r2PreciseReplay?: boolean;
        r2HostingEnabled?: boolean;
        r2SliceEnabled?: boolean;
        reportWebhooks?: IReportWebhook[];
        reportWebhookSelection?: string[];
        reportWebhookSeen?: string[];
    }) => void;
    openExternal: (url: string) => Promise<{ success: boolean, error?: string }>;
    openMobilePreview: (url: string) => Promise<{ success: boolean, error?: string }>;
    fetchImageAsDataUrl: (url: string) => Promise<{ success: boolean; dataUrl?: string; error?: string }>;
    fetchR2Json: (url: string) => Promise<{ success: boolean; json?: any; error?: string }>;
    saveR2ReplayUrls: (entries: Record<string, string>) => Promise<{ success: boolean }>;
    onConsoleLog: (callback: (log: { type: 'info' | 'error', message: string, timestamp: string }) => void) => () => void;
    onConsoleLogHistory: (callback: (logs: Array<{ type: 'info' | 'error', message: string, timestamp: string }>) => void) => () => void;
    setConsoleLogForwarding: (enabled: boolean) => void;
    /** Details arrive as `detailsJson`; call `fetchLogDetailsFromMain` instead of this directly. */
    getLogDetails: (payload: { filePath: string }) => Promise<{ success: boolean; details?: any; detailsJson?: string; error?: string; terminal?: boolean }>;
    /** Re-parse the original `.zevtc` with axilog so the details regain Axilog data. */
    reparseLogAxilog: (payload: { filePath: string }) => Promise<{
        success: boolean;
        details?: any;
        reason?: 'axilog-unavailable' | 'source-missing' | 'unusable-details' | 'parse-failed';
        error?: string;
    }>;
    onDetailsPrewarm?: (callback: (data: any) => void) => (() => void);
    /** Hand main the slim log list to hold in memory for crash recovery.
     *  In-memory only — logs remain non-persistent across a quit. */
    rememberSessionLogs?: (snapshot: import('./app/crashRecovery').SlimLogRecord[]) => void;
    /** Claim the session left behind by a crashed renderer; null on a normal boot. */
    takeCrashRecovery?: () => Promise<{
        reason: string;
        exitCode: number;
        at: number;
        logs: unknown[];
    } | null>;
    // Auto Updater
    checkForUpdates: () => void;
    restartApp: () => void;
    onUpdateMessage: (callback: (message: string) => void) => () => void;
    onUpdateAvailable: (callback: (info: any) => void) => () => void;
    onUpdateNotAvailable: (callback: (info: any) => void) => () => void;
    onUpdateError: (callback: (err: any) => void) => () => void;
    onDownloadProgress: (callback: (progress: any) => void) => () => void;
    onUpdateDownloaded: (callback: (info: any) => void) => () => void;
    getAppVersion: () => Promise<string>;
    getWhatsNew: () => Promise<{
        version: string;
        lastSeenVersion: string | null;
        releaseNotes: string | null;
    }>;
    setLastSeenVersion: (version: string) => Promise<void>;
    startGithubOAuth: () => Promise<{ success: boolean; error?: string; userCode?: string; verificationUri?: string }>;
    onGithubAuthComplete: (callback: (data: { success: boolean; token?: string; error?: string }) => void) => () => void;
    getGithubRepos: () => Promise<{ success: boolean; repos?: Array<{ full_name: string; name: string; owner: string }>; error?: string }>;
    getGithubViewerLogin: () => Promise<{ success: boolean; login?: string; error?: string }>;
    getRepoPublishers: (payload?: { owner?: string; repo?: string }) => Promise<{ success: boolean; canAdmin?: boolean; ownerType?: 'User' | 'Organization' | null; collaborators?: IRepoCollaborator[]; invites?: IRepoInvite[]; error?: string }>;
    addRepoPublisher: (payload: { owner?: string; repo?: string; username: string }) => Promise<{ success: boolean; status?: 'invited' | 'already-has-access'; error?: string; helpUrl?: string }>;
    removeRepoPublisher: (payload: { owner?: string; repo?: string; username: string }) => Promise<{ success: boolean; error?: string }>;
    cancelRepoInvite: (payload: { owner?: string; repo?: string; invitationId: number }) => Promise<{ success: boolean; error?: string }>;
    getPendingSiteInvites: (payload?: { force?: boolean }) => Promise<{ success: boolean; invites?: ISiteInvite[]; error?: string }>;
    /** `code: 'invalid'` = the invite expired or was revoked; drop it from any list. */
    acceptSiteInvite: (payload: { invitationId: number; owner?: string; repo?: string }) => Promise<{ success: boolean; target?: ISiteJoinTarget; error?: string; code?: 'invalid' }>;
    dismissSiteInvite: (payload: { invitationId: number }) => Promise<{ success: boolean; error?: string }>;
    getGithubSites: () => Promise<{ success: boolean; sites: IGithubSite[]; defaultKey: string | null }>;
    addGithubSite: (payload: { owner: string; repo: string; addedVia: 'manual' | 'found' }) => Promise<{ success: boolean; sites: IGithubSite[]; error?: string }>;
    removeGithubSite: (payload: { owner: string; repo: string }) => Promise<{ success: boolean; sites: IGithubSite[]; error?: string }>;
    setDefaultGithubSite: (payload: { owner: string; repo: string }) => Promise<{ success: boolean; sites: IGithubSite[]; defaultKey?: string; pagesUrl?: string; error?: string }>;
    getGithubSiteDetails: (sites: SiteRef[]) => Promise<{ success: boolean; details?: Record<string, ISiteDetails>; error?: string }>;
    findGithubSites: () => Promise<{ success: boolean; found?: SiteRef[]; error?: string }>;
    getGithubOrgs: () => Promise<{ success: boolean; orgs?: Array<{ login: string }>; error?: string }>;
    getGithubReports: (payload?: { owner?: string; repo?: string; branch?: string }) => Promise<{ success: boolean; reports?: any[]; error?: string }>;
    deleteGithubReports: (payload: { ids: string[]; owner?: string; repo?: string; branch?: string }) => Promise<{ success: boolean; removed?: string[]; error?: string }>;
    getGithubReportDetail: (payload: { reportId: string; owner?: string; repo?: string; branch?: string }) => Promise<{ success: boolean; report?: any; error?: string }>;
    listLogFiles: (payload: { dir: string; allowJson?: boolean }) => Promise<{ success: boolean; files?: Array<{ path: string; name: string; relativePath: string; mtimeMs: number; size: number }>; error?: string }>;
    createGithubRepo: (params: { name: string; branch?: string; owner?: string }) => Promise<{ success: boolean; repo?: { full_name: string; owner: string; name: string; pagesUrl?: string }; error?: string }>;
    ensureGithubTemplate: () => Promise<{ success: boolean; updated?: boolean; skipped?: 'viewer-newer'; error?: string }>;
    selectGithubLogo: () => Promise<string | null>;
    applyGithubLogo: (payload?: { logoPath?: string }) => Promise<{ success: boolean; updated?: boolean; error?: string }>;
    uploadWebReport: (payload: { meta: any; statsJson: string; repoFullName?: string; repoOwner?: string; repoName?: string; reportWebhookIds?: string[]; sliceSidecarJson?: string; sliceSidecarMeta?: { frameCount: number; settingsHash?: string } }) => Promise<{ success: boolean; url?: string; replayDataUrl?: string | null; error?: string; errorDetail?: string }>;
    mockWebReport: (payload: { meta: any; stats: any }) => Promise<{ success: boolean; url?: string; error?: string }>;
    /** Dev-only: renders a Discord report card PNG and opens it locally. No-ops in packaged builds. */
    previewReportCard: (payload: { meta: any; stats: any; variant?: 'hybrid' | 'graphic' }) => Promise<{ success: boolean; filePath?: string; error?: string }>;
    getGithubPagesBuildStatus: (payload?: { repoFullName?: string; repoOwner?: string; repoName?: string }) => Promise<{ success: boolean; status?: string; updatedAt?: string; errorMessage?: string; error?: string }>;
    isR2Configured: () => Promise<{
        /** R2 will actually be used: credentials present *and* hosting enabled. */
        configured: boolean;
        /** Credentials present, regardless of either hosting toggle. */
        credentialsPresent?: boolean;
        replayEnabled?: boolean;
        sliceEnabled?: boolean;
        /** Credentials present *and* that artifact's toggle is on. */
        replayConfigured?: boolean;
        sliceConfigured?: boolean;
        mode?: 'manual' | 'oauth';
    }>;

    // Cloudflare OAuth ("Sign in with Cloudflare") — provisions R2 without hand-copied keys.
    getCloudflareStatus: () => Promise<CloudflareStatus>;
    startCloudflareOAuth: (payload?: { corsOrigin?: string }) => Promise<CloudflareConnectResult>;
    selectCloudflareAccount: (payload: { accountId: string; accountName?: string; corsOrigin?: string }) => Promise<CloudflareConnectResult>;
    cancelCloudflareOAuth: () => Promise<{ success: boolean }>;
    disconnectCloudflare: () => Promise<{ success: boolean; status?: CloudflareStatus }>;
    onWebUploadStatus: (callback: (data: { stage: string; message?: string; progress?: number; buildStatus?: WebUploadBuildStatus }) => void) => () => void;
    exportSettings: () => Promise<{ success: boolean; canceled?: boolean; error?: string }>;
    importSettings: () => Promise<{ success: boolean; canceled?: boolean; error?: string }>;
    selectSettingsFile: () => Promise<{ success: boolean; canceled?: boolean; error?: string; settings?: any; filePath?: string }>;

    onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;

    // Diagnostics
    reportRendererError: (payload: { source: string; message: string; stack?: string }) => void;
    bootMark?: (label: string) => void;
    onRequestRendererDiagnostics: (callback: () => void) => () => void;
    sendRendererDiagnostics: (payload: { heapUsed: number; heapTotal: number; heapLimit: number; logCount: number }) => void;

    // Parser (axilog; the Elite Insights backend was removed)
    getParserStatus: () => Promise<IParserStatus>;
    ackEliteInsightsRemovalNotice: () => void;
    getParserSettings: () => Promise<IParserSettings>;
    saveParserSettings: (settings: Partial<IParserSettings>) => void;
    onParserSettingsChanged: (callback: (settings: IParserSettings) => void) => () => void;
    onParseProgress: (callback: (data: { logId: string; message: string }) => void) => () => void;

    // AxiTools bridge — link a Discord channel paired via `/bridge pair`.
    linkBridgeChannel: (key: string) => Promise<
        | { ok: true; guildName: string; channelName: string; relayUrl: string; guildId: string; channelId: string }
        | { ok: false; error: string }
    >;
    onDiscordDestinationStatus: (callback: (payload: { webhookId: string | null; reason: string; message: string }) => void) => () => void;

    // Share links (bridge.axi.link) — create a short link for a parsed log, and
    // plan budget-driven retention for already-published reports.
    shareLog: (logId: string) => Promise<{ success: boolean; code?: string; url?: string; error?: string }>;
    sharePlanRetention: (payload: { entries: unknown[]; budgetBytes?: number; highWaterPct?: number }) =>
        Promise<{ success: boolean; actions: Array<{ id: string; from: string; to: string; reclaimed: number }> }>;
}

/** Payload of the `parser:get-status` IPC handler. */
export interface IParserStatus {
    /** Whether axilog's native binding actually loaded on this platform. */
    available: boolean;
    version: string | null;
    /**
     * Set once, on the first launch after the Elite Insights backend was
     * removed, when the removal changed something the user could notice.
     * Survives restarts until acknowledged.
     */
    eliteInsightsRemoval: IEliteInsightsRemoval | null;
}

export interface IEliteInsightsRemoval {
    /** The user had explicitly selected Elite Insights as their engine. */
    wasSelected: boolean;
    /** Bytes freed by deleting the install. */
    reclaimedBytes: number;
}

/** Mirrors `ParserSettings` in `src/main/parserSettings.ts`. */
export interface IParserSettings {
    parseCombatReplay: boolean;
    keepCombatReplayLocally: boolean;
    computeDamageModifiers: boolean;
    rawTimelineArrays: boolean;
}

type DetailsStatus = 'idle' | 'loading' | 'available' | 'loaded' | 'exhausted' | 'unavailable';

declare global {
    interface Window {
        electronAPI: IElectronAPI;
    }

    interface ILogData {
        id: string;
        permalink: string;
        /** Our own share link, e.g. https://bridge.axi.link/r/k3Xm9qR2. */
        shareUrl?: string;
        /** The 8-character share code backing `shareUrl`. */
        shareId?: string;
        filePath: string;
        status?: 'queued' | 'pending' | 'uploading' | 'retrying' | 'discord' | 'calculating' | 'parsing' | 'success' | 'error';
        error?: string;
        uploadTime?: number;
        encounterDuration?: string;
        fightName?: string;
        fightLabel?: string;
        /** Player rows on the squad's side (squad plus pugs), set by main. */
        playerCount?: number;
        detailsStatus: DetailsStatus;
        /** Why hydration gave up on this log, set alongside 'exhausted' /
         *  'unavailable'. Read by the coverage banner so it can name the cause
         *  instead of blaming the cache read for every gap. Cleared the moment
         *  the log hydrates. */
        detailsGap?: import('./stats/utils/axilogCoverage').AxilogGapCause;
        /** Set by crash recovery on logs whose details were in memory when the
         *  renderer died. Hydration may then take IndexedDB's copy as proof the
         *  details are back instead of re-fetching every log from main. Only
         *  restored logs qualify: a fresh import must not adopt an older parse. */
        restoredAfterCrash?: boolean;
        /** Where the details came from. Only 'axilog' carries the Axilog data
         *  the migrated stats readers need; the rest render those views empty.
         *  Absent on logs persisted before this field existed. */
        parseSource?: import('./stats/utils/axilogCoverage').ParseSource;
        splitEnemiesByTeam?: boolean;
        dashboardSummary?: {
            hasPlayers: boolean;
            hasTargets: boolean;
            squadCount: number;
            enemyCount: number;
            isWin: boolean | null;
            squadDeaths: number;
            enemyDeaths: number;
        };
        details?: {
            fightName: string;
            encounterDuration: string;
            success: boolean;
            players: IPlayer[];
            uploadTime: number;
            [key: string]: any;
        };
        replayDataUrl?: string | null;
        sectorOwners?: Record<number, import('../shared/wvwSectors').WvwOwner>;
        squadGuilds?: string[];
    }

    interface IPlayer {
        display_name: string;
        character_name: string;
        profession: string;
        group: number;
    }
}

declare module '*.md?raw' {
    const content: string;
    export default content;
}
