import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { StatsView } from '../StatsView';
import { computeStatsSync as computeStatsAggregation } from '../stats/incrementalAggregation';
import { DEFAULT_STATS_VIEW_SETTINGS } from '../global.d';
import { withPlayerStatsNative } from '../../test/nativePlayerStubs';

describe('StatsView (healing integration)', () => {
    it('renders healing stats when ext healing data exists', () => {
        const fixturePath = path.resolve(process.cwd(), 'test-fixtures/ei/20260130-193742.json');
        // EI-shaped fixture, restated as the native rows the healing totals read (unit 8a).
        const details = withPlayerStatsNative(JSON.parse(fs.readFileSync(fixturePath, 'utf8')));
        const log = { details, status: 'success', filePath: fixturePath };
        const { stats } = computeStatsAggregation({ logs: [log] });

        render(
            <StatsView
                logs={[]}
                onBack={() => {}}
                precomputedStats={stats}
                statsViewSettings={DEFAULT_STATS_VIEW_SETTINGS}
                embedded
                dashboardTitle="Healing Stats Dashboard"
            />
        );

        expect(screen.getAllByText(/Healing Stats/i).length).toBeGreaterThan(0);
        expect(screen.queryByText(/No healing stats available/i)).toBeNull();
        expect(screen.queryByText(/No healing data for this view/i)).toBeNull();
    });
});
