import { Fragment, useMemo, useState } from 'react';
import { SectionExpandButton } from '../ui/SectionExpandButton';
import { ChevronRight, Columns, Users } from 'lucide-react';
import { resolveBuffIcon } from '../../buffIconUtils';
import { Gw2BoonIcon } from '../../ui/Gw2BoonIcon';
import { ColumnFilterDropdown } from '../ui/ColumnFilterDropdown';
import { DenseStatsTable } from '../ui/DenseStatsTable';
import { SearchSelectDropdown, SearchSelectOption } from '../ui/SearchSelectDropdown';
import { PillToggleGroup } from '../ui/PillToggleGroup';
import { StatsTableLayout } from '../ui/StatsTableLayout';
import { StatsTableShell } from '../ui/StatsTableShell';
import { InlineIconLabel } from '../ui/StatsViewShared';
import { useMetricSectionState } from '../hooks/useMetricSectionState';
import { useStatsSharedContext } from '../StatsViewContext';
import { expandedPaneProps } from './expandedPane';
import { SortArrow } from '../ui/SortArrow';


const MAX_SOURCE_SKILLS = 8;
const OTHER_TITLE = 'Traits, relics and pulses that could not be matched to one cast. arcdps does not record which skill gave a boon, so it is estimated from cast timing.';

const pct = (ms: number, total: number) => (total > 0 ? (100 * ms) / total : 0);

/**
 * One player's applied boon split by skill. It's an estimate (axilog matches
 * applications to casts by timing), so the unmatched remainder is always
 * shown as its own row rather than left out of the percentages.
 */
const BoonSourcesPanel = ({ sources, boonName }: { sources: any; boonName: string }) => {
    const skills: Array<{ name: string; icon?: string; ms: number }> = sources.skills || [];
    const shown = skills.slice(0, MAX_SOURCE_SKILLS);
    const restMs = skills.slice(MAX_SOURCE_SKILLS).reduce((sum, s) => sum + s.ms, 0) + (sources.unnamedMs || 0);
    const total = Number(sources.totalMs) || 0;
    const line = (key: string, label: React.ReactNode, ms: number, muted = false, title?: string) => (
        <div key={key} className="flex items-center gap-2 text-[11px]" title={title}>
            <div className="flex items-center gap-1.5 min-w-0 w-48 shrink-0" style={{ color: muted ? 'var(--axi-text-dim)' : 'var(--axi-text)' }}>
                {label}
            </div>
            <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--axi-rule)' }}>
                <div
                    className="h-full rounded-full"
                    style={{ width: `${pct(ms, total)}%`, background: muted ? 'var(--axi-text-faint)' : 'var(--section-boon)' }}
                />
            </div>
            <span className="font-mono w-12 text-right" style={{ color: muted ? 'var(--axi-text-dim)' : 'var(--axi-text)' }}>
                {pct(ms, total).toFixed(1)}%
            </span>
        </div>
    );
    return (
        <div className="flex flex-col gap-1.5 py-2 pl-6 pr-2" data-testid="boon-sources-panel">
            <div className="text-[10px] uppercase tracking-widest" style={{ color: 'var(--axi-text-dim)' }} title={OTHER_TITLE}>
                {boonName} applied, by skill (estimate)
            </div>
            {shown.map((skill) => line(
                skill.name,
                <InlineIconLabel name={skill.name} iconUrl={skill.icon} iconClassName="h-3.5 w-3.5" />,
                skill.ms,
            ))}
            {restMs > 0 && line('rest', <span className="truncate">Other skills</span>, restMs)}
            {line('other', <span className="truncate">Other (traits, relics, unmatched)</span>, sources.otherMs || 0, true, OTHER_TITLE)}
        </div>
    );
};

type BoonOutputSectionProps = {
    activeBoonCategory: string;
    setActiveBoonCategory: (value: string) => void;
    activeBoonMetric: 'total' | 'average' | 'uptime';
    setActiveBoonMetric: (value: 'total' | 'average' | 'uptime') => void;
    activeBoonTab: string | null;
    setActiveBoonTab: (value: string | null) => void;
    activeBoonTable: any;
    boonSearch: string;
    setBoonSearch: (value: string) => void;
    formatBoonMetricDisplay: (...args: any[]) => string;
    getBoonMetricValue: (...args: any[]) => number;
};

export const BoonOutputSection = ({
    activeBoonCategory,
    setActiveBoonCategory,
    activeBoonMetric,
    setActiveBoonMetric,
    activeBoonTab,
    setActiveBoonTab,
    activeBoonTable,
    boonSearch,
    setBoonSearch,
    formatBoonMetricDisplay,
    getBoonMetricValue
}: BoonOutputSectionProps) => {
    const { stats, renderProfessionIcon, roundCountStats, expandedSection, expandedSectionClosing, openExpandedSection, closeExpandedSection, sidebarListClass } = useStatsSharedContext();
    const allBoonColumns = stats.boonTables || [];
    const boonMetrics = useMemo(
        () => allBoonColumns.map((boon: any) => ({ ...boon, label: boon.name })),
        [allBoonColumns]
    );
    const boonRows = useMemo(
        () => (stats.boonTables || []).flatMap((t: any) => t.rows || []).filter((r: any) => !!r.account),
        [stats.boonTables]
    );
    const {
        sortState, updateSort, ariaSort,
        denseSort, setDenseSort,
        selectedColumnIds: selectedBoonColumnIds, setSelectedColumnIds: setSelectedBoonColumnIds,
        selectedPlayers: selectedBoonPlayers, setSelectedPlayers: setSelectedBoonPlayers,
        filteredMetrics: filteredBoonTables,
        selectedMetrics: visibleBoonColumns,
        playerOptions: boonPlayerOptions,
        searchSelectedIds: boonSearchSelectedIds,
    } = useMetricSectionState({
        metrics: boonMetrics,
        rows: boonRows,
        search: boonSearch,
        renderProfessionIcon,
    });
    const isExpanded = expandedSection === 'boon-output';
    const [openSourcesKey, setOpenSourcesKey] = useState<string | null>(null);
    const hasSources = !!activeBoonTable?.rows?.some((row: any) => row.sources);
    // Outside Self, "uptime" is what this player alone gave each recipient on
    // average -- in a 40-man squad that is single digits for everyone, and
    // reading it as the squad's uptime is how it gets reported as a bug.
    const uptimeLabel = activeBoonCategory === 'selfBuffs' ? 'Uptime' : 'Uptime / Member';
    const uptimeTitle = activeBoonCategory === 'selfBuffs'
        ? 'Uptime this player gave themselves'
        : `Average uptime this player alone gave each ${activeBoonCategory === 'groupBuffs' ? 'subgroup' : 'squad'} member. Squad-wide uptime is in Boon Uptime.`;
    const boonColumnOptions = filteredBoonTables.map((boon: any) => ({
        id: boon.id,
        label: boon.name,
        icon: resolveBuffIcon(boon, boon.icon) ? <img src={resolveBuffIcon(boon, boon.icon)} alt="" className="h-4 w-4 object-contain" /> : undefined
    }));
    return (
    <div {...expandedPaneProps(expandedSection === 'boon-output', expandedSectionClosing)}>
        <div className="flex flex-wrap items-center gap-2 mb-3.5">
            <span className="flex shrink-0" style={{ color: 'var(--section-boon)' }}><Gw2BoonIcon className="w-4 h-4" /></span>
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.05em]" style={{ color: 'var(--axi-text)' }}>
                Boon Output
            </h3>
            <div className="ml-auto flex flex-wrap items-center gap-2 min-w-0">
                {!isExpanded && (
                    <PillToggleGroup
                        value={activeBoonCategory}
                        onChange={setActiveBoonCategory}
                        options={[
                            { value: 'selfBuffs', label: 'Self' },
                            { value: 'groupBuffs', label: 'Group' },
                            { value: 'squadBuffs', label: 'Squad' },
                            { value: 'totalBuffs', label: 'Total' }
                        ]}
                    />
                )}
                {!isExpanded && (
                    <PillToggleGroup
                        value={activeBoonMetric}
                        onChange={setActiveBoonMetric}
                        options={[
                            { value: 'total', label: 'Total Gen' },
                            { value: 'average', label: 'Gen/Sec' },
                            { value: 'uptime', label: 'Uptime' }
                        ]}
                    />
                )}
                <SectionExpandButton
                    expanded={expandedSection === 'boon-output'}
                    onToggle={() => (expandedSection === 'boon-output' ? closeExpandedSection() : openExpandedSection('boon-output'))}
                    section="Boon Output"
                />
            </div>
        </div>
        {stats.boonTables.length === 0 ? (
            <div className="axi-empty">No boon data available</div>
        ) : isExpanded ? (
            <div className="flex flex-col gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2 pb-3" style={{ borderBottom: '1px solid var(--axi-rule)' }}>
                        <SearchSelectDropdown
                            options={[
                                ...allBoonColumns.map((boon: any) => ({ id: boon.id, label: boon.name, type: 'column' as const })),
                                ...boonPlayerOptions.map((option) => ({
                                    id: option.id,
                                    label: option.label,
                                    type: 'player' as const,
                                    icon: option.icon,
                                })),
                            ]}
                            onSelect={(option: SearchSelectOption) => {
                                if (option.type === 'column') {
                                    setSelectedBoonColumnIds((prev) =>
                                        prev.includes(option.id) ? prev.filter((entry) => entry !== option.id) : [...prev, option.id]
                                    );
                                } else {
                                    setSelectedBoonPlayers((prev) =>
                                        prev.includes(option.id) ? prev.filter((entry) => entry !== option.id) : [...prev, option.id]
                                    );
                                }
                            }}
                            selectedIds={boonSearchSelectedIds}
                            className="w-full sm:w-64"
                        />
                        <ColumnFilterDropdown
                            options={boonColumnOptions}
                            selectedIds={selectedBoonColumnIds}
                            onToggle={(id) => {
                                setSelectedBoonColumnIds((prev) =>
                                    prev.includes(id) ? prev.filter((entry) => entry !== id) : [...prev, id]
                                );
                            }}
                            onClear={() => setSelectedBoonColumnIds([])}
                            buttonIcon={<Columns className="h-3.5 w-3.5" />}
                        />
                        <ColumnFilterDropdown
                            options={boonPlayerOptions}
                            selectedIds={selectedBoonPlayers}
                            onToggle={(id) => {
                                setSelectedBoonPlayers((prev) =>
                                    prev.includes(id) ? prev.filter((entry) => entry !== id) : [...prev, id]
                                );
                            }}
                            onClear={() => setSelectedBoonPlayers([])}
                            buttonLabel="Players"
                            buttonIcon={<Users className="h-3.5 w-3.5" />}
                        />
                        <div className="h-5 w-px" style={{ background: 'var(--axi-rule)' }} />
                        <PillToggleGroup
                            value={activeBoonCategory}
                            onChange={setActiveBoonCategory}
                            options={[
                                { value: 'selfBuffs', label: 'Self' },
                                { value: 'groupBuffs', label: 'Group' },
                                { value: 'squadBuffs', label: 'Squad' },
                                { value: 'totalBuffs', label: 'Total' }
                            ]}
                        />
                        <PillToggleGroup
                            value={activeBoonMetric}
                            onChange={setActiveBoonMetric}
                            options={[
                                { value: 'total', label: 'Total Gen' },
                                { value: 'average', label: 'Gen/Sec' },
                                { value: 'uptime', label: 'Uptime' }
                            ]}
                        />
                    </div>
                    {(selectedBoonColumnIds.length > 0 || selectedBoonPlayers.length > 0) && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={() => {
                                    setSelectedBoonColumnIds([]);
                                    setSelectedBoonPlayers([]);
                                }}
                                className="axi-btn axi-btn--xs"
                            >
                                Clear All
                            </button>
                            {selectedBoonColumnIds.map((id) => {
                                const label = allBoonColumns.find((boon: any) => boon.id === id)?.name || id;
                                return (
                                    <button
                                        key={id}
                                        type="button"
                                        onClick={() => setSelectedBoonColumnIds((prev) => prev.filter((entry) => entry !== id))}
                                        className="axi-chip axi-chip--accent axi-chip--action"
                                    >
                                        <span>{label}</span>
                                        <span>×</span>
                                    </button>
                                );
                            })}
                            {selectedBoonPlayers.map((id) => (
                                <button
                                    key={id}
                                    type="button"
                                    onClick={() => setSelectedBoonPlayers((prev) => prev.filter((entry) => entry !== id))}
                                    className="axi-chip axi-chip--accent axi-chip--action"
                                >
                                    <span>{id}</span>
                                    <span>×</span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
                <div className="overflow-hidden">
                    {allBoonColumns.length === 0 ? (
                        <div className="axi-empty">No boons match this filter</div>
                    ) : (
                        (() => {
                            const columnTables = visibleBoonColumns;
                            const resolvedSortColumnId = columnTables.find((item: any) => item.id === denseSort.columnId)?.id
                                || (activeBoonTab && columnTables.some((item: any) => item.id === activeBoonTab) ? activeBoonTab : undefined)
                                || columnTables[0]?.id
                                || '';
                            const tableRowMaps = new Map<string, Map<string, any>>();
                            const playerMap = new Map<string, any>();
                            columnTables.forEach((table: any) => {
                                const rowMap = new Map<string, any>();
                                table.rows.forEach((row: any) => {
                                    const key = row.account || row.name || row.id;
                                    if (!key) return;
                                    rowMap.set(key, row);
                                    if (!playerMap.has(key)) {
                                        playerMap.set(key, row);
                                    }
                                });
                                tableRowMaps.set(table.id, rowMap);
                            });
                            const rows = Array.from(playerMap.entries())
                                .filter(([key]) => selectedBoonPlayers.length === 0 || selectedBoonPlayers.includes(String(key)))
                                .map(([key, row]) => {
                                const values: Record<string, string> = {};
                                columnTables.forEach((table: any) => {
                                    const tableRow = tableRowMaps.get(table.id)?.get(key);
                                    values[table.id] = tableRow
                                        ? formatBoonMetricDisplay(tableRow, activeBoonCategory, table.stacking, activeBoonMetric, { roundCountStats })
                                        : '-';
                                });
                                return { key, row, values };
                            }).sort((a, b) => {
                                if (!resolvedSortColumnId) return String(a.key).localeCompare(String(b.key));
                                const table = columnTables.find((item: any) => item.id === resolvedSortColumnId);
                                const aRow = table ? tableRowMaps.get(table.id)?.get(a.key) : null;
                                const bRow = table ? tableRowMaps.get(table.id)?.get(b.key) : null;
                                const aVal = aRow ? getBoonMetricValue(aRow, activeBoonCategory, table?.stacking, activeBoonMetric) : 0;
                                const bVal = bRow ? getBoonMetricValue(bRow, activeBoonCategory, table?.stacking, activeBoonMetric) : 0;
                                const primary = denseSort.dir === 'desc' ? bVal - aVal : aVal - bVal;
                                return primary || String(a.key).localeCompare(String(b.key));
                            });
                            return (
                                <DenseStatsTable
                                    title="Boon Output - Dense View"
                                    subtitle={`${activeBoonCategory.replace('Buffs', '')} • ${activeBoonMetric === 'total' ? 'Total Gen' : activeBoonMetric === 'average' ? 'Gen/Sec' : uptimeLabel}`}
                                    sortColumnId={resolvedSortColumnId}
                                    sortDirection={denseSort.dir}
                                    onSortColumn={(columnId) => {
                                        setDenseSort((prev) => ({
                                            columnId,
                                            dir: prev.columnId === columnId ? (prev.dir === 'desc' ? 'asc' : 'desc') : 'desc'
                                        }));
                                    }}
                                    columns={columnTables.map((boon: any) => ({
                                        id: boon.id,
                                        label: <InlineIconLabel name={boon.name} iconUrl={resolveBuffIcon(boon, boon.icon)} iconClassName="h-4 w-4" />,
                                        align: 'right',
                                        minWidth: 90
                                    }))}
                                    rows={rows.map((entry, idx) => ({
                                        id: `${entry.key}-${idx}`,
                                        label: (
                                            <>
                                                <span className="font-mono" style={{ color: 'var(--axi-text-faint)' }}>{idx + 1}</span>
                                                {renderProfessionIcon(entry.row.profession, entry.row.professionList, 'w-4 h-4')}
                                                <span className="truncate">{entry.row.account || entry.row.name || entry.key}</span>
                                            </>
                                        ),
                                        values: entry.values
                                    }))}
                                />
                            );
                        })()
                    )}
                </div>
            </div>
        ) : (
            <>
            <StatsTableLayout
                expanded={expandedSection === 'boon-output'}
                sidebarClassName={`pr-3 flex flex-col overflow-y-auto ${expandedSection === 'boon-output' ? 'h-full flex-1 min-h-0' : ''}`}
                sidebarStyle={undefined}
                contentClassName={`overflow-hidden ${expandedSection === 'boon-output' ? 'flex flex-col min-h-0' : ''}`}
                contentStyle={undefined}
                sidebar={
                    <>
                        <div className="text-xs uppercase tracking-widest mb-2" style={{ color: 'var(--axi-text-dim)' }}>Boons</div>
                        <input
                            value={boonSearch}
                            onChange={(e) => setBoonSearch(e.target.value)}
                            placeholder="Search..."
                            className="axi-input mb-2"
                            style={{ '--axi-input-pad': '5px 8px', '--axi-input-size': '12px' } as React.CSSProperties}
                        />
                        <div className={`${sidebarListClass} ${expandedSection === 'boon-output' ? 'max-h-none flex-1 min-h-0' : ''}`}>
                            {filteredBoonTables.length === 0 ? (
                                <div className="axi-empty">No boons match this filter</div>
                            ) : (
                                filteredBoonTables.map((boon: any) => (
                                    <button
                                        key={boon.id}
                                        onClick={() => setActiveBoonTab(boon.id)}
                                        className="axi-rail__item"
                                        aria-current={activeBoonTab === boon.id ? 'location' : undefined}
                                    >
                                        <InlineIconLabel name={boon.name} iconUrl={resolveBuffIcon(boon, boon.icon)} iconClassName="h-3.5 w-3.5" />
                                    </button>
                                ))
                            )}
                        </div>
                    </>
                }
                content={
                    !activeBoonTable ? (
                        <div className="axi-empty">Select a boon to view details</div>
                    ) : (
                        <StatsTableShell
                            header={hasSources ? (
                                <div className="text-[11px] pb-1.5" style={{ color: 'var(--axi-text-dim)' }} title={OTHER_TITLE}>
                                    Click a player to see which skills gave it (estimated from cast timing).
                                </div>
                            ) : undefined}
                            expanded={expandedSection === 'boon-output'}
                            animationKey={`${activeBoonTab}-${activeBoonCategory}-${activeBoonMetric}`}
                            maxHeightClass="max-h-64"
                            cols={['0.4fr', '1.5fr', '1fr', '0.9fr']}
head={
<>
<th scope="col">#</th>
<th scope="col">Player</th>
<th scope="col" aria-sort={ariaSort('value')}><button
                                            type="button"
                                            onClick={() => updateSort('value')}
                                            title={activeBoonMetric === 'uptime' ? uptimeTitle : undefined} className="axi-table__sort"
                                        >
                                            {activeBoonMetric === 'total'
                                                ? 'Total'
                                                : activeBoonMetric === 'average'
                                                    ? 'Gen/Sec'
                                                    : uptimeLabel}
                                            {sortState.key === 'value' && <SortArrow desc={sortState.dir === 'desc'} />}
                                        </button></th>
<th scope="col" aria-sort={ariaSort('fightTime')}><button
                                            type="button"
                                            onClick={() => updateSort('fightTime')} className="axi-table__sort"
                                        >
                                            Fight Time{sortState.key === 'fightTime' && <SortArrow desc={sortState.dir === 'desc'} />}
                                        </button></th>
</>
}
rows={
                                <>
                                    {[...activeBoonTable.rows]
                                        .sort((a: any, b: any) => (
                                            (() => {
                                                const aVal = sortState.key === 'fightTime'
                                                    ? Number(a.activeTimeMs || 0)
                                                    : getBoonMetricValue(a, activeBoonCategory, activeBoonTable.stacking, activeBoonMetric);
                                                const bVal = sortState.key === 'fightTime'
                                                    ? Number(b.activeTimeMs || 0)
                                                    : getBoonMetricValue(b, activeBoonCategory, activeBoonTable.stacking, activeBoonMetric);
                                                const diff = sortState.dir === 'desc' ? bVal - aVal : aVal - bVal;
                                                return diff || String(a.account || '').localeCompare(String(b.account || ''));
                                            })()
                                        ))
                                        .map((row: any, idx: number) => {
                                            const rowKey = `${activeBoonTable.id}-${row.account}-${idx}`;
                                            const open = !!row.sources && openSourcesKey === `${activeBoonTable.id}-${row.account}`;
                                            return (
                                            <Fragment key={rowKey}>
                                            <tr>
<td>{idx + 1}</td>
<th scope="row">{row.sources ? (
                                                <button
                                                    type="button"
                                                    className="axi-table__who w-full text-left"
                                                    aria-expanded={open}
                                                    title={`Show which skills gave ${activeBoonTable.name}`}
                                                    onClick={() => setOpenSourcesKey(open ? null : `${activeBoonTable.id}-${row.account}`)}
                                                >
                                                    <ChevronRight
                                                        className="h-3 w-3 shrink-0 transition-transform"
                                                        style={{ transform: open ? 'rotate(90deg)' : undefined, color: 'var(--axi-text-faint)' }}
                                                    />
                                                    {renderProfessionIcon(row.profession, row.professionList, 'w-4 h-4')}
                                                    <span className="truncate">{row.account}</span>
                                                </button>
                                            ) : (
                                                <span className="axi-table__who">{renderProfessionIcon(row.profession, row.professionList, 'w-4 h-4')}
                                                    <span className="truncate">{row.account}</span></span>
                                            )}</th>
<td>{formatBoonMetricDisplay(row, activeBoonCategory, activeBoonTable.stacking, activeBoonMetric, { roundCountStats })}</td>
<td>{row.activeTimeMs ? `${(row.activeTimeMs / 1000).toFixed(1)}s` : '-'}</td>
</tr>
                                            {open && (
                                                <tr>
                                                    <td colSpan={4}>
                                                        <BoonSourcesPanel sources={row.sources} boonName={activeBoonTable.name} />
                                                    </td>
                                                </tr>
                                            )}
                                            </Fragment>
                                            );
                                        })}
                                </>
                            }
                        />
                    )
                }
            />
            </>
        )}
    </div>
    );
};
