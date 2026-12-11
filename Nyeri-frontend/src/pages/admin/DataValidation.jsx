import { CheckCircle2, AlertTriangle, Copy, FileWarning, MapPin } from 'lucide-react'
import { Card, Badge, Button } from '../../components/ui'
import { KpiCard } from '../../components/Insights'
import { useState, useEffect } from 'react'
import APIService from '../../services/api'

const COUNTY_LABEL = 'Nyeri (019)'

export default function DataValidation() {
  const [stats, setStats] = useState({
    validRecords: 0,
    missingValues: 0,
    duplicateRecords: 0,
    invalidFormats: 0
  })
  const [issues, setIssues] = useState([])
  const [editingId, setEditingId] = useState(null)
  const [editValue, setEditValue] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [apiError, setApiError] = useState(null)

  useEffect(() => {
    const fetchValidationData = async () => {
      try {
        setLoading(true)
        setApiError(null)

        const response = await fetch(`${APIService.baseURL}/validation?county_code=019`)

        if (!response.ok) {
          if (response.status === 404) {
            setApiError('Validation data endpoint not available. Using sample Nyeri validation items.')
            setMockData()
          } else {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`)
          }
        } else {
          const data = await response.json()
          setStats(data.stats || {
            validRecords: 0,
            missingValues: 0,
            duplicateRecords: 0,
            invalidFormats: 0
          })
          setIssues(data.issues || [])
        }
      } catch (err) {
        console.error('Error fetching validation data:', err)
        setApiError(err.message || 'Failed to load validation data')
        setMockData()
      } finally {
        setLoading(false)
      }
    }

    const setMockData = () => {
      setStats({
        validRecords: 4187,
        missingValues: 9,
        duplicateRecords: 4,
        invalidFormats: 3
      })
      setIssues([
        {
          id: 1,
          type: 'Inconsistent financial year',
          record: 'Mathira allocation row 14',
          detail: '"FY2024-25" should be "2024/25"',
          suggestedValue: '2024/25',
          icon: FileWarning,
          tone: 'watch',
          source_ref: {
            file_name: 'Nyeri_NGCDF_2022_2027.xlsx',
            page: 14,
            report_type: 'NG-CDF',
            financial_year: '2024/25'
          }
        },
        {
          id: 2,
          type: 'Duplicate record',
          record: 'Nyeri Town audit finding row 8',
          detail: 'Matches existing record AF-003',
          suggestedValue: 'AF-003-REV',
          icon: Copy,
          tone: 'watch',
          source_ref: {
            file_name: 'OAG_Nyeri_Audit_Report.pdf',
            page: 42,
            report_type: 'OAG',
            financial_year: '2024/25'
          }
        },
        {
          id: 3,
          type: 'Missing value',
          record: 'Dept Spending Tracker row 22',
          detail: 'q3_spend_kshm is empty',
          suggestedValue: '0',
          icon: AlertTriangle,
          tone: 'risk',
          source_ref: {
            file_name: 'CBIRR_County_Budget_Implementation.pdf',
            page: 118,
            report_type: 'CBIRR',
            financial_year: '2024/25'
          }
        }
      ])
    }

    fetchValidationData()
  }, [])

  const startFix = (item) => {
    setEditingId(item.id)
    setEditValue(item.suggestedValue ?? '')
  }

  const cancelFix = () => {
    setEditingId(null)
    setEditValue('')
  }

  const saveFix = async (item) => {
    const trimmed = String(editValue).trim()
    if (!trimmed) return

    try {
      if (typeof APIService.resolveValidationIssue === 'function') {
        await APIService.resolveValidationIssue(item.id, {
          action: 'fix',
          value: trimmed,
          county_code: '019'
        })
      }
    } catch (err) {
      console.error('Error saving issue fix:', err)
    }

    setIssues((prev) => prev.filter((row) => row.id !== item.id))
    setStats((prev) => ({
      ...prev,
      validRecords: prev.validRecords + 1
    }))
    cancelFix()
  }

  const handleIgnore = async (id) => {
    try {
      if (typeof APIService.resolveValidationIssue === 'function') {
        await APIService.resolveValidationIssue(id, {
          action: 'ignore',
          county_code: '019'
        })
      }
    } catch (err) {
      console.error('Error ignoring issue:', err)
    }
    setIssues((prev) => prev.filter((item) => item.id !== id))
  }

  if (loading) {
    return (
      <div>
        <h1 className="text-2xl font-semibold mb-1">Data validation</h1>
        <p className="text-ink-muted mb-6">Loading validation data...</p>
      </div>
    )
  }

  if (error) {
    return (
      <div>
        <h1 className="text-2xl font-semibold mb-1">Data validation</h1>
        <p className="text-ink-danger mb-6">{error}</p>
      </div>
    )
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
        <h1 className="text-2xl font-semibold">Data validation</h1>
        <Badge tone="good">
          <MapPin size={12} className="inline mr-1" />
          {COUNTY_LABEL}
        </Badge>
      </div>
      <p className="text-ink-muted mb-6">Review data-quality issues before they go live on the public platform.</p>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <KpiCard label="Valid records" value={stats.validRecords.toLocaleString()} changeTone="up" />
        <KpiCard label="Missing values" value={stats.missingValues} changeTone="down" />
        <KpiCard label="Duplicate records" value={stats.duplicateRecords} changeTone="down" />
        <KpiCard label="Invalid formats" value={stats.invalidFormats} changeTone="down" />
      </div>

      {apiError && (
        <div className="mb-4 p-3 bg-clay-50 border border-clay-100 rounded text-sm text-clay-600">
          {apiError}
        </div>
      )}

      <Card className="p-6">
        <h3 className="font-serif font-semibold text-lg mb-4">Open issues</h3>
        {issues.length === 0 ? (
          <p className="text-ink-muted">No issues found.</p>
        ) : (
          <ul className="divide-y divide-line">
            {issues.map((item) => {
              const IconComp = item.icon || FileWarning
              const isEditing = editingId === item.id

              return (
                <li key={item.id} className="py-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <div className={`h-8 w-8 rounded flex items-center justify-center shrink-0 ${item.tone === 'risk' ? 'bg-clay-50 text-clay-500' : 'bg-gold-50 text-gold-500'}`}>
                        <IconComp size={15} />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-ink">{item.type}</p>
                        <p className="text-xs text-ink-muted mt-0.5">{item.record}</p>
                        <p className="text-xs text-ink-faint mt-0.5">{item.detail}</p>
                        {item.source_ref && (
                          <p className="text-xs text-ink-faint mt-0.5">
                            Source: {item.source_ref.file_name} (p. {item.source_ref.page ?? '?'})
                            {item.source_ref.report_type ? ` · ${item.source_ref.report_type}` : ''}
                            {item.source_ref.financial_year ? ` · FY ${item.source_ref.financial_year}` : ''}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <Button size="sm" variant="secondary" onClick={() => startFix(item)}>Fix</Button>
                      <Button size="sm" variant="ghost" onClick={() => handleIgnore(item.id)}>Ignore</Button>
                    </div>
                  </div>

                  {isEditing && (
                    <div className="mt-3 ml-11 flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        placeholder="Enter corrected value"
                        className="px-2.5 py-1.5 text-xs border border-line rounded bg-white text-ink min-w-[200px]"
                      />
                      <Button size="sm" onClick={() => saveFix(item)} disabled={!String(editValue).trim()}>
                        Save fix
                      </Button>
                      <Button size="sm" variant="ghost" onClick={cancelFix}>
                        Cancel
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <div className="flex items-center gap-2 text-sm text-forest-700 mt-4 pt-4 border-t border-line">
          <CheckCircle2 size={16} /> All other records passed validation and are ready to import.
        </div>
      </Card>
    </div>
  )
}
