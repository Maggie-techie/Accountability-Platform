import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Card, Badge, Button, EmptyState } from '../components/ui'
import { SearchBar, Select, FilterBar } from '../components/Filters'
import { Breadcrumbs, Pagination, usePagination } from '../components/DataDisplay'
import { LEADER_PHOTOS } from '../utils/leaderPhotos'
import APIService from '../services/api'
import { useSharedAsyncData, Skeleton, AsyncContent } from '../hooks/useAsyncData.jsx'

function scoreCategory(score) {
  if (score >= 75) return { label: 'Strong', tone: 'good' }
  if (score >= 55) return { label: 'Moderate', tone: 'watch' }
  return { label: 'Needs Attention', tone: 'risk' }
}

function auditStatusTone(status) {
  if (!status) return 'default'
  const s = String(status).replace('*', '').trim().toLowerCase()
  if (s === 'unqualified' || s === 'clean') return 'good'
  if (s === 'qualified' || s === 'concerning') return 'watch'
  if (s === 'adverse' || s === 'disclaimer') return 'risk'
  return 'default'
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

  const allocationMap = c.allocations_kshm || c.allocations_ksm || c.allocations || {}
  return Object.values(allocationMap).reduce((sum, val) => {
    const num = Number(val)
    return sum + (Number.isFinite(num) ? num : 0)
  }, 0)
}

function resolveLeaderPhoto(leader) {
  if (leader.position === 'Governor') {
    return LEADER_PHOTOS.governor || null
  }

  if (leader.position === 'Member of Parliament' && leader.place) {
    const normalizedPlace = leader.place
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/['-]/g, '')

    if (LEADER_PHOTOS[normalizedPlace]) return LEADER_PHOTOS[normalizedPlace]
    if (leader.place === 'Mukurwe-ini' && LEADER_PHOTOS.mukurweini) return LEADER_PHOTOS.mukurweini
    if (leader.place === 'Nyeri Town' && LEADER_PHOTOS.nyeri_town) return LEADER_PHOTOS.nyeri_town
  }

  return null
}

export default function Leaders() {
  const [params] = useSearchParams()
  const [q, setQ] = useState(params.get('q') || '')
  const [position, setPosition] = useState('')
  const [place, setPlace] = useState('')
  const [failedPhotos, setFailedPhotos] = useState({})

  const { data: governorData, isLoading: govLoading, error: govError, refresh: refreshGov } = useSharedAsyncData(
    'governor-profile',
    () => APIService.getGovernorProfile(),
    { cacheTime: 10 * 60 * 1000 }
  )
  const { data: governorScoreData, isLoading: govScoreLoading } = useSharedAsyncData(
    'governor-score',
    () => APIService.getGovernorScore(),
    { cacheTime: 10 * 60 * 1000 }
  )
  const governorScore = governorScoreData?.score

  const { data: constituenciesWithScores, isLoading: constLoading, error: constError, refresh: refreshConst } = useSharedAsyncData(
    'all-constituency-scores',
    () => APIService.getAllConstituencyScores(),
    { cacheTime: 10 * 60 * 1000 }
  )
  const constituenciesData = useMemo(
    () => constituenciesWithScores || [],
    [constituenciesWithScores]
  )

  const allLeaders = useMemo(() => {
    const leaders = []

    if (governorData) {
      const countyLabel = governorData.county
        ? (governorData.county.toLowerCase().includes('county') ? governorData.county : `${governorData.county} County`)
        : 'Nyeri County'

      leaders.push({
        id: governorData._id || governorData.id || 'governor',
        name: governorData.name,
        position: 'Governor',
        party: governorData.party,
        place: countyLabel,
        score: governorScore,
        summary: governorData.summary,
        auditStatus: governorData.audit_status || governorData.auditStatus,
      })
    }

    constituenciesData.forEach((c) => {
      const totalAllocation = resolveTotalAllocation(c)

      leaders.push({
        id: c.slug,
        name: c.mp?.name,
        position: 'Member of Parliament',
        party: c.mp?.party,
        place: c.name,
        score: c.accountabilityScore,
        summary: `Oversees NG-CDF allocation of KSh ${totalAllocation.toFixed(1)}M for ${c.name}.`,
        auditStatus: c.mp?.audit_status || c.mp?.auditStatus || c.auditStatus || c.audit_status || c.oag_opinion,
      })
    })

    return leaders
  }, [governorData, governorScore, constituenciesData])

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase()
    return allLeaders.filter((l) =>
      (!query ||
        (l.name || '').toLowerCase().includes(query) ||
        (l.place || '').toLowerCase().includes(query)) &&
      (!position || l.position === position) &&
      (!place || l.place === place)
    )
  }, [q, position, place, allLeaders])

  const { page, setPage, totalPages, pageItems } = usePagination(filtered, 9)

  const anyLoading = govLoading || govScoreLoading || constLoading
  const anyError = govError || constError

  const markPhotoFailed = (id) => {
    setFailedPhotos((prev) => (prev[id] ? prev : { ...prev, [id]: true }))
  }

  return (
    <div className="max-w-content mx-auto px-4 sm:px-6 py-8 overflow-x-hidden">
      <Breadcrumbs items={[{ label: 'Leaders' }]} />
      <h1 className="text-3xl font-semibold mb-2">Leaders directory</h1>
      <p className="text-ink-muted mb-6 max-w-2xl">
        Browse every elected leader covered by the platform, with an at-a-glance accountability score.
      </p>

      <div className="mb-4 min-w-0">
        <SearchBar value={q} onChange={setQ} placeholder="Search by name or place" />
      </div>

      <FilterBar>
        <Select label="Position" value={position} onChange={setPosition} options={['Governor', 'Member of Parliament']} />
        <Select
          label="Constituency / County"
          value={place}
          onChange={setPlace}
          options={['Nyeri County', ...constituenciesData.map((c) => c.name)]}
        />
      </FilterBar>

      <AsyncContent
        isLoading={anyLoading}
        error={anyError}
        onRetry={() => {
          refreshGov()
          refreshConst()
        }}
        emptyMessage="No leaders found"
        skeleton={
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-6">
            {[1, 2, 3, 4, 5, 6, 7].map((i) => (
              <Card key={i} className="p-4 flex flex-col min-w-0">
                <div className="flex items-start gap-3 mb-3 min-w-0">
                  <Skeleton variant="avatar" className="h-12 w-12 shrink-0" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <Skeleton variant="title" className="w-3/4" />
                    <Skeleton variant="text" className="w-1/2" />
                    <Skeleton variant="text" className="w-1/3" />
                  </div>
                </div>
                <Skeleton variant="text" className="w-full flex-1" />
                <div className="flex items-center justify-between mt-4 pt-3 border-t border-line">
                  <Skeleton variant="badge" />
                  <Skeleton variant="text" className="w-24" />
                </div>
              </Card>
            ))}
          </div>
        }
      >
        {filtered.length === 0 ? (
          <EmptyState title="No leaders match your search" description="Try a different name, or clear your filters." />
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-6">
              {pageItems.map((l) => {
                const { tone } = scoreCategory(l.score ?? 0)
                const photo = !failedPhotos[l.id] ? resolveLeaderPhoto(l) : null
                const initial = (l.name || '?').trim().split(/\s+/).slice(-1)[0]?.[0] || '?'

                return (
                  <Card key={l.id} className="p-4 flex flex-col min-w-0">
                    <div className="flex items-start gap-3 mb-3 min-w-0">
                      <div className="h-12 w-12 rounded-full bg-forest-100 flex items-center justify-center text-forest-700 font-serif font-semibold shrink-0 overflow-hidden">
                        {photo ? (
                          <img
                            src={photo}
                            alt={`${l.name} photo`}
                            className="h-full w-full object-cover"
                            onError={() => markPhotoFailed(l.id)}
                          />
                        ) : (
                          initial
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-serif font-semibold text-ink truncate">{l.name}</p>
                        <p className="text-xs text-ink-muted truncate">
                          {l.position} &middot; {l.party}
                        </p>
                        <p className="text-xs text-ink-faint truncate">{l.place}</p>
                      </div>
                    </div>

                    <p className="text-sm text-ink-muted flex-1 break-words">{l.summary}</p>

                    <div className="flex flex-wrap items-center justify-between gap-2 mt-4 pt-3 border-t border-line">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <Badge tone={tone}>Score {l.score ?? '—'}</Badge>
                        {l.auditStatus && (
                          <Badge tone={auditStatusTone(l.auditStatus)}>
                            {l.auditStatus}
                          </Badge>
                        )}
                      </div>
                      <Link to={`/leaders/${l.id}`} className="shrink-0">
                        <Button size="sm" variant="secondary">View Profile</Button>
                      </Link>
                    </div>
                  </Card>
                )
              })}
            </div>
            <Pagination page={page} totalPages={totalPages} onChange={setPage} />
          </>
        )}
      </AsyncContent>
    </div>
  )
}
