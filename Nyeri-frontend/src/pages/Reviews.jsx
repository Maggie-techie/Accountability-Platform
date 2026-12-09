import React, { useEffect, useMemo, useState } from 'react';
import apiService from '../services/api';

const LEADER_REVIEW_CATEGORIES = [
  'Service Delivery',
  'Project Implementation',
  'Budget Transparency',
  'Audit Accountability',
];

const DEFAULT_LEADERS = [
  {
    id: 'governor',
    type: 'governor',
    title: 'County Governor',
    leaderName: 'H.E. Mutahi Kahiga',
    role: 'County Governor • Nyeri County',
    constituency_slug: '',
  },
  {
    id: 'tetu',
    type: 'constituency',
    title: 'Tetu MP',
    leaderName: 'Hon. Geoffrey Wandeto',
    role: 'Member of Parliament • Tetu Constituency',
    constituency_slug: 'tetu',
  },
  {
    id: 'kieni',
    type: 'constituency',
    title: 'Kieni MP',
    leaderName: "Hon. Njoroge Wainaina 'Cieni'",
    role: 'Member of Parliament • Kieni Constituency',
    constituency_slug: 'kieni',
  },
  {
    id: 'mathira',
    type: 'constituency',
    title: 'Mathira MP',
    leaderName: 'Hon. Eric Mwangi Wamumbi',
    role: 'Member of Parliament • Mathira Constituency',
    constituency_slug: 'mathira',
  },
  {
    id: 'othaya',
    type: 'constituency',
    title: 'Othaya MP',
    leaderName: 'Hon. Michael Wambugu Wainaina',
    role: 'Member of Parliament • Othaya Constituency',
    constituency_slug: 'othaya',
  },
  {
    id: 'mukurweini',
    type: 'constituency',
    title: 'Mukurweini MP',
    leaderName: 'Hon. John Kaguchia',
    role: 'Member of Parliament • Mukurweini Constituency',
    constituency_slug: 'mukurweini',
  },
  {
    id: 'nyeri_town',
    type: 'constituency',
    title: 'Nyeri Town MP',
    leaderName: 'Hon. Duncan Mathenge Maina',
    role: 'Member of Parliament • Nyeri Town Constituency',
    constituency_slug: 'nyeri_town',
  },
];

function normalizeLeaderKey(raw) {
  const key = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_')
    .replace(/\s+/g, '_');

  if (key === 'mukuruweini') return 'mukurweini';
  if (key === 'nyeri' || key === 'nyeri_town_constituency') return 'nyeri_town';
  if (key.includes('governor')) return 'governor';
  return key;
}

function extractName(obj) {
  if (!obj || typeof obj !== 'object') return '';
  return (
    obj.governor_name ||
    obj.governor ||
    obj.mp_name ||
    obj.leader_name ||
    obj.name ||
    ''
  );
}

export default function Reviews() {
  const [allReviews, setAllReviews] = useState([]);
  const [visibleReviews, setVisibleReviews] = useState([]);
  const [backendRankings, setBackendRankings] = useState([]);
  const [leaders, setLeaders] = useState(DEFAULT_LEADERS);
  const [filterLeaderId, setFilterLeaderId] = useState('All');
  const [filterCategory, setFilterCategory] = useState('All');
  const [loading, setLoading] = useState(true);

  // Submission form state
  const [authorName, setAuthorName] = useState('');
  const [selectedLeaderId, setSelectedLeaderId] = useState('governor');
  const [category, setCategory] = useState('Service Delivery');
  const [rating, setRating] = useState(5);
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  // Load live Governor and MP names from API using the same endpoints as Rankings.jsx
  useEffect(() => {
    let active = true;

    const fetchLeaderNames = async () => {
      const updated = DEFAULT_LEADERS.map((l) => ({ ...l }));

      try {
        if (typeof apiService.getCountyDashboard === 'function') {
          const dash = await apiService.getCountyDashboard().catch(() => null);
          const govName =
            extractName(dash?.governor) ||
            extractName(dash?.county) ||
            extractName(dash?.data) ||
            extractName(dash);
          if (govName && !govName.toLowerCase().includes('county governor')) {
            updated[0].leaderName = govName;
          }
        } else if (typeof apiService.getGovernor === 'function') {
          const gov = await apiService.getGovernor().catch(() => null);
          const govName = extractName(gov?.data || gov?.governor || gov);
          if (govName && !govName.toLowerCase().includes('county governor')) {
            updated[0].leaderName = govName;
          }
        }
      } catch {
        // Keep default Governor name
      }

      try {
        const constRes =
          typeof apiService.getAllConstituencies === 'function'
            ? await apiService.getAllConstituencies({ limit: 50 }).catch(() => null)
            : null;
        const list = constRes?.constituencies || (Array.isArray(constRes) ? constRes : []);

        await Promise.all(
          updated.slice(1).map(async (leader, idx) => {
            const match = list.find(
              (c) => normalizeLeaderKey(c.slug) === leader.id
            );
            let mpName = match?.mp?.name || match?.mp_name || '';

            if (!mpName && typeof apiService.getMPByConstituency === 'function') {
              const mpRes = await apiService.getMPByConstituency(leader.id).catch(() => null);
              mpName = extractName(mpRes?.mp || mpRes?.data || mpRes);
            }

            if (mpName && mpName !== 'N/A' && !mpName.toLowerCase().startsWith('mp')) {
              updated[idx + 1].leaderName = mpName;
            }
          })
        );
      } catch {
        // Keep default MP names
      }

      if (active) {
        setLeaders(updated);
      }
    };

    fetchLeaderNames();
    return () => {
      active = false;
    };
  }, []);

  const loadReviews = async (leaderId = filterLeaderId, selectedCategory = filterCategory) => {
    setLoading(true);
    try {
      // Always fetch unfiltered reviews for accurate per-leader ranking totals,
      // plus filtered reviews when a leader/category filter is active.
      const [unfilteredRes, filteredRes] = await Promise.all([
        apiService.getReviews({ limit: 200 }),
        leaderId !== 'All' || selectedCategory !== 'All'
          ? apiService.getReviews({
              ...(leaderId !== 'All' ? { leader_id: leaderId } : {}),
              ...(selectedCategory !== 'All' ? { category: selectedCategory } : {}),
              limit: 100,
            })
          : Promise.resolve(null),
      ]);

      const fullList = unfilteredRes?.reviews || [];
      setAllReviews(fullList);
      setBackendRankings(
        Array.isArray(unfilteredRes?.leader_rankings) ? unfilteredRes.leader_rankings : []
      );

      if (filteredRes) {
        setVisibleReviews(filteredRes.reviews || []);
      } else {
        setVisibleReviews(fullList);
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Could not load leader reviews.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReviews(filterLeaderId, filterCategory);
  }, [filterLeaderId, filterCategory]);

  // Aggregate per-leader ratings directly from reviews (with backend leader_rankings fallback)
  const mergedRankings = useMemo(() => {
    const clientAgg = new Map();

    allReviews.forEach((rev) => {
      const key = normalizeLeaderKey(rev.leader_id || rev.constituency_slug);
      if (!key) return;
      const numericRating = Number(rev.rating);
      if (!Number.isFinite(numericRating) || numericRating <= 0) return;

      const prev = clientAgg.get(key) || { sum: 0, count: 0 };
      clientAgg.set(key, {
        sum: prev.sum + numericRating,
        count: prev.count + 1,
      });
    });

    const backendMap = new Map(
      backendRankings.map((r) => [normalizeLeaderKey(r.leader_id), r])
    );

    return leaders
      .map((leader) => {
        const local = clientAgg.get(leader.id);
        const remote = backendMap.get(leader.id);

        let count = 0;
        let avg = 0;

        if (local && local.count > 0) {
          count = local.count;
          avg = Math.round((local.sum / local.count) * 10) / 10;
        } else if (remote && Number(remote.review_count) > 0) {
          count = Number(remote.review_count);
          avg = Number(remote.average_rating || 0);
        }

        return {
          leader_id: leader.id,
          title: leader.title,
          leaderName: leader.leaderName,
          role: leader.role,
          average_rating: avg,
          review_count: count,
        };
      })
      .sort((a, b) => {
        if (b.average_rating !== a.average_rating) return b.average_rating - a.average_rating;
        return b.review_count - a.review_count;
      });
  }, [leaders, allReviews, backendRankings]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFeedback({ type: '', text: '' });

    if (message.trim().length < 10) {
      setFeedback({ type: 'error', text: 'Please enter at least 10 characters.' });
      return;
    }

    const chosenLeader = leaders.find((l) => l.id === selectedLeaderId) || leaders[0];

    setSubmitting(true);
    try {
      const res = await apiService.submitReview({
        author_name: authorName.trim() || 'Nyeri Citizen',
        leader_id: chosenLeader.id,
        leader_type: chosenLeader.type,
        leader_name: `${chosenLeader.title} — ${chosenLeader.leaderName}`,
        constituency_slug: chosenLeader.constituency_slug,
        category,
        rating,
        message: message.trim(),
      });
      setFeedback({
        type: 'success',
        text:
          res.message ||
          `Your rating for ${chosenLeader.title} (${chosenLeader.leaderName}) is now live!`,
      });
      setMessage('');
      setAuthorName('');
      setRating(5);
      await loadReviews(filterLeaderId, filterCategory);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Failed to submit rating.' });
    } finally {
      setSubmitting(false);
    }
  };

  const getScoreBadgeStyle = (score, count) => {
    if (!count) return 'bg-slate-100 text-slate-500 border-slate-200';
    if (score >= 4.0) return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    if (score >= 2.5) return 'bg-amber-50 text-amber-800 border-amber-200';
    return 'bg-rose-50 text-rose-800 border-rose-200';
  };

  const getBarColor = (score, count) => {
    if (!count) return 'bg-slate-300';
    if (score >= 4.0) return 'bg-emerald-600';
    if (score >= 2.5) return 'bg-amber-500';
    return 'bg-rose-600';
  };

  const formatReviewLeaderBadge = (rev) => {
    const key = normalizeLeaderKey(rev.leader_id || rev.constituency_slug);
    const matchedLeader = leaders.find((l) => l.id === key);
    if (matchedLeader) {
      return `${matchedLeader.title} — ${matchedLeader.leaderName}`;
    }
    return rev.leader_name || 'County Leader';
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
        <span className="inline-block text-xs font-semibold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-3 py-1 rounded-full mb-2">
          Public Accountability Ratings
        </span>
        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
          Citizen Leader Rankings &amp; Public Reviews
        </h1>
        <p className="mt-1 text-slate-600 max-w-3xl">
          Rate and review Nyeri County leaders—the Governor and Constituency MPs—based on project
          delivery, budget transparency, and audit accountability. Each leader&apos;s average
          rating is tracked individually.
        </p>
      </div>

      {/* Live Citizen Ranking of Leaders */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              Citizen Approval Ranking by Leader
            </h2>
            <p className="text-xs text-slate-500">
              Click any leader card to filter their public reviews below.
            </p>
          </div>
          {filterLeaderId !== 'All' && (
            <button
              type="button"
              onClick={() => setFilterLeaderId('All')}
              className="text-xs font-semibold text-emerald-800 hover:underline"
            >
              Show all leaders
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {mergedRankings.map((item, idx) => {
            const pct = item.review_count > 0 ? Math.round((item.average_rating / 5) * 100) : 0;
            const isSelected = filterLeaderId === item.leader_id;
            return (
              <button
                key={item.leader_id}
                type="button"
                onClick={() =>
                  setFilterLeaderId((prev) => (prev === item.leader_id ? 'All' : item.leader_id))
                }
                className={`text-left p-4 rounded-xl border transition ${
                  isSelected
                    ? 'border-emerald-600 bg-emerald-50/40 ring-1 ring-emerald-600'
                    : 'border-slate-200 hover:border-slate-300 bg-slate-50/50'
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-7 h-7 rounded-full bg-slate-900 text-white text-xs font-bold flex items-center justify-center shrink-0">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 text-sm truncate">
                        {item.title} — <span className="text-emerald-800">{item.leaderName}</span>
                      </div>
                      <div className="text-xs text-slate-500 truncate">{item.role}</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`px-2.5 py-1 rounded-full text-xs font-bold border ${getScoreBadgeStyle(
                        item.average_rating,
                        item.review_count
                      )}`}
                    >
                      {item.review_count > 0 ? `★ ${item.average_rating.toFixed(1)} / 5` : 'No ratings'}
                    </span>
                    <span className="text-xs text-slate-500">({item.review_count})</span>
                  </div>
                </div>

                <div className="mt-3 w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${getBarColor(
                      item.average_rating,
                      item.review_count
                    )}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Column: Rate a Leader Form */}
        <div className="lg:col-span-1">
          <form
            onSubmit={handleSubmit}
            className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4 sticky top-6"
          >
            <h2 className="text-lg font-bold text-slate-900">Rate &amp; Review a Leader</h2>

            {feedback.text && (
              <div
                className={`p-3 rounded-xl text-xs font-medium border ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-rose-50 text-rose-800 border-rose-200'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Select Leader to Rate *
              </label>
              <select
                value={selectedLeaderId}
                onChange={(e) => setSelectedLeaderId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
              >
                {leaders.map((leader) => (
                  <option key={leader.id} value={leader.id}>
                    {leader.title} — {leader.leaderName}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Your Name (Optional)
                </label>
                <input
                  type="text"
                  value={authorName}
                  onChange={(e) => setAuthorName(e.target.value)}
                  placeholder="e.g., Wanjiku M."
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Assessment Area
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  {LEADER_REVIEW_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Leader Score (1 = Poor, 5 = Excellent)
              </label>
              <div className="flex gap-1.5">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setRating(star)}
                    className={`px-3 py-1.5 rounded-lg text-sm font-semibold border transition ${
                      star <= rating
                        ? 'bg-amber-400 text-slate-900 border-amber-500'
                        : 'bg-slate-50 text-slate-400 border-slate-200'
                    }`}
                  >
                    ★ {star}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Public Review / Reason for Score *
              </label>
              <textarea
                rows={4}
                required
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Share specific observations about projects, bursaries, budget usage, or audit accountability..."
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white text-sm font-semibold transition disabled:opacity-50"
            >
              {submitting ? 'Publishing...' : 'Submit Leader Rating'}
            </button>
          </form>
        </div>

        {/* Right Column: Public Feed */}
        <div className="lg:col-span-2 space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-2">
            {['All', ...LEADER_REVIEW_CATEGORIES].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setFilterCategory(cat)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium border transition ${
                  filterCategory === cat
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-28 rounded-2xl bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : visibleReviews.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-500 text-sm">
              No citizen ratings match this filter yet. Be the first to rate this leader!
            </div>
          ) : (
            <div className="space-y-4">
              {visibleReviews.map((rev) => (
                <article
                  key={rev._id}
                  className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-slate-900">{rev.author_name}</span>
                      <span className="text-xs text-slate-400">rated</span>
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-900 text-white">
                        {formatReviewLeaderBadge(rev)}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                        {rev.category}
                      </span>
                    </div>
                    <div className="text-amber-500 text-sm font-semibold">
                      {'★'.repeat(rev.rating)}
                      <span className="text-slate-300">{'★'.repeat(5 - rev.rating)}</span>
                    </div>
                  </div>

                  <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                    {rev.message}
                  </p>

                  <div className="text-xs text-slate-400 pt-1">
                    {rev.created_at
                      ? new Date(rev.created_at).toLocaleDateString('en-KE', {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })
                      : 'Recently posted'}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
