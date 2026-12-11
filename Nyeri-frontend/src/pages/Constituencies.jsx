import { Link } from 'react-router-dom'
import { Card, Badge, EmptyState } from '../components/ui'
import { Breadcrumbs } from '../components/DataDisplay'
import APIService from '../services/api'
import { useSharedAsyncData, Skeleton, AsyncContent } from '../hooks/useAsyncData.jsx'

function scoreCategory(score) {
  if (score >= 75) return { label: 'Strong', tone: 'good' }
  if (score >= 55) return { label: 'Moderate', tone: 'watch' }
  return { label: 'Needs Attention', tone: 'risk' }
}

function opinionTone(opinion) {
  const normalized = String(opinion || '').replace('*', '').trim().toLowerCase()
  if (normalized.includes('unqualified')) return 'good'
  if (normalized.includes('adverse') || normalized.includes('disclaimer')) return 'risk'
  return 'watch'
}

function resolveTotalAllocation(c) {
  const direct =
    c.total_allocation_kshm ??
    c.totalAllocationKshm ??
    c.total_allocation ??
    c.allocation_kshm

  if (direct !== undefined && direct !== null && direct !== '') {
    const parsed = Number(direct)
    if (Number.isFinite(parsed)) return parsed
  }

  const map = c.allocations_ksm || c.allocations || {}
  return Object.values(map).reduce((sum, v) => {
    const num = Number(v)
    return sum + (Number.isFinite(num) ? num : 0)
  }, 0)
}

export default function Constituencies() {
  const { data: constituenciesData, isLoading, error, refresh } = useSharedAsyncData(
    'all-constituency-scores',
    () => APIService.getAllConstituencyScores(),
    { cacheTime: 10 * 60 * 1000 }
  )
  const constituencies = constituenciesData || []

  return (
    <div className="max-w-content mx-auto px-4 sm:px-6 py-8 min-w-0">
      <Breadcrumbs items={[{ label: 'Constituencies' }]} />
      <h1 className="text-3xl font-semibold mb-1 min-w-0">The six constituencies of Nyeri</h1>
      <p className="text-ink-muted mb-6 max-w-2xl break-words">
        Kieni, Mathira, Othaya, Tetu, Mukurwe-ini and Nyeri Town each receive their own NG-CDF allocation, audited independently.
      </p>

      <AsyncContent
        isLoading={isLoading}
        error={error}
        onRetry={refresh}
        emptyMessage="No constituencies found"
        skeleton={
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 min-w-0">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <Card key={i} className="p-5 h-full min-w-0">
                <div className="flex items-center justify-between mb-2">
                  <Skeleton variant="title" className="w-1/2" />
                  <Skeleton variant="badge" />
                </div>
                <Skeleton variant="text" className="w-1/3" />
                <div className="mt-4 pt-3 border-t border-line grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <Skeleton variant="text" className="w-full" />
                    <Skeleton variant="text" className="w-3/4" />
                  </div>
                  <div>
                    <Skeleton variant="text" className="w-full" />
                    <Skeleton variant="text" className="w-3/4" />
                  </div>
                </div>
              </Card>
            ))}
          </div>
        }
      >
        {constituencies.length === 0 ? (
          <EmptyState title="No constituencies found" description="No constituency data is currently available." />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 min-w-0">
            {constituencies.map((c) => {
              const { tone } = scoreCategory(c.accountabilityScore ?? 0)
              const totalAllocation = resolveTotalAllocation(c)
              const auditOpinion = c.auditStatus || c.audit_status || c.oag_opinion || 'Unknown'
              const mpName = c.mp?.name || c.mp || 'Unknown'
              const mpParty = c.mp?.party || 'Unknown'
              return (
                <Link key={c.slug} to={`/constituencies/${c.slug}`} className="min-w-0 block">
                  <Card className="p-5 h-full hover:border-forest-300 transition-colors min-w-0">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <h3 className="font-serif font-semibold text-lg text-ink truncate">{c.name}</h3>
                      <Badge tone={tone} className="shrink-0">{c.accountabilityScore ?? '—'}</Badge>
                    </div>
                    <p className="text-sm text-ink-muted truncate">{mpName} &middot; {mpParty}</p>
                    <div className="mt-4 pt-3 border-t border-line grid grid-cols-2 gap-3 text-sm items-center">
                      <div className="min-w-0">
                        <p className="text-ink-faint text-xs">Total Allocation</p>
                        <p className="font-medium text-ink truncate">KSh {totalAllocation.toFixed(1)}M</p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-ink-faint text-xs mb-0.5">Audit opinion</p>
                        <Badge tone={opinionTone(auditOpinion)} className="truncate max-w-full">
                          {auditOpinion}
                        </Badge>
                      </div>
                    </div>
                  </Card>
                </Link>
              )
            })}
          </div>
        )}
      </AsyncContent>
    </div>
  )
}
