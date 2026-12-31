import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Above90Section } from '../Above90Section';
import { EMPTY_ABOVE_90, type Above90Row } from '../../computeAbove90';

vi.mock('../../StatsViewContext', () => ({
    useStatsSharedContext: () => ({
        formatWithCommas: (n: number, d: number) => Number(n).toFixed(d),
        expandedSection: null,
        expandedSectionClosing: false,
        openExpandedSection: () => {},
        closeExpandedSection: () => {},
    }),
}));

const row = (account: string, overrides: Partial<Above90Row> = {}): Above90Row => ({
    account, profession: 'Guardian', professionList: ['Guardian'], fightCount: 1,
    hits: 200, damage: 10000, hitsAbove90: 50, damageAbove90: 4000, upMs: 1000, upAbove90Ms: 800,
    hitShare: 0.25, damageShare: 0.4, uptime: 0.8, ...overrides,
});

const accounts = () => screen.getAllByRole('row').slice(1).map((r) => r.querySelector('td')?.textContent);

describe('Above90Section', () => {
    it('shows one row per squadmate with hits, damage and uptime columns', () => {
        render(<Above90Section result={{ rows: [row('A.1')], measuredFightCount: 1, unmeasuredFightCount: 0 }} />);
        const cells = screen.getAllByRole('cell').map((c) => c.textContent);
        expect(cells).toEqual(['A.1', '1', '50', '25.0%', '4000', '40.0%', '80.0%']);
    });

    it('keeps unknown uptime at the bottom in both sort directions', () => {
        const rows = [row('None.1', { uptime: null }), row('Low.1', { uptime: 0.1 }), row('High.1', { uptime: 0.9 })];
        render(<Above90Section result={{ rows, measuredFightCount: 1, unmeasuredFightCount: 0 }} />);
        const uptime = screen.getByRole('button', { name: /uptime/i });
        fireEvent.click(uptime);
        expect(accounts()).toEqual(['High.1', 'Low.1', 'None.1']);
        fireEvent.click(uptime);
        expect(accounts()).toEqual(['Low.1', 'High.1', 'None.1']);
    });

    it('tells apart fights that need a re-parse from no fights', () => {
        const { rerender } = render(<Above90Section result={{ ...EMPTY_ABOVE_90, unmeasuredFightCount: 2 }} />);
        expect(screen.getByText(/re-parse/i)).toBeInTheDocument();
        rerender(<Above90Section result={EMPTY_ABOVE_90} />);
        expect(screen.getByText(/no hit data/i)).toBeInTheDocument();
    });
});
