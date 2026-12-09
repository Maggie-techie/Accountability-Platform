import React, { useEffect, useMemo, useState } from 'react';
import apiService from '../services/api';

const LEADER_REVIEW_CATEGORIES = [
  'Service Delivery',
  'Project Implementation',
  'Budget Transparency',
  'Audit Accountability',
];

const FALLBACK_LEADERS = [
  { id: 'governor', type: 'governor', name: 'County Governor', role: 'Governor • Nyeri County', constituency_slug: '' },
  { id: 'tetu', type: 'constituency', name: 'MP — Tetu', role: 'MP • Tetu Constituency', constituency_slug: 'tetu' },
  { id: 'kieni', type: 'constituency', name: 'MP — Kieni', role: 'MP • Kieni Constituency', constituency_slug: 'kieni' },
  { id: 'mathira', type: 'constituency', name: 'MP — Mathira', role: 'MP • Mathira Constituency', constituency_slug: 'mathira' },
  { id: 'othaya', type: 'constituency', name: 'MP — Othaya', role: 'MP • Othaya Constituency', constituency_slug: 'othaya' },
  { id: 'mukurweini', type: 'constituency', name: 'MP — Mukurweini', role: 'MP • Mukurweini Constituency', constituency_slug: 'mukurweini' },
  { id: 'nyeri_town', type: 'constituency', name: 'MP — Nyeri Town', role: 'MP • Nyeri Town Constituency', constituency_slug: 'nyeri_town' },
];

export default function Reviews() {
  const [reviews, setReviews] = useState([]);
  const [leaderRankings, setLeaderRankings] = useState([]);
  const [leaders, setLeaders] = useState(FALLBACK_LEADERS);
  const [stats, setStats] = useState({ average_rating: 0, total_reviews: 0 });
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

  // Load actual Governor & Constituency MP names from API if available
  useEffect(() => {
    let active = true;
    const loadLeaders = async () => {
      try {
        const list = [];
        if (typeof apiService.getGovernor === 'function') {
          const govRes = await apiService.getGovernor().catch(() => null);
          const govData = govRes?.data || govRes?.governor || govRes;
          const govName = govData?.name || govData?.governor;
          if (govName) {
            list.push({
              id: 'governor',
              type: 'governor',
              name: govName,
              role: 'Governor • Nyeri County',
              constituency_slug: '',
            });
          }
        }

        if (typeof apiService.getConstituencies === 'function') {
          const constRes = await apiService.getConstituencies().catch(() => null);
          const items = constRes?.constituencies || constRes?.data || (Array.isArray(constRes) ? constRes : []);
          items.forEach((c) => {
            const slug = c.slug || c.constituency_slug;
            if (!slug) return;
            const mpName = c.mp_name || c.mp?.name || `MP — ${c.name || slug}`;
            list.push({
              id: slug,
              type: 'constituency',
              name: mpName,
              role: `MP • ${c.name || slug.replace('_', ' ')}`,
              constituency_slug: slug,
            });
          });
        }

        if (active && list.length > 0) {
          setLeaders(list);
          setSelectedLeaderId(list[0].id);
        }
      } catch {
        // Keep FALLBACK_LEADERS
      }
    };
    loadLeaders();
    return () => {
      active = false;
    };
  }, []);

  const loadReviews = async (leaderId = filterLeaderId, selectedCategory = filterCategory) => {
    setLoading(true);
    try {
      const params = { category: selectedCategory, limit: 30 };
      if (leaderId && leaderId !== 'All') {
        params.leader_id = leaderId;
      }
      const res = await apiService.getReviews(params);
      setReviews(res.reviews || []);
      if (res.stats) setStats(res.stats);
      if (Array.isArray(res.leader_rankings)) {
        setLeaderRankings(res.leader_rankings);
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

  // Merge API rankings with configured leaders so every leader appears in the ranking table
  const mergedRankings = useMemo(() => {
    const rankMap = new Map(leaderRankings.map((r) => [r.leader_id, r]));
    const combined = leaders.map((leader) => {
      const found = rankMap.get(leader.id);
      return {
        leader_id: leader.id,
        leader_name: found?.leader_name || leader.name,
        leader_type: leader.type,
        role: leader.role,
        average_rating: found ? Number(found.average_rating || 0) : 0,
        review_count: found ? Number(found.review_count || 0) : 0,
      };
    });

    // Include any historical leader_id from DB not in current list
    leaderRankings.forEach((r) => {
      if (!leaders.some((l) => l.id === r.leader_id)) {
        combined.push({
          leader_id: r.leader_id,
          leader_name: r.leader_name || r.leader_id,
          leader_type: r.leader_type || 'constituency',
          role: r.leader_type === 'governor' ? 'Governor • Nyeri County' : `MP • ${r.leader_id}`,
          average_rating: Number(r.average_rating || 0),
          review_count: Number(r.review_count || 0),
        });
      }
    });

    return combined.sort((a, b) => {
      if (b.average_rating !== a.average_rating) return b.average_rating - a.average_rating;
      return b.review_count - a.review_count;
    });
  }, [leaders, leaderRankings]);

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
        leader_name: chosenLeader.name,
        constituency_slug: chosenLeader.constituency_slug,
        category,
        rating,
        message: message.trim(),
      });
      setFeedback({ type: 'success', text: res.message || 'Your leader rating is now live!' });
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

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header & Summary */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <span className="inline-block text-xs font-semibold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-3 py-1 rounded-full mb-2">
            Public Accountability Ratings
          </span>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
            Citizen Leader Rankings &amp; Public Reviews
          </h1>
          <p className="mt-1 text-slate-600 max-w-2xl">
            Rate and review Nyeri County leaders—the Governor and Constituency MPs—based on project
            delivery, budget transparency, and audit accountability.
          </p>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-xl px-5 py-4 text-center shrink-0">
          <div className="text-3xl font-bold text-emerald-800">
            {stats.average_rating ? stats.average_rating.toFixed(1) : '—'}
            <span className="text-base font-normal text-slate-500"> / 5</span>
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Across {stats.total_reviews} citizen {stats.total_reviews === 1 ? 'rating' : 'ratings'}
          </div>
        </div>
      </div>

      {/* Live Citizen Ranking of Leaders */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              Citizen Approval Ranking by Leader
            </h2>
            <p className="text-xs text-slate-500">
              Click any leader row to filter their public reviews below.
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
                        {item.leader_name}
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
                    <span className="text-xs text-slate-500">
                      ({item.review_count})
                    </span>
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
                    {leader.name} ({leader.role})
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
          ) : reviews.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-500 text-sm">
              No citizen ratings match this filter yet. Be the first to rate this leader!
            </div>
          ) : (
            <div className="space-y-4">
              {reviews.map((rev) => (
                <article
                  key={rev._id}
                  className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-slate-900">{rev.author_name}</span>
                      <span className="text-xs text-slate-400">rated</span>
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-900 text-white">
                        {rev.leader_name ||
                          (rev.constituency_slug
                            ? `MP — ${rev.constituency_slug.replace('_', ' ')}`
                            : 'County Leader')}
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
