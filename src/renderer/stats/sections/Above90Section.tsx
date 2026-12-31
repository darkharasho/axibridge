import { useMemo, useState } from 'react';
import { HeartPulse, ArrowUp, ArrowDown } from 'lucide-react';
import { SectionExpandButton } from '../ui/SectionExpandButton';
import { useStatsSharedContext } from '../StatsViewContext';
import { renderProfessionIcon } from '../ui/StatsViewShared';
import type { Above90Result } from '../computeAbove90';
import { expandedPaneProps } from './expandedPane';

type Props = { result: Above90Result };

type SortKey = 'account' | 'fightCount' | 'hitsAbove90' | 'hitShare' | 'damageAbove90' | 'damageShare' | 'uptime';
type SortDir = 'asc' | 'desc';

const SECTION_ID = 'above-90-health';

const COLUMNS: Array<{ key: SortKey; label: string; title: string }> = [
    { key: 'fightCount', label: '# Fights', title: 'Measured fights this player appeared in.' },
    { key: 'hitsAbove90', label: 'Hits', title: 'Hits landed while this player was above 90% health.' },
    { key: 'hitShare', label: '% of Hits', title: 'Share of all this player’s hits that landed while they were above 90% health.' },
    { key: 'damageAbove90', label: 'Damage', title: 'Damage dealt while this player was above 90% health.' },
    { key: 'damageShare', label: '% of Damage', title: 'Share of all this player’s own damage dealt while they were above 90% health.' },
    { key: 'uptime', label: 'Uptime', title: 'Share of time spent above 90% health, leaving out time downed, dead or disconnected.' },
];

const percent = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);

export const Above90Section = ({ result }: Props) => {
    const { formatWithCommas, expandedSection, expandedSectionClosing, openExpandedSection, closeExpandedSection } = useStatsSharedContext();
    const isExpanded = expandedSection === SECTION_ID;
    const [sortKey, setSortKey] = useState<SortKey>('damageAbove90');
    const [sortDir, setSortDir] = useState<SortDir>('desc');

    const { rows, measuredFightCount: measured, unmeasuredFightCount: unmeasured } = result;

    const sortedRows = useMemo(() => {
        const sign = sortDir === 'asc' ? 1 : -1;
        return [...rows].sort((a, b) => {
            const byName = a.account.localeCompare(b.account);
            if (sortKey === 'account') return sign * byName;
            const av = a[sortKey];
            const bv = b[sortKey];
            // Unknown values stay at the bottom in both directions.
            if (av === null || bv === null) return av === bv ? byName : av === null ? 1 : -1;
            return sign * (av - bv) || byName;
        });
    }, [rows, sortKey, sortDir]);

    const onSort = (key: SortKey) => {
        if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        else { setSortKey(key); setSortDir(key === 'account' ? 'asc' : 'desc'); }
    };

    const header = (key: SortKey, label: string, title?: string) => (
        <th key={key} scope="col" title={title} aria-sort={key !== sortKey ? undefined : sortDir === 'asc' ? 'ascending' : 'descending'}>
            <button type="button" className="axi-table__sort" onClick={() => onSort(key)}>
                {label} {key === sortKey && (sortDir === 'asc'
                    ? <ArrowUp className="w-3 h-3 inline-block" />
                    : <ArrowDown className="w-3 h-3 inline-block" />)}
            </button>
        </th>
    );

    return (
        <div {...expandedPaneProps(isExpanded, expandedSectionClosing)}>
            <div className="flex flex-wrap items-center gap-2 mb-3.5">
                <HeartPulse className="w-4 h-4 shrink-0" style={{ color: 'var(--axi-accent)' }} />
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.05em]" style={{ color: 'var(--axi-text)' }}>Above 90% Health</h3>
                <SectionExpandButton
                    expanded={isExpanded}
                    onToggle={() => (isExpanded ? closeExpandedSection() : openExpandedSection(SECTION_ID))}
                    section="Above 90% Health"
                />
            </div>

            {rows.length === 0 ? (
                <div className="axi-empty">
                    {unmeasured > 0
                        ? 'The loaded fights were parsed before this stat was added. Re-parse them to fill it in.'
                        : 'No hit data for the loaded fights.'}
                </div>
            ) : (
                <>
                    <div className={`axi-table__scroll rounded-[var(--axi-radius-sm)] ${sortedRows.length > 12 ? 'max-h-[30rem]' : ''}`}>
                        <table className="axi-table axi-table--sticky">
                            <thead>
                                <tr>
                                    {header('account', 'Player')}
                                    {COLUMNS.map((c) => header(c.key, c.label, c.title))}
                                </tr>
                            </thead>
                            <tbody>
                                {sortedRows.map((r) => (
                                    <tr key={r.account}>
                                        <td>
                                            <span className="axi-table__who">
                                                {renderProfessionIcon(r.profession, r.professionList, 'w-4 h-4 flex-shrink-0')}
                                                <span>{r.account}</span>
                                            </span>
                                        </td>
                                        <td className="axi-table__num">{r.fightCount}</td>
                                        <td className="axi-table__num" title={`${formatWithCommas(r.hitsAbove90, 0)} of ${formatWithCommas(r.hits, 0)} hits`}>{formatWithCommas(r.hitsAbove90, 0)}</td>
                                        <td className="axi-table__num">{percent(r.hitShare)}</td>
                                        <td className="axi-table__num" title={`${formatWithCommas(r.damageAbove90, 0)} of ${formatWithCommas(r.damage, 0)} damage`}>{formatWithCommas(r.damageAbove90, 0)}</td>
                                        <td className="axi-table__num">{percent(r.damageShare)}</td>
                                        <td className="axi-table__num">{percent(r.uptime)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <p className="mt-2.5 text-[10px] leading-relaxed" style={{ color: 'var(--axi-text-dim)' }}>
                        Based on the player’s own health, not the target’s. Pet and minion hits aren’t included.
                        {unmeasured > 0 && ` ${unmeasured} of ${measured + unmeasured} fights lack this data and are left out; re-parse them to include them.`}
                    </p>
                </>
            )}
        </div>
    );
};
