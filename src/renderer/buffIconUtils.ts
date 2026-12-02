// Bundled GW2 boon/condition icons from `gw2-class-icons`, used in place of
// ArenaNet's render.guildwars2.com 32px PNGs. Like classIconUtils.ts they are
// imported as raw SVG text and encoded as base64 data URIs: that keeps them
// working in Electron, the web report, and the single-file share viewer (which
// emits no separate asset files), and the CSP already allows `img-src data:`.
const boonModules = import.meta.glob<string>(
    '../../node_modules/gw2-class-icons/boons/svg/*.svg',
    { eager: true, query: '?raw', import: 'default' }
);
const conditionModules = import.meta.glob<string>(
    '../../node_modules/gw2-class-icons/conditions/svg/*.svg',
    { eager: true, query: '?raw', import: 'default' }
);

const toDataUri = (svg: string) => `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;

const collect = (modules: Record<string, string>) => {
    const out: Record<string, string> = {};
    for (const [filePath, svg] of Object.entries(modules)) {
        out[filePath.split('/').pop()!.replace('.svg', '')] = toDataUri(svg);
    }
    return out;
};

const ICONS: Record<string, string> = { ...collect(boonModules), ...collect(conditionModules) };

// Standard GW2 buff id -> package icon name.
const ICON_NAME_BY_ID: Record<number, string> = {
    740: 'might', 725: 'fury', 1187: 'quickness', 30328: 'alacrity', 717: 'protection',
    718: 'regeneration', 726: 'vigor', 743: 'aegis', 1122: 'stability', 719: 'swiftness',
    26980: 'resistance', 873: 'resolution',
    736: 'bleeding', 737: 'burning', 861: 'confusion', 723: 'poison', 19426: 'torment',
    720: 'blind', 722: 'chilled', 721: 'crippled', 791: 'fear', 727: 'immobile',
    26766: 'slow', 27705: 'taunt', 738: 'vulnerability', 742: 'weakness'
};

// Lowercased buff/condition names (including the short forms used by the
// condition summaries) -> package icon name.
const ICON_NAME_BY_NAME: Record<string, string> = {
    might: 'might', fury: 'fury', quickness: 'quickness', alacrity: 'alacrity',
    protection: 'protection', regeneration: 'regeneration', vigor: 'vigor', aegis: 'aegis',
    stability: 'stability', swiftness: 'swiftness', resistance: 'resistance', resolution: 'resolution',
    bleeding: 'bleeding', bleed: 'bleeding', burning: 'burning', confusion: 'confusion',
    poison: 'poison', poisoned: 'poison', torment: 'torment', blind: 'blind', blinded: 'blind',
    chilled: 'chilled', chill: 'chilled', crippled: 'crippled', cripple: 'crippled',
    fear: 'fear', immobile: 'immobile', immobilize: 'immobile', immobilized: 'immobile',
    slow: 'slow', taunt: 'taunt', vulnerability: 'vulnerability', weakness: 'weakness'
};

const parseBuffId = (id: number | string | null | undefined): number | null => {
    if (id === null || id === undefined) return null;
    const n = typeof id === 'number' ? id : Number(String(id).replace(/^b/i, ''));
    return Number.isFinite(n) ? n : null;
};

/**
 * Returns the bundled icon for a boon/condition, matched by buff id first and
 * then by name; otherwise `fallback` (the report's own icon URL) is returned.
 */
export function resolveBuffIcon(
    ref: { id?: number | string | null; name?: string | null },
    fallback?: string | null
): string | undefined {
    const numericId = parseBuffId(ref.id);
    let key = numericId !== null ? ICON_NAME_BY_ID[numericId] : undefined;
    if (!key && ref.name) key = ICON_NAME_BY_NAME[ref.name.trim().toLowerCase()];
    return (key && ICONS[key]) || fallback || undefined;
}
