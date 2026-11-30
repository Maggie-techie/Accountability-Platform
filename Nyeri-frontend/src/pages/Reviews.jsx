import React, { useEffect, useState } from 'react';
import apiService from '../services/api';

const REVIEW_CATEGORIES = [
  'General Experience',
  'Data Accuracy',
  'Bug / Technical',
  'Feature Suggestion',
];

const CONSTITUENCY_OPTIONS = [
  { slug: '', label: 'County-wide / General' },
  { slug: 'tetu', label: 'Tetu' },
  { slug: 'kieni', label: 'Kieni' },
  { slug: 'mathira', label: 'Mathira' },
  { slug: 'othaya', label: 'Othaya' },
  { slug: 'mukurweini', label: 'Mukurweini' },
  { slug: 'nyeri_town', label: 'Nyeri Town' },
];

export default function Reviews() {
  const [reviews, setReviews] = useState([]);
  const [stats, setStats] = useState({ average_rating: 0, total_reviews: 0 });
  const [filterCategory, setFilterCategory] = useState('All');
  const [loading, setLoading] = useState(true);

  // Submission form state
  const [authorName, setAuthorName] = useState('');
  const [constituencySlug, setConstituencySlug] = useState('');
  const [category, setCategory] = useState('General Experience');
  const [rating, setRating] = useState(5);
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  const loadReviews = async (selectedCategory = filterCategory) => {
    setLoading(true);
    try {
      const res = await apiService.getReviews({ category: selectedCategory, limit: 20 });
      setReviews(res.reviews || []);
      if (res.stats) setStats(res.stats);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Could not load reviews.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReviews(filterCategory);
  }, [filterCategory]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFeedback({ type: '', text: '' });

    if (message.trim().length < 10) {
      setFeedback({ type: 'error', text: 'Please enter at least 10 characters.' });
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiService.submitReview({
        author_name: authorName.trim() || 'Nyeri Citizen',
        constituency_slug: constituencySlug,
        category,
        rating,
        message: message.trim(),
      });
      setFeedback({ type: 'success', text: res.message || 'Your review is now live!' });
      setMessage('');
      setAuthorName('');
      setRating(5);
      await loadReviews(filterCategory);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Failed to submit review.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header & Summary */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <span className="inline-block text-xs font-semibold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-3 py-1 rounded-full mb-2">
            Public Citizen Feedback
          </span>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
            Platform Reviews &amp; Citizen Messages
          </h1>
          <p className="mt-1 text-slate-600 max-w-2xl">
            Share what you encountered on the Nyeri Accountability Platform—report data discrepancies,
            suggest improvements, or leave feedback for the community. All submissions appear publicly.
          </p>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-xl px-5 py-4 text-center shrink-0">
          <div className="text-3xl font-bold text-emerald-800">
            {stats.average_rating ? stats.average_rating.toFixed(1) : '—'}
            <span className="text-base font-normal text-slate-500"> / 5</span>
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Based on {stats.total_reviews} public {stats.total_reviews === 1 ? 'review' : 'reviews'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Column: Public Submission Form */}
        <div className="lg:col-span-1">
          <form
            onSubmit={handleSubmit}
            className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4 sticky top-6"
          >
            <h2 className="text-lg font-bold text-slate-900">Leave a Public Message</h2>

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
                Your Name (Optional)
              </label>
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                placeholder="e.g., Wanjiku M. or Nyeri Citizen"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Topic</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  {REVIEW_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Constituency
                </label>
                <select
                  value={constituencySlug}
                  onChange={(e) => setConstituencySlug(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  {CONSTITUENCY_OPTIONS.map((opt) => (
                    <option key={opt.slug} value={opt.slug}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Platform Rating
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
                Your Message / Experience *
              </label>
              <textarea
                rows={4}
                required
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Describe what you encountered while exploring budgets, audit findings, or constituency pages..."
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white text-sm font-semibold transition disabled:opacity-50"
            >
              {submitting ? 'Publishing...' : 'Publish Public Review'}
            </button>
          </form>
        </div>

        {/* Right Column: Public Feed */}
        <div className="lg:col-span-2 space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-2">
            {['All', ...REVIEW_CATEGORIES].map((cat) => (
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
              No public messages in this category yet. Be the first to share your experience!
            </div>
          ) : (
            <div className="space-y-4">
              {reviews.map((rev) => (
                <article
                  key={rev._id}
                  className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="font-bold text-slate-900">{rev.author_name}</span>
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                        {rev.category}
                      </span>
                      {rev.constituency_slug && (
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700 capitalize">
                          {rev.constituency_slug.replace('_', ' ')}
                        </span>
                      )}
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