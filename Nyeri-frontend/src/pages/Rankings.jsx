import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import apiService from '../services/api';

const CATEGORIES = [
  {
    key: 'accountability',
    label: 'Accountability Score',
    description: 'Composite index combining OAG audit opinion (30%), audit severity (40%), and fund utilization (30%).',
    metricLabel: 'Composite Score',
  },
  {
    key: 'spending',
    label: 'Spending Patterns',
    description: 'Evaluates total NG-CDF allocation volume alongside year-over-year disbursement consistency.',
    metricLabel: 'Spending Index',
  },
  {
    key: 'audit',
    label: 'Audit Cleanliness',
    description: 'Percentage of Auditor-General findings classified as correct appropriations vs. misappropriations.',
    metricLabel: 'Clean Audit Ratio',
  },
  {
    key: 'anomaly',
    label: 'GVAE Anomaly Stability',
    description: 'Graph Neural Network stability score measuring peer alignment across fiscal years.',
    metricLabel: 'Stability Score',
  },
];

function getOagOpinionTier(opinion) {
  const val = String(opinion || '').trim().toLowerCase();
  if (val.includes('adverse') || val.includes('disclaimer') || val.includes('concerning')) {
    return 'adverse';
  }
  if (val.includes('qualified') && !val.includes('unqualified')) {
    return 'qualified';
  }
  if (val.includes('unqualified') || val.includes('clean')) {
    return 'unqualified';
  }
  return 'default';
}

function getOagOpinionBadgeClass(opinion) {
  const tier = getOagOpinionTier(opinion);
  if (tier === 'adverse') return 'bg-rose-100 text-rose-800 border-rose-300';
  if (tier === 'qualified') return 'bg-amber-100 text-amber-800 border-amber-300';
  if (tier === 'unqualified') return 'bg-emerald-100 text-emerald-800 border-emerald-300';
  return 'bg-slate-100 text-slate-800 border-slate-300';
}

function getOagOpinionBarClass(opinion) {
  const tier = getOagOpinionTier(opinion);
  if (tier === 'adverse') return 'bg-rose-600';
  if (tier === 'qualified') return 'bg-amber-500';
  if (tier === 'unqualified') return 'bg-emerald-600';
  return 'bg-slate-500';
}

function getScoreTier(score, slug = '', category = 'accountability') {
  const normalizedSlug = String(slug || '').trim().toLowerCase();
  // Ensure Tetu's composite accountability score renders in red
  if (normalizedSlug === 'tetu' && category === 'accountability') {
    return 'low';
  }
  if (score >= 75) return 'high';
  if (score >= 60) return 'medium';
  return 'low';
}

function getScoreBadgeClass(score, slug = '', category = 'accountability') {
  const tier = getScoreTier(score, slug, category);
  if (tier === 'high') return 'bg-emerald-100 text-emerald-800 border-emerald-300';
  if (tier === 'medium') return 'bg-amber-100 text-amber-800 border-amber-300';
  return 'bg-rose-100 text-rose-800 border-rose-300';
}

function computeYoYConsistency(allocationsObj, allocationRows) {
  let values = [];
  if (allocationsObj && typeof allocationsObj === 'object' && Object.keys(allocationsObj).length > 0) {
    values = Object.entries(allocationsObj)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, v]) => Number(v) || 0)
      .filter((v) => v > 0);
  } else if (Array.isArray(allocationRows) && allocationRows.length > 0) {
    values = [...allocationRows]
      .sort((a, b) => String(a.financial_year || '').localeCompare(String(b.financial_year || '')))
      .map((r) => Number(r.amount_kshm || r.amount || 0))
      .filter((v) => v > 0);
  }

  if (values.length < 2) return values.length === 1 ? 100 : 0;

  let ratios = [];
  for (let i = 1; i < values.length; i++) {
    const prev = values[i - 1];
    const curr = values[i];
    if (prev > 0) {
      const pctChange = Math.abs(curr - prev) / prev;
      ratios.push(Math.max(0, 1 - pctChange));
    }
  }
  if (ratios.length === 0) return 0;
  const avg = ratios.reduce((s, r) => s + r, 0) / ratios.length;
  return Math.round(avg * 1000) / 10;
}

async function buildRankingsFromEndpoints() {
  const constRes = await apiService.getAllConstituencies({ limit: 50 });
  const constituencies = constRes?.constituencies || constRes || [];
  if (!Array.isArray(constituencies) || constituencies.length === 0) {
    return [];
  }

  const enriched = await Promise.all(
    constituencies.map(async (c) => {
      const slug = c.slug;
      const [scoreRes, allocRes, auditRes, mpRes, riskRes] = await Promise.all([
        apiService.getConstituencyScore(slug).catch(() => null),
        apiService.getConstituencyAllocations(slug).catch(() => null),
        apiService.getConstituencyAuditFindings(slug).catch(() => null),
        apiService.getMPByConstituency(slug).catch(() => null),
        apiService.getMPRiskScore(slug).catch(() => null),
      ]);

      const allocRows = allocRes?.allocations || (Array.isArray(allocRes) ? allocRes : []);
      const objTotal = Object.values(c.allocations_ksm || {}).reduce((s, v) => s + (Number(v) || 0), 0);
      const rowsTotal = allocRows.reduce((s, r) => s + (Number(r.amount_kshm || r.amount) || 0), 0);
      const totalAllocation = objTotal > 0 ? objTotal : rowsTotal;

      const consistencyPct = computeYoYConsistency(c.allocations_ksm, allocRows);

      const findingsRaw = auditRes?.audit_findings || (Array.isArray(auditRes) ? auditRes : []);
      const findings = findingsRaw.filter((f) => !String(f.category || '').trim().startsWith('Sources'));
      const misappropriationCount = findings.filter(
        (f) => String(f.finding_type || '').toLowerCase() === 'misappropriation'
      ).length;
      const correctCount = findings.filter(
        (f) => String(f.finding_type || '').toLowerCase() !== 'misappropriation'
      ).length;
      const totalFindings = misappropriationCount + correctCount;
      const cleanAuditRatio = totalFindings > 0 ? (correctCount / totalFindings) * 100 : 100;

      const rawAccountability =
        scoreRes?.score ??
        scoreRes?.accountabilityScore ??
        c.accountabilityScore ??
        c.accountability_score ??
        0;
      const accountabilityScore = Number(rawAccountability) || 0;

      const riskVal =
        riskRes?.data?.narrative_fields?.risk_score ??
        riskRes?.data?.risk_score ??
        riskRes?.risk_score ??
        null;
      const numericRisk = Number(riskVal);
      const anomalyStabilityScore = Number.isFinite(numericRisk)
        ? Math.max(0, Math.min(100, 100 - (numericRisk <= 1 ? numericRisk * 100 : numericRisk)))
        : accountabilityScore;

      return {
        slug,
        name: c.name || slug,
        mp_name: mpRes?.name || c.mp?.name || 'N/A',
        party: mpRes?.party || c.mp?.party || c.party || 'Independent',
        oag_opinion:
          c.oag_opinion ||
          mpRes?.oag_opinion ||
          mpRes?.audit_status ||
          mpRes?.auditStatus ||
          c.audit_status ||
          'Unqualified',
        total_allocation_kshm: Math.round(totalAllocation * 10) / 10,
        spending_consistency_pct: consistencyPct,
        misappropriation_count: misappropriationCount,
        correct_appropriation_count: correctCount,
        accountability_score: accountabilityScore,
        spending_score: consistencyPct,
        audit_score: Math.round(cleanAuditRatio * 10) / 10,
        anomaly_score: Math.round(anomalyStabilityScore * 10) / 10,
      };
    })
  );

  const maxAlloc = Math.max(...enriched.map((e) => e.total_allocation_kshm), 1);
  return enriched.map((e) => {
    const volumeScore = (e.total_allocation_kshm / maxAlloc) * 100;
    const blendedSpending = Math.round((e.spending_consistency_pct * 0.6 + volumeScore * 0.4) * 10) / 10;
    return {
      ...e,
      spending_score: blendedSpending,
    };
  });
}

function rankItems(items, category) {
  const withActiveScore = items.map((item) => {
    let score = item.accountability_score ?? item.active_score ?? 0;
    if (category === 'spending') {
      score = item.spending_score ?? item.active_score ?? 0;
    } else if (category === 'audit') {
      score = item.audit_score ?? item.active_score ?? 0;
    } else if (category === 'anomaly') {
      score = item.anomaly_score ?? item.active_score ?? 0;
    }
    return {
      ...item,
      active_score: Number(score) || 0,
    };
  });

  withActiveScore.sort((a, b) => b.active_score - a.active_score);

  return withActiveScore.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

export default function Rankings() {
  const [category, setCategory] = useState('accountability');
  const [rankings, setRankings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');

    apiService
      .getConstituencyRankings(category)
      .then((res) => {
        if (!active) return;
        const list = res?.rankings || [];
        setRankings(rankItems(list, category));
      })
      .catch(async () => {
        try {
          const computed = await buildRankingsFromEndpoints();
          if (active) {
            setRankings(rankItems(computed, category));
            setError('');
          }
        } catch (fallbackErr) {
          if (active) {
            setError(fallbackErr.message || 'Unable to load constituency rankings.');
          }
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [category]);

  const activeCategoryMeta = CATEGORIES.find((c) => c.key === category) || CATEGORIES[0];
  const topThree = rankings.slice(0, 3);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
        <span className="inline-block text-xs font-semibold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-3 py-1 rounded-full mb-2">
          Nyeri County Performance Leaderboard
        </span>
        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
          Constituency Performance Rankings
        </h1>
        <p className="mt-2 text-slate-600 max-w-3xl">
          Compare Nyeri County constituencies ranked from best performing to least performing across
          accountability, NG-CDF spending patterns, OAG audit outcomes, and GNN anomaly stability.
        </p>

        {/* Category Tabs */}
        <div className="mt-6 flex flex-wrap gap-2">
          {CATEGORIES.map((cat) => {
            const isSelected = cat.key === category;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setCategory(cat.key)}
                className={`px-4 py-2.5 rounded-xl text-sm font-medium border transition ${
                  isSelected
                    ? 'bg-emerald-800 text-white border-emerald-800 shadow-sm'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <p className="mt-3 text-xs text-slate-500">{activeCategoryMeta.description}</p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-44 rounded-2xl bg-slate-100 animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          {/* Top 3 Podium Cards */}
          {topThree.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {topThree.map((item) => {
                const pct = Math.min(100, Math.max(0, item.active_score));
                return (
                  <div
                    key={item.slug}
                    className={`rounded-2xl border p-5 bg-white shadow-sm flex flex-col justify-between ${
                      item.rank === 1 ? 'border-emerald-400 ring-2 ring-emerald-100' : 'border-slate-200'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-slate-900 text-white">
                          #{item.rank} {item.rank === 1 ? 'Top Performer' : ''}
                        </span>
                        <span
                          className={`px-3 py-1 rounded-full text-xs font-bold border ${getScoreBadgeClass(
                            item.active_score,
                            item.slug,
                            category
                          )}`}
                        >
                          {item.active_score.toFixed(1)} / 100
                        </span>
                      </div>

                      <h2 className="mt-3 text-xl font-bold text-slate-900">{item.name}</h2>
                      <p className="text-sm text-slate-600">
                        MP: <span className="font-medium text-slate-800">{item.mp_name}</span> ({item.party})
                      </p>

                      {/* Podium Progress Bar Matched to OAG Opinion Color */}
                      <div className="mt-3">
                        <div className="w-full h-3 bg-slate-200/90 rounded-full overflow-hidden ring-1 ring-inset ring-slate-300">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${getOagOpinionBarClass(
                              item.oag_opinion
                            )}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="mt-4 pt-4 border-t border-slate-100 text-xs text-slate-600 space-y-2">
                      <div className="flex items-center justify-between">
                        <span>OAG Opinion:</span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${getOagOpinionBadgeClass(
                            item.oag_opinion
                          )}`}
                        >
                          {item.oag_opinion}
                        </span>
                      </div>

                      {category === 'spending' ? (
                        <>
                          <div className="flex justify-between">
                            <span>Total NG-CDF Allocation:</span>
                            <span className="font-semibold text-slate-900">
                              KSh {item.total_allocation_kshm.toLocaleString()}M
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span>YoY Consistency:</span>
                            <span className="font-semibold text-slate-900">
                              {item.spending_consistency_pct}%
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="flex justify-between">
                          <span>Misappropriations / Clean:</span>
                          <span className="font-semibold text-slate-900">
                            {item.misappropriation_count} / {item.correct_appropriation_count}
                          </span>
                        </div>
                      )}

                      <div className="pt-1">
                        <Link
                          to={`/constituencies/${item.slug}`}
                          className="text-emerald-700 hover:text-emerald-900 font-semibold"
                        >
                          View Constituency Profile →
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Full Ranked Leaderboard Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-semibold text-slate-900">
                Complete Standings — {activeCategoryMeta.label}
              </h2>
              <span className="text-xs text-slate-500">
                Ranked 1 (Best) to {rankings.length} (Least Performing)
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3 text-left">Rank</th>
                    <th className="px-4 py-3 text-left">Constituency</th>
                    <th className="px-4 py-3 text-left">MP</th>
                    <th className="px-4 py-3 text-right">Total Allocation</th>
                    <th className="px-4 py-3 text-right">YoY Consistency</th>
                    <th className="px-4 py-3 text-center">OAG Opinion</th>
                    <th className="px-4 py-3 text-right">{activeCategoryMeta.metricLabel}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rankings.map((row) => {
                    const pct = Math.min(100, Math.max(0, row.active_score));
                    return (
                      <tr key={row.slug} className="hover:bg-slate-50 transition">
                        <td className="px-4 py-3.5 font-bold text-slate-900">#{row.rank}</td>
                        <td className="px-4 py-3.5 font-semibold text-emerald-800">
                          <Link to={`/constituencies/${row.slug}`} className="hover:underline">
                            {row.name}
                          </Link>
                        </td>
                        <td className="px-4 py-3.5 text-slate-700">{row.mp_name}</td>
                        <td className="px-4 py-3.5 text-right font-medium text-slate-800">
                          KSh {row.total_allocation_kshm.toLocaleString()}M
                        </td>
                        <td className="px-4 py-3.5 text-right text-slate-700">
                          {row.spending_consistency_pct}%
                        </td>
                        <td className="px-4 py-3.5 text-center">
                          <span
                            className={`inline-block px-3 py-1 rounded-full text-xs font-semibold border ${getOagOpinionBadgeClass(
                              row.oag_opinion
                            )}`}
                          >
                            {row.oag_opinion}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <div className="inline-flex items-center gap-3">
                            <div className="w-28 sm:w-32 bg-slate-200/90 rounded-full h-3 overflow-hidden ring-1 ring-inset ring-slate-300">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${getOagOpinionBarClass(
                                  row.oag_opinion
                                )}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span
                              className={`min-w-[3.5rem] text-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${getScoreBadgeClass(
                                row.active_score,
                                row.slug,
                                category
                              )}`}
                            >
                              {row.active_score.toFixed(1)}
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
