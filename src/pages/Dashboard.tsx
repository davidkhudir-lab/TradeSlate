import { useState, useEffect, useMemo, useRef } from 'react';
import { useTrades } from '../hooks/useTrades';
import { EquityCurve } from '../components/EquityCurve';
import { ComboInput } from '../components/logform/ComboInput';
import { classifyMarket, MarketType } from '../utils/marketType';
import { ProKPICard } from '../components/ProKPICard';
import { WeeklySummaryWidget } from '../components/WeeklySummaryWidget';
import { PlanChecklist, PlanChecklistHandle } from '../components/dashboard/PlanChecklist';
import { RulesReminder } from '../components/dashboard/RulesReminder';
import { focusedAlert, focusedConfirm } from '../utils/dialogUtils';
import { toLocalStorageString, parseLocalToUTC } from '../utils/dateUtils';
import { COTQuickSignals } from '../components/COTQuickSignals';
import { TodayNewsWidget } from '../components/TodayNewsWidget';
import { COTReport, NewsEvent } from '../types';
import { ratingToGrade, GRADE_COLOR } from '../components/logform/gamification';

export function Dashboard() {
    const { trades, refresh, createTrade } = useTrades();

    // Quick Trade Form State
    const [market, setMarket] = useState('MNQ');
    const [direction, setDirection] = useState<'Long' | 'Short'>('Long');
    const [entryTime, setEntryTime] = useState(toLocalStorageString(new Date()));
    const [quote, setQuote] = useState<string | null>(null);
    const [cotReport, setCotReport] = useState<COTReport | null>(null);
    const [news, setNews] = useState<{ events: NewsEvent[]; error?: string }>({ events: [] });
    const [newsLoading, setNewsLoading] = useState(true);

    const [beRange, setBeRange] = useState({ min: -0.1, max: 0.1 });

    // Dashboard filters
    const [filterMarket, setFilterMarket] = useState<string>('all');
    const [filterPeriod, setFilterPeriod] = useState<string>('all');
    const [filterType, setFilterType] = useState<string>('all');

    const uniqueMarkets = useMemo(() =>
        [...new Set(trades.map(t => t.market).filter(Boolean))].sort()
    , [trades]);

    const uniqueTypes = useMemo(() => {
        const order: MarketType[] = ['Futures', 'Crypto', 'Forex', 'Stocks', 'Other'];
        const present = new Set(trades.map(t => classifyMarket(t.market)));
        return order.filter(t => present.has(t));
    }, [trades]);

    const visibleMarkets = useMemo(() =>
        filterType === 'all' ? uniqueMarkets : uniqueMarkets.filter(m => classifyMarket(m) === filterType)
    , [uniqueMarkets, filterType]);

    const filteredTrades = useMemo(() => {
        let result = trades;
        if (filterType !== 'all') result = result.filter(t => classifyMarket(t.market) === filterType);
        if (filterMarket !== 'all') result = result.filter(t => t.market === filterMarket);
        if (filterPeriod !== 'all') {
            const now = new Date();
            const cutoffs: Record<string, Date> = {
                week:  new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7),
                month: new Date(now.getFullYear(), now.getMonth() - 1, now.getDate()),
                '3m':  new Date(now.getFullYear(), now.getMonth() - 3, now.getDate()),
                ytd:   new Date(now.getFullYear(), 0, 1),
                year:  new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()),
            };
            const cutoff = cutoffs[filterPeriod];
            if (cutoff) result = result.filter(t => new Date(t.entryDateTime) >= cutoff);
        }
        return result;
    }, [trades, filterType, filterMarket, filterPeriod]);

    // Gamified plan checklist (component-owned); Dashboard tracks progress for the soft-gate.
    const planRef = useRef<PlanChecklistHandle>(null);
    const [planProgress, setPlanProgress] = useState({ checked: 0, total: 0 });

    useEffect(() => {
        const fetchSettings = async () => {
            try {
                const q = await window.electronAPI.quotes.getRandom();
                setQuote(q);

                const s = await window.electronAPI.settings.get('break_even_range');
                if (s) setBeRange(s);

                const cot = await window.electronAPI.cot.getLatest();
                if (cot) setCotReport(cot);
            } catch (err) {
                console.error("Failed to fetch settings", err);
            }
        };
        fetchSettings();

        const fetchNews = async () => {
            try {
                const res = await window.electronAPI.news.getToday();
                if (res) setNews({ events: res.events || [], error: res.error });
            } catch (err) {
                console.error("Failed to fetch news", err);
            } finally {
                setNewsLoading(false);
            }
        };
        fetchNews();
    }, []);

    const refreshNews = async () => {
        setNewsLoading(true);
        try {
            const res = await window.electronAPI.news.refresh();
            if (res) setNews({ events: res.events || [], error: res.error });
        } catch (err) {
            console.error("Failed to refresh news", err);
        } finally {
            setNewsLoading(false);
        }
    };

    // Stats calculations (all R-based, scoped to filteredTrades)
    const stats = useMemo(() => {
        if (filteredTrades.length === 0) return null;

        const wins = filteredTrades.filter(t => (t.achievedR || 0) > 0);
        const losses = filteredTrades.filter(t => (t.achievedR || 0) < 0);
        const totalR = filteredTrades.reduce((acc, t) => acc + (t.achievedR || 0), 0);
        const winRate = (wins.length / filteredTrades.length) * 100;
        const avgWinR = wins.length > 0 ? wins.reduce((acc, t) => acc + (t.achievedR || 0), 0) / wins.length : 0;
        const avgLossR = losses.length > 0 ? Math.abs(losses.reduce((acc, t) => acc + (t.achievedR || 0), 0) / losses.length) : 0;
        const profitFactor = avgLossR > 0 ? (avgWinR * wins.length) / (avgLossR * losses.length) : 0;
        const expectancy = filteredTrades.length > 0 ? totalR / filteredTrades.length : 0;

        let maxWinStreak = 0, maxLossStreak = 0, currentWinStreak = 0, currentLossStreak = 0;
        filteredTrades.forEach(t => {
            if ((t.achievedR || 0) > 0) { currentWinStreak++; currentLossStreak = 0; maxWinStreak = Math.max(maxWinStreak, currentWinStreak); }
            else if ((t.achievedR || 0) < 0) { currentLossStreak++; currentWinStreak = 0; maxLossStreak = Math.max(maxLossStreak, currentLossStreak); }
        });

        const avgWinRR = avgWinR;

        const beCount = filteredTrades.filter(t => {
            const r = t.achievedR ?? 0;
            return r > beRange.min && r < beRange.max;
        }).length;

        const totalContracts = filteredTrades.reduce((acc, t) => acc + (t.contracts || 1), 0);
        const durations = filteredTrades.filter(t => t.durationSeconds).map(t => t.durationSeconds || 0);
        const avgDuration = durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;
        const longestDuration = Math.max(...durations, 0);

        const dayR: Record<string, number> = {};
        const dayCount: Record<string, number> = {};
        filteredTrades.forEach(t => {
            const day = new Date(t.entryDateTime).toLocaleDateString('en-US', { weekday: 'long' });
            dayR[day] = (dayR[day] || 0) + (t.achievedR || 0);
            dayCount[day] = (dayCount[day] || 0) + 1;
        });
        const sortedDaysByR = Object.entries(dayR).sort((a, b) => b[1] - a[1]);
        const sortedDaysByCount = Object.entries(dayCount).sort((a, b) => b[1] - a[1]);
        const mostProfitableDay = sortedDaysByR[0]?.[0] || 'N/A';
        const leastProfitableDay = sortedDaysByR[sortedDaysByR.length - 1]?.[0] || 'N/A';
        const mostActiveDay = sortedDaysByCount[0]?.[0] || 'N/A';
        const leastActiveDay = sortedDaysByCount[sortedDaysByCount.length - 1]?.[0] || 'N/A';

        const totalWinR = wins.reduce((acc, t) => acc + (t.achievedR || 0), 0);
        const winningContracts = wins.reduce((acc, t) => acc + (t.contracts || 1), 0);
        const largestWinR = wins.length > 0 ? Math.max(...wins.map(t => t.achievedR || 0)) : 0;
        const winDurations = wins.filter(t => t.durationSeconds).map(t => t.durationSeconds || 0);
        const avgWinDuration = winDurations.length > 0 ? winDurations.reduce((a, b) => a + b, 0) / winDurations.length : 0;
        const longestWinDuration = Math.max(...winDurations, 0);

        const totalLossR = losses.reduce((acc, t) => acc + (t.achievedR || 0), 0);
        const losingContracts = losses.reduce((acc, t) => acc + (t.contracts || 1), 0);
        const largestLossR = losses.length > 0 ? Math.min(...losses.map(t => t.achievedR || 0)) : 0;
        const lossDurations = losses.filter(t => t.durationSeconds).map(t => t.durationSeconds || 0);
        const avgLossDuration = lossDurations.length > 0 ? lossDurations.reduce((a, b) => a + b, 0) / lossDurations.length : 0;
        const longestLossDuration = Math.max(...lossDurations, 0);

        const formatDuration = (seconds: number) => {
            if (seconds < 60) return `${Math.round(seconds)}s`;
            if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
            return `${(seconds / 3600).toFixed(1)}h`;
        };

        // Execution grade (from star ratings stored in meta.rating, 1-5)
        const ratings = filteredTrades
            .map(t => Number(t.meta?.rating))
            .filter(r => Number.isFinite(r) && r > 0);
        const ratedCount = ratings.length;
        const avgRating = ratedCount > 0 ? ratings.reduce((a, b) => a + b, 0) / ratedCount : 0;
        const adherencePct = ratedCount > 0 ? Math.round((avgRating / 5) * 100) : 0;
        const aGradePct = ratedCount > 0 ? Math.round((ratings.filter(r => r >= 4).length / ratedCount) * 100) : 0;
        const avgGrade = ratedCount > 0 ? (ratingToGrade(avgRating) ?? '—') : '—';

        return {
            totalR, winRate, profitFactor, maxWinStreak, maxLossStreak, avgWinRR, totalTrades: filteredTrades.length,
            totalContracts, avgDuration, longestDuration, expectancy, beCount,
            mostProfitableDay, leastProfitableDay, mostActiveDay, leastActiveDay,
            totalWinR, wins: wins.length, winningContracts, largestWinR, avgWinR, avgWinDuration, longestWinDuration,
            totalLossR, losses: losses.length, losingContracts, largestLossR, avgLossR, avgLossDuration, longestLossDuration,
            ratedCount, avgRating, adherencePct, aGradePct, avgGrade,
            formatDuration
        };
    }, [filteredTrades, beRange]);

    const handleQuickLog = async () => {
        // Soft gate: if the plan checklist isn't complete, confirm but allow.
        const incomplete = planProgress.total > 0 && planProgress.checked < planProgress.total;
        if (incomplete && !await focusedConfirm('Log without completing your plan checklist?')) return;
        try {
            await createTrade({
                market,
                direction,
                contracts: 1,
                entryDateTime: parseLocalToUTC(entryTime),
                entryPrice: 0,
                status: 'OPEN',
                confluences: [],
                tags: [],
                mistakes: [],
                images: []
            } as any);
            refresh();
            setEntryTime(toLocalStorageString(new Date()));
            planRef.current?.reset(); // reset the plan checklist after each quick-log
        } catch (err: any) {
            await focusedAlert('Error: ' + err.message);
        }
    };

    return (
        <div style={{
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            height: '100%',
            padding: '24px',
            boxSizing: 'border-box',
            overflowY: 'auto',
            gap: '24px'
        }}>
            {/* Rotating quote banner */}
            {quote && (
                <div className="quote-banner">
                    <div className="quote-eyebrow">Today's Edge</div>
                    <span className="quote-mark" aria-hidden="true">“</span>
                    <blockquote className="quote-body">
                        <p className="quote-text">{quote.replace(/^"|"$/g, '')}</p>
                    </blockquote>
                    <div className="quote-rule" aria-hidden="true" />
                </div>
            )}

            {/* Filter bar */}
            {trades.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {(['all', 'week', 'month', '3m', 'ytd', 'year'] as const).map(p => (
                        <button key={p} onClick={() => setFilterPeriod(p)}
                            className={`filter-pill${filterPeriod === p ? ' active' : ''}`}>
                            {p === 'all' ? 'All Time' : p === 'week' ? '1W' : p === 'month' ? '1M' : p === '3m' ? '3M' : p === 'ytd' ? 'YTD' : '1Y'}
                        </button>
                    ))}
                    {uniqueTypes.length > 1 && (
                        <>
                            <span style={{ width: 1, background: 'var(--b3)', alignSelf: 'stretch', margin: '0 2px' }} />
                            {(['all', ...uniqueTypes] as string[]).map(t => (
                                <button key={t} onClick={() => { setFilterType(t); setFilterMarket('all'); }}
                                    className={`filter-pill${filterType === t ? ' active' : ''}`}>
                                    {t === 'all' ? 'All Types' : t}
                                </button>
                            ))}
                        </>
                    )}
                    {visibleMarkets.length > 0 && (
                        <>
                            <span style={{ width: 1, background: 'var(--b3)', alignSelf: 'stretch', margin: '0 2px' }} />
                            {(['all', ...visibleMarkets] as string[]).map(m => (
                                <button key={m} onClick={() => setFilterMarket(m)}
                                    className={`filter-pill${filterMarket === m ? ' active' : ''}`}>
                                    {m === 'all' ? 'All Markets' : m}
                                </button>
                            ))}
                        </>
                    )}
                </div>
            )}

            {/* Stats Bar */}
            {stats && (
                <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', marginBottom: '8px' }}>
                    <ProKPICard
                        label="Total Trades"
                        value={stats.totalTrades}
                        secondaryLabel={`Break-Even: ${stats.beCount}`}
                        detailData={[
                            { label: 'Total Contracts', value: stats.totalContracts },
                            { label: 'Avg Trade Time', value: stats.formatDuration(stats.avgDuration) },
                            { label: 'Longest Trade', value: stats.formatDuration(stats.longestDuration) },
                            { label: 'Expectancy', value: `${stats.expectancy.toFixed(2)}R`, color: stats.expectancy >= 0 ? 'var(--accent)' : 'var(--danger)' },
                            { label: 'Best Day', value: stats.mostProfitableDay, color: 'var(--accent)' },
                            { label: 'Worst Day', value: stats.leastProfitableDay, color: 'var(--danger)' },
                            { label: 'Most Active', value: stats.mostActiveDay },
                        ]}
                    />
                    <ProKPICard
                        label="Avg Win R"
                        value={`${stats.avgWinR.toFixed(2)}R`}
                        color="var(--accent)"
                        secondaryLabel={`${stats.wins} Wins`}
                        detailData={[
                            { label: 'Total Win R', value: `${stats.totalWinR.toFixed(2)}R`, color: 'var(--accent)' },
                            { label: 'Win Contracts', value: stats.winningContracts },
                            { label: 'Largest Win', value: `${stats.largestWinR.toFixed(2)}R`, color: 'var(--accent)' },
                            { label: 'Avg Duration', value: stats.formatDuration(stats.avgWinDuration) },
                            { label: 'Longest Win', value: stats.formatDuration(stats.longestWinDuration) },
                        ]}
                    />
                    <ProKPICard
                        label="Avg Loss R"
                        value={`${stats.avgLossR.toFixed(2)}R`}
                        color="var(--danger)"
                        secondaryLabel={`${stats.losses} Losses`}
                        detailData={[
                            { label: 'Total Loss R', value: `${Math.abs(stats.totalLossR).toFixed(2)}R`, color: 'var(--danger)' },
                            { label: 'Loss Contracts', value: stats.losingContracts },
                            { label: 'Largest Loss', value: `${Math.abs(stats.largestLossR).toFixed(2)}R`, color: 'var(--danger)' },
                            { label: 'Avg Duration', value: stats.formatDuration(stats.avgLossDuration) },
                            { label: 'Longest Loss', value: stats.formatDuration(stats.longestLossDuration) },
                        ]}
                    />
                    <ProKPICard label="Win Rate" value={`${stats.winRate.toFixed(1)}%`} />
                    <ProKPICard label="Profit Factor" value={stats.profitFactor.toFixed(2)} />
                    <ProKPICard label="Win Streak" value={stats.maxWinStreak} color="var(--accent)" />
                    <ProKPICard label="Loss Streak" value={stats.maxLossStreak} color="var(--danger)" />
                    <ProKPICard label="Total R" value={`${stats.totalR >= 0 ? '+' : ''}${stats.totalR.toFixed(2)}R`} color={stats.totalR >= 0 ? 'var(--accent)' : 'var(--danger)'} />
                    <ProKPICard
                        label="Avg Execution"
                        value={stats.avgGrade}
                        color={GRADE_COLOR[stats.avgGrade] || 'var(--text-secondary)'}
                        secondaryLabel={stats.ratedCount > 0 ? `${stats.adherencePct}% adherence` : 'No ratings yet'}
                        detailData={[
                            { label: 'Avg Stars', value: stats.ratedCount > 0 ? `${stats.avgRating.toFixed(1)} / 5` : '—' },
                            { label: 'Plan Adherence', value: `${stats.adherencePct}%` },
                            { label: 'A-Grade Trades', value: `${stats.aGradePct}%`, color: 'var(--accent)' },
                            { label: 'Rated Trades', value: stats.ratedCount },
                        ]}
                    />
                </div>
            )}

            {/* Daily rules reminder — full width */}
            <RulesReminder />

            {/* Checklist + Quick Trade + Equity Curve, one row, curve dominant */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: '300px 280px 1fr',
                gap: '24px',
                minHeight: '480px'
            }}>
                {/* Gamified plan checklist */}
                <PlanChecklist ref={planRef} onProgressChange={(checked, total) => setPlanProgress({ checked, total })} />

                {/* Quick Trade */}
                <div className="card" style={{ padding: '24px', minWidth: 0 }}>
                    <h3 style={{ marginTop: 0, marginBottom: '28px' }}>Quick Trade</h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                        <div className="input-group">
                            <label className="input-label">Market</label>
                            <ComboInput
                                value={market}
                                onChange={setMarket}
                                options={[...new Set(['MNQ', 'NQ', 'MES', 'ES', 'CL', 'GC', ...uniqueMarkets])]}
                                placeholder="e.g. MNQ, NQ, EURUSD"
                            />
                        </div>

                        <div className="input-group">
                            <label className="input-label">Direction</label>
                            <select value={direction} onChange={e => setDirection(e.target.value as any)} style={{ width: '100%', padding: '12px' }}>
                                <option>Long</option>
                                <option>Short</option>
                            </select>
                        </div>

                        <div className="input-group">
                            <label className="input-label">Entry Time</label>
                            <input
                                type="datetime-local"
                                step="1"
                                value={entryTime}
                                onChange={e => setEntryTime(e.target.value)}
                                style={{ width: '100%', padding: '12px' }}
                            />
                        </div>

                        <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '-8px' }}>
                            Logs the entry as an <strong>OPEN</strong> trade — complete the outcome &amp; details later from the Journal.
                        </div>

                        <button
                            className="btn btn-primary"
                            style={{ width: '100%', marginTop: 'auto', height: '52px', fontSize: '16px', fontWeight: 'bold' }}
                            onClick={handleQuickLog}
                        >
                            Log Trade
                        </button>
                    </div>
                </div>

                {/* Equity Curve — dominant */}
                <div className="card" style={{ padding: '24px', minWidth: 0 }}>
                    <EquityCurve trades={filteredTrades} height="100%" />
                </div>
            </div>

            {/* Institutional Bias + Today's high-impact news — full width */}
            {(cotReport || news.events.length > 0 || newsLoading) && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
                    {cotReport && (
                        <div className="card" style={{ overflow: 'hidden' }}>
                            <COTQuickSignals data={cotReport.data} />
                        </div>
                    )}
                    <TodayNewsWidget events={news.events} error={news.error} loading={newsLoading} onRefresh={refreshNews} />
                </div>
            )}

            {/* Weekly Review Widget */}
            <div style={{ width: '100%', marginTop: 'auto' }}>
                <WeeklySummaryWidget trades={filteredTrades} />
            </div>
        </div>
    );
}
